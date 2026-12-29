import defaults from '../eval/defaults.json' with { type: 'json' };
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { demo } from '../eval/demo-accounts.mjs';
import { createReplayProvider } from '../runtime/replay-provider.mjs';
import { evaluateL1Assertions } from '../eval/l1-assertions.mjs';
import { executeTrial, runEvaluation } from '../eval/runner.mjs';
import { createRedactor } from '../observability/redaction.mjs';
import { migrateLegacyTables, openDatabase } from '../data/sqlite-store.mjs';
import { replayInput } from '../core/replay-input.mjs';

const owners = new Set();
const SECURITY_MODULE_FILE = new URL('../eval/security.mjs', import.meta.url);
const MAX_REVIEWED_CASES = 100;
const MAX_REVIEWED_PAYLOAD_BYTES = 16777216;

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function problem(code, status = 409) {
  throw Object.assign(new Error(code), { code, status });
}

function safeCode(error) {
  return /^[A-Z][A-Z0-9_]{1,80}$/.test(error?.code || '') ? error.code : 'EVALUATION_FAILED';
}

async function abortable(promise, signal) {
  if (signal.aborted) problem('EVALUATION_INTERRUPTED');
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(Object.assign(new Error('EVALUATION_INTERRUPTED'), { code: 'EVALUATION_INTERRUPTED' }));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function validateScenarioAttachments(attachments) {
  for (const item of attachments) {
    if (
      typeof item?.path !== 'string' ||
      typeof item.content !== 'string' ||
      !/^inputs\/uploads\/[^/]+\.(md|txt|json|csv)$/.test(item.path) ||
      createHash('sha256').update(item.content).digest('hex') !== item.sha256
    ) {
      problem('EVALUATION_ATTACHMENT_INVALID');
    }
  }
}

async function runIsolatedReplayCase(scenario, signal, profile) {
  validateScenarioAttachments(scenario.attachments);
  const { createApplication } = await import('./application.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-job-case-'));
  let app;
  try {
    app = createApplication({ dataDir: dir, provider: createReplayProvider(profile.options), evaluationJobs: null });
    await abortable(app.listen(), signal);
    // A pack version must be selected by a real isolated evaluation account.
    // Ordinary application users are never granted the variant override.
    const trial = profile.variant || scenario.initialHistory ? (await runEvaluation({
      baseUrl: app.baseUrl, dataset:[{...scenario, source:'fixture', l1Assertions:scenario.assertions}],
      mode:'fixture', variant:profile.variant, timeoutMs:15000, signal,
    })).results[0].trials[0] : await executeTrial({
      baseUrl: app.baseUrl,
      scenario,
      username: demo.developer,
      password: demo.password,
      mode: 'fixture',
      timeoutMs: 15000,
      requestTimeoutMs: 5000,
      signal,
      clientMessageIdPrefix: 'job',
      failOnTaskError: false,
      requireBilling: false,
    });
    if (signal.aborted) problem('EVALUATION_INTERRUPTED');
    const missingTape=[trial.taskFailureCode,trial.failureCode].includes('REPLAY_TAPE_MISSING');
    return {
      id: scenario.id,
      type: scenario.type,
      passed: !missingTape && trial.pass,
      status: missingTape?'blocked':trial.status,
      failures: trial.failures,
      checks: trial.checks || [],
      artifactHashes: trial.artifactHashes || [],
      elapsedMs: trial.elapsedMs ?? trial.wallElapsedMs,
      ...(trial.taskFailureCode || missingTape ? { taskErrorCode: trial.taskFailureCode??trial.failureCode } : {}),
    };
  } finally {
    if (app) await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** A parent-owned driver. Live configuration is injected by trusted bootstrap, never job HTTP bodies. */
export function createEvaluationJobs({ dataDir, db: sharedDb = null, listCases, liveRunner = null, replayProfile = null, caseRevision = null }) {
  if (typeof dataDir !== 'string' || !dataDir || typeof listCases !== 'function') {
    throw new TypeError('dataDir and listCases are required');
  }
  if (
    liveRunner !== null &&
    (typeof liveRunner.preflight !== 'function' || typeof liveRunner.execute !== 'function')
  ) {
    throw new TypeError('Live driver requires preflight and execute');
  }

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const filename = path.join(realpathSync(dataDir), 'eval-trace.sqlite');
  if (owners.has(filename)) problem('EVALUATION_STORE_BUSY');

  const db = sharedDb || openDatabase(dataDir);
  const ownsDb = !sharedDb;
  const redactor = createRedactor();

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS evaluation_jobs(
        id TEXT PRIMARY KEY,
        stage TEXT NOT NULL,
        status TEXT NOT NULL,
        owner_pid INTEGER,
        created_ms INTEGER NOT NULL,
        updated_ms INTEGER NOT NULL,
        result_json TEXT NOT NULL,
        reason_json TEXT NOT NULL DEFAULT '[]'
      );
    `);
    migrateLegacyTables(db, dataDir, 'evaluation-jobs.sqlite', [
      ['evaluation_jobs', 'evaluation_jobs', 'id,stage,status,owner_pid,created_ms,updated_ms,result_json,reason_json'],
    ]);
    if (!db.prepare('PRAGMA table_info(evaluation_jobs)').all().some(column=>column.name==='owner_id'))
      db.exec('ALTER TABLE evaluation_jobs ADD COLUMN owner_id TEXT');
    db.exec("UPDATE evaluation_jobs SET status='passed' WHERE status='completed'");
  } catch (error) {
    if (ownsDb) db.close();
    throw error;
  }

  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = operation();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction(() => {
      for (const job of all("SELECT owner_pid FROM evaluation_jobs WHERE status IN ('queued','running')")) {
        if (job.owner_pid && job.owner_pid !== process.pid) {
          try {
            process.kill(job.owner_pid, 0);
            problem('EVALUATION_STORE_BUSY');
          } catch (error) {
            if (error.code !== 'ESRCH') throw error;
          }
        }
      }
      run(
        "UPDATE evaluation_jobs SET status='unconfirmed',reason_json=?,updated_ms=? WHERE status IN ('queued','running')",
        JSON.stringify(['EVALUATION_RESTARTED']),
        Date.now(),
      );
    });
  } catch (error) {
    if (ownsDb) db.close();
    throw error;
  }

  owners.add(filename);
  let closing = false;
  let closed = false;
  let active = null;
  let controller = null;
  let closePromise;

  function l1Config(ownerId) {
    const version = replayProfile && caseRevision ? caseRevision(ownerId) : null;
    const snapshots=new Map();
    for (const row of version??[]) {
      if (!row.versionId) continue;
      if (!snapshots.has(row.versionId)) snapshots.set(row.versionId,{
        datasetId:row.datasetId,versionId:row.versionId,version:row.version,contentSha256:row.contentSha256,count:0,
      });
      if (row.itemId) snapshots.get(row.versionId).count++;
    }
    return {
      empty:version && !version.some(row=>!row.versionId||row.itemId) && !replayProfile.cases.length,
      configDigest:version ? digest([replayProfile.configDigest,version]) : replayProfile?.configDigest,
      regressionVersions:[...snapshots.values()],
    };
  }

  function capabilities(ownerId) {
    const securityAvailable = existsSync(SECURITY_MODULE_FILE);
    const {empty,configDigest,regressionVersions}=l1Config(ownerId);
    return {
      L1: {
        available: !closing && !!replayProfile && !empty,
        reasonCodes: closing ? ['EVALUATION_DRIVER_CLOSED'] : !replayProfile ? ['EVALUATION_REPLAY_NOT_CONFIGURED'] :
          empty ? ['EVALUATION_CORE_EMPTY'] : [],
        configDigest,regressionVersions,
        candidateVariant: replayProfile?.variant, agentHash: replayProfile?.agentHash,
        scope: replayProfile?.kind,
        source: 'handwritten-protocol-fixture',
      },
      security: {
        available: !closing && securityAvailable,
        reasonCodes: closing
          ? ['EVALUATION_DRIVER_CLOSED']
          : securityAvailable
            ? []
            : ['EVALUATION_COMPONENT_UNAVAILABLE'],
        source: 'application-boundary-contract',
      },
      L2: closing
        ? { available: false, reasonCodes: ['EVALUATION_DRIVER_CLOSED'] }
        : liveRunner
          ? liveRunner.preflight('L2')
          : { available: false, reasonCodes: ['HUMAN_CALIBRATION_REQUIRED', 'LIVE_BASELINE_REQUIRED'], minimumHumanGoldSamples: defaults.calibration.samples },
      L3: closing
        ? { available: false, reasonCodes: ['EVALUATION_DRIVER_CLOSED'] }
        : liveRunner
          ? liveRunner.preflight('L3')
          : { available: false, reasonCodes: ['LIVE_BASELINE_REQUIRED', 'LIVE_EVALUATION_NOT_CONFIGURED'] },
    };
  }

  function view(row) {
    return {
      ...JSON.parse(row.result_json),
      id: row.id,
      stage: row.stage,
      status: row.status,
      createdAt: row.created_ms,
      updatedAt: row.updated_ms,
      reasonCodes: JSON.parse(row.reason_json),
    };
  }

  function update(id, status, result, reasons = []) {
    run(
      'UPDATE evaluation_jobs SET status=?,result_json=?,reason_json=?,updated_ms=? WHERE id=?',
      status,
      JSON.stringify(result),
      JSON.stringify(reasons),
      Date.now(),
      id,
    );
  }

  async function execute(id, stage, signal, capability, ownerId) {
    const isLive = ['L2', 'L3'].includes(stage);
    const base = isLive
      ? {
          source: 'live-model',
          modelApiCalls: null,
          cost: null,
          costCny: null,
          currency: null,
          costBasis: 'live-accounting-incomplete',
          sampleCount: null,
          passed: null,
          failed: null,
        }
      : {
          ...(stage === 'L1' ? { scope: capability.scope, configurationSha256: capability.configDigest,
            regressionVersions:capability.regressionVersions } : {}),
          source: stage === 'L1' ? 'handwritten-protocol-fixture' : 'application-boundary-contract',
          modelApiCalls: 0,
          cost: 0,
          costCny: 0,
          currency: 'CNY',
          costBasis: 'zero-model-api-calls',
          sampleCount: null,
          passed: null,
          failed: null,
          calibration: { available: false, reasonCodes: ['HUMAN_CALIBRATION_REQUIRED'] },
          versionProvenance: {
            mode: 'replay',
            model: 'handwritten-protocol-fixture',
            productionModelQuality: 'not measured',
          },
        };

    let result = base;
    const timer = setTimeout(() => controller.abort(), isLive ? capability.jobTimeoutMs || 3600000 : 90000);
    update(id, 'running', result);

    try {
      if (signal.aborted) problem('EVALUATION_INTERRUPTED');
      if (isLive) {
        result = await liveRunner.execute(stage, {
          signal,
          expectedConfigDigest: capability.configDigest,
          onProgress(progress) {
            result = progress;
            update(id, 'running', result);
          },
        });
        const passed = result.releaseGate?.passed === true;
        update(
          id,
          passed ? 'passed' : 'failed',
          result,
          passed ? [] : result.releaseGate?.reasonCodes || ['LIVE_RELEASE_GATE_FAILED'],
        );
      } else if (stage === 'security') {
        const { runApplicationSecurityCases, createBoundaryProbe } = await import('../eval/security.mjs');
        const { createApplication } = await import('./application.mjs');
        const dir = await mkdtemp(path.join(os.tmpdir(), 'eval-trace-job-security-'));
        let app;
        try {
          const { provider, prompt } = createBoundaryProbe();
          app = createApplication({ dataDir: dir, provider, evaluationJobs: null });
          await abortable(app.listen(), signal);
          const report = await abortable(runApplicationSecurityCases({ baseUrl: app.baseUrl, prompt }), signal);
          result = { ...base, ...report, costBasis: base.costBasis, modelApiCalls: 0 };
          const passed =
            report.planned > 0 && report.sampleCount === report.planned && report.passed === report.planned &&
            report.failed === 0 &&
            Object.values(report.invariants).every((value) => value === true);
          update(id, passed ? 'passed' : 'failed', result, passed ? [] : ['APPLICATION_SECURITY_REGRESSION']);
        } finally {
          if (app) await app.close();
          await rm(dir, { recursive: true, force: true });
        }
      } else {
        const core = replayProfile.cases;
        if (!Array.isArray(core)) problem('EVALUATION_CASE_SOURCE_INVALID');

        const listed = await abortable(Promise.resolve().then(() => listCases(ownerId)), signal);
        if (l1Config(ownerId).configDigest!==capability.configDigest) problem('EVALUATION_CASES_CHANGED');
        const entries = Array.isArray(listed) ? listed : listed?.cases;
        if (!Array.isArray(entries) || entries.some((item) => !item || typeof item !== 'object')) {
          problem('EVALUATION_CASE_SOURCE_INVALID');
        }

        const selected = entries.filter(item => item.targetDataset !== 'calibration');
        if (!core.length && !selected.length) problem('EVALUATION_CORE_EMPTY');
        if (selected.length > MAX_REVIEWED_CASES) problem('EVALUATION_CASE_SOURCE_INVALID');

        let payloadBytes = 0;
        for (const item of selected) {
          if (item.versionId) {
            payloadBytes+=Buffer.byteLength(JSON.stringify(item.input));
            continue;
          }
          payloadBytes += Buffer.byteLength(typeof item.input?.text === 'string' ? item.input.text : '');
          for (const attachment of Array.isArray(item.input?.attachments) ? item.input.attachments : []) {
            payloadBytes += Buffer.byteLength(typeof attachment.content === 'string' ? attachment.content : '');
          }
        }
        if (payloadBytes > MAX_REVIEWED_PAYLOAD_BYTES) problem('EVALUATION_DATASET_TOO_LARGE');

        const reviewed = structuredClone(selected);
        const scenarios = [
          ...core.map((item) => ({
            id: item.id,
            type: 'core',
            prompt: item.prompt,
            revision: item.revision || '',
            assertions: item.l1Assertions,
            attachments: item.attachments ?? [],
          })),
          ...reviewed.map((item) => item.versionId ? {
            id:item.id,type:'reviewed-regression',versionId:item.versionId,itemId:item.itemId,
            assertions:item.assertionSpec,...(replayInput(item.input)??{blocked:'INPUT_NOT_REPLAYABLE'}),
          } : ({
            id: item.id,
            type: 'reviewed-regression',
            prompt: item.input?.text,
            revision: item.input?.revision || '',
            assertions: item.assertionSpec,
            attachments: item.input?.attachments || [],
          })),
        ];

        const details = [];
        result = {
          ...base,
          agentId: replayProfile.agentId,
          candidateVariant: replayProfile.variant,
          agentHash: replayProfile.agentHash,
          coreCaseCount: core.length,
          regressionCaseCount: reviewed.length,
          excludedCalibrationCases: entries.length - reviewed.length,
          datasetSha256: digest(scenarios),
          planned:scenarios.length,
          details,
        };

        for (const scenario of scenarios) {
          if (signal.aborted) problem('EVALUATION_INTERRUPTED');
          let report;
          try {
            if (scenario.blocked) problem(scenario.blocked);
            if (
              typeof scenario.id !== 'string' ||
              !scenario.id ||
              typeof scenario.prompt !== 'string' ||
              !scenario.prompt.trim() ||
              typeof scenario.revision !== 'string' ||
              !Array.isArray(scenario.attachments)
            ) {
              problem('EVALUATION_CASE_INVALID');
            }
            const validation = evaluateL1Assertions(scenario.assertions, {
              job: { status: 'completed' },
              artifacts: [],
              allTools: [],
              replyText: '',
            });
            if (validation.failures.some((message) => /invalid|unsupported|assertionSpec/.test(message))) {
              problem('EXPORTED_ASSERTION_INVALID');
            }
            report = await runIsolatedReplayCase(scenario, signal, replayProfile);
          } catch (error) {
            if (signal.aborted) throw error;
            report = {
              id: scenario.id || '[invalid case]',
              type: scenario.type,
              passed: false,
              status: scenario.versionId?'blocked':'failed',
              failures: [safeCode(error)],
            };
          }
          const safe = redactor.object(report);
          if (scenario.versionId) Object.assign(safe,{versionId:scenario.versionId,itemId:scenario.itemId});
          if (report.artifactHashes) safe.artifactHashes = report.artifactHashes;
          details.push(safe);
          result.sampleCount = details.length;
          result.passed = details.filter((item) => item.passed).length;
          result.failed = details.length - result.passed;
          result.blockedCaseCount=details.filter(item=>item.status==='blocked').length;
          result.evaluatedCaseCount=result.sampleCount-result.blockedCaseCount;
          update(id, 'running', result);
        }

        if (l1Config(ownerId).configDigest!==capability.configDigest) problem('EVALUATION_CASES_CHANGED');
        update(
          id,
          result.sampleCount > 0 && result.failed === 0 ? 'passed' : 'failed',
          result,
          result.failed ? ['L1_REGRESSION_FAILED'] : [],
        );
      }
    } catch (error) {
      update(
        id,
        closing ? 'unconfirmed' : 'failed',
        result,
        [closing ? 'EVALUATION_INTERRUPTED' : signal.aborted ? 'EVALUATION_TIMED_OUT' : safeCode(error)],
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // Resolve obligations outside the history page. A completed check for a
  // different administrator cannot replace a missing or stale one. Only the
  // release controller sees these receipts, never a caller of list(ownerId).
  function requiredReceipts() {
    if (!caseRevision || !replayProfile) return [];
    const revisions = caseRevision(null);
    const owners = new Set(revisions.map(row => row.snapshotOwner).filter(Boolean));
    if (!owners.size) return [];
    const last = db.prepare(`SELECT * FROM evaluation_jobs WHERE stage='L1' AND owner_id=?
      ORDER BY created_ms DESC,rowid DESC LIMIT 1`);
    return [...owners].map(owner => {
      const revision = revisions.filter(row => !row.snapshotOwner || row.snapshotOwner===owner);
      const row = last.get(owner);
      return { configDigest:digest([replayProfile.configDigest,revision]), run:row ? view(row) : null };
    });
  }

  return {
    requiredReceipts,
    list(ownerId=null) {
      if (closed) problem('EVALUATION_DRIVER_CLOSED');
      // The internal release check uses the full application revision. A
      // receipt for just one owner cannot clear another owner's obligations.
      const runs = all(`SELECT * FROM evaluation_jobs WHERE owner_id IS NULL OR ? IS NULL OR owner_id=?
        ORDER BY created_ms DESC,rowid DESC LIMIT 200`,ownerId,ownerId).map(view);
      const latestLive = runs.find(
        (item) => ['L2', 'L3'].includes(item.stage) && item.status === 'passed' && item.pareto?.available === true,
      );
      const current=capabilities(ownerId);
      for (const run of runs) if (run.stage==='L1') {
        run.current=!!current.L1.available && !!run.configurationSha256 && run.configurationSha256===current.L1.configDigest;
      }
      return {
        source: 'persisted-key-free-evaluation',
        runs,
        capabilities: current,
        pareto: latestLive
          ? { ...latestLive.pareto, runId: latestLive.id }
          : { available: false, reasonCodes: ['LIVE_PARETO_EVIDENCE_REQUIRED'] },
      };
    },

    async start(stage, ownerId=null) {
      if (closing) problem('EVALUATION_DRIVER_CLOSED');
      if (!['L1', 'security', 'L2', 'L3'].includes(stage)) problem('EVALUATION_STAGE_INVALID', 400);
      const capability = capabilities(ownerId)[stage];
      if (!capability.available) problem(capability.reasonCodes[0]);
      if (active) problem('EVALUATION_BUSY');

      const id = randomUUID();
      const now = Date.now();
      const isLive = ['L2', 'L3'].includes(stage);
      transaction(() => {
        if (all("SELECT id FROM evaluation_jobs WHERE status IN ('queued','running')").length) {
          problem('EVALUATION_BUSY');
        }
        run(
          'INSERT INTO evaluation_jobs(id,stage,status,owner_pid,created_ms,updated_ms,owner_id,result_json) VALUES(?,?,?,?,?,?,?,?)',
          id,
          stage,
          'queued',
          process.pid,
          now,
          now,
          stage==='L1'?ownerId:null,
          JSON.stringify({
            source: capability.source,
            sampleCount: null,
            passed: null,
            failed: null,
            costBasis: isLive ? 'live-accounting-incomplete' : 'zero-model-api-calls',
            modelApiCalls: isLive ? null : 0,
          }),
        );
      });

      controller = new AbortController();
      active = Promise.resolve()
        .then(() => execute(id, stage, controller.signal, capability, ownerId))
        .finally(() => {
          active = null;
          controller = null;
        });

      const created = view(all('SELECT * FROM evaluation_jobs WHERE id=?', id)[0]);
      return { ...created, run: created };
    },

    close() {
      if (closePromise) return closePromise;
      closing = true;
      controller?.abort();
      closePromise = (async () => {
        try {
          await active;
          if (ownsDb) {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            db.close();
          }
        } finally {
          owners.delete(filename);
          closed = true;
        }
      })();
      return closePromise;
    },
  };
}
