import { digest, endpoint, nonempty, sha256, timestamp, fail } from './validation.mjs';

export const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const GO_CATALOG_URL = 'https://opencode.ai/inference/go/v1/models';
export const JUDGE_USER_AGENT = 'eval-trace/0.2.0';

export function judgeSessionId(rubric, input) { return digest({ rubric, input }); }

/** All URL options are trusted bootstrap configuration, never HTTP request fields. */
export function revisionContext({ baseUrl, revisionPolicy = 'response-revision', catalogBaseUrl, trustedGatewayBaseUrl, billingProvider } = {}) {
  if (!['response-revision', 'catalog-attested'].includes(revisionPolicy)) fail('JUDGE_REVISION_POLICY_INVALID');
  if (revisionPolicy === 'response-revision') return { revisionPolicy };
  const base = endpoint(baseUrl, 'judge base URL');
  if (base === GO_BASE_URL) {
    if (catalogBaseUrl !== undefined && catalogBaseUrl !== GO_BASE_URL) fail('JUDGE_CATALOG_CONFIG_INVALID');
    return { revisionPolicy, catalogUrl: GO_CATALOG_URL, transport: 'official-https' };
  }
  const trusted = endpoint(trustedGatewayBaseUrl, 'trusted gateway base URL');
  const catalog = endpoint(catalogBaseUrl, 'catalog base URL');
  if (billingProvider !== 'opencode-go' || base !== trusted || catalog !== trusted || !new URL(trusted).pathname.endsWith('/v1')) fail('JUDGE_CATALOG_CONFIG_INVALID');
  return { revisionPolicy, catalogUrl: `${trusted}/models`, transport: 'trusted-go-gateway', configuredGatewayBaseUrl: trusted, billingProvider };
}

export function modelCatalogEntry(value, model, modelRevision) {
  if (!value || value.id !== model || value.canonical_id !== modelRevision) fail('JUDGE_CATALOG_REVISION_MISMATCH');
  for (const key of ['id', 'canonical_id']) nonempty(value[key], key, 256);
  for (const key of ['release_date', 'last_updated']) {
    if (typeof value[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value[key]) || !Number.isFinite(Date.parse(value[key])) || new Date(value[key]).toISOString().slice(0, 10) !== value[key]) fail('JUDGE_CATALOG_INVALID');
  }
  return { id: value.id, canonical_id: value.canonical_id, release_date: value.release_date, last_updated: value.last_updated };
}

export async function readBoundedJson(response, maxBytes = 262144) {
  if (!response.body) fail('JUDGE_RESPONSE_INVALID');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > maxBytes) fail('JUDGE_RESPONSE_TOO_LARGE'); chunks.push(chunk); }
  try { return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail('JUDGE_RESPONSE_INVALID'); }
}

export async function fetchModelCatalog({ context, model, modelRevision, sessionId, apiKey, fetchImpl = globalThis.fetch, signal, timeoutMs = 30000 }) {
  sha256(sessionId, 'sessionId');
  let response;
  try {
    response = await fetchImpl(context.catalogUrl, { headers: { accept: 'application/json', 'user-agent': JUDGE_USER_AGENT, 'x-opencode-session': sessionId,
      ...(context.transport === 'trusted-go-gateway' ? { authorization: `Bearer ${apiKey}` } : {}) }, cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
  } catch { fail('JUDGE_CATALOG_UNAVAILABLE'); }
  if (!response.ok) { await response.body?.cancel(); fail('JUDGE_CATALOG_HTTP_FAILED'); }
  const catalog = await readBoundedJson(response, 1048576);
  if (!Array.isArray(catalog.data)) fail('JUDGE_CATALOG_INVALID');
  const matches = catalog.data.filter((entry) => entry?.id === model);
  if (matches.length !== 1) fail('JUDGE_CATALOG_MODEL_MISSING');
  const entry = modelCatalogEntry(matches[0], model, modelRevision);
  return { entry, digest: digest(entry), fetchedAt: new Date().toISOString() };
}

export function validateRevisionEvidence(evidence, { model, modelRevision, revisionPolicy = 'response-revision', context, requestIds } = {}) {
  if (!evidence || evidence.kind !== revisionPolicy || evidence.model !== model || evidence.modelRevision !== modelRevision) fail('JUDGE_REVISION_EVIDENCE_INVALID');
  if (revisionPolicy === 'response-revision') {
    if (!Array.isArray(evidence.responses) || evidence.responses.length !== 2 || evidence.responses.some((r, i) => r.modelRevision !== modelRevision || r.requestId !== requestIds?.[i])) fail('JUDGE_REVISION_EVIDENCE_INVALID');
    return evidence;
  }
  if (revisionPolicy !== 'catalog-attested' || !context || evidence.catalogUrl !== context.catalogUrl || evidence.transport !== context.transport) fail('JUDGE_REVISION_EVIDENCE_INVALID');
  for (const sample of [evidence.before, evidence.after]) {
    const entry = modelCatalogEntry(sample?.entry, model, modelRevision);
    if (digest(entry) !== sample.digest || Object.keys(sample.entry).length !== 4) fail('JUDGE_CATALOG_PROOF_INVALID');
    timestamp(sample.fetchedAt, 'catalog fetchedAt');
  }
  if (evidence.before.digest !== evidence.after.digest || Date.parse(evidence.before.fetchedAt) > Date.parse(evidence.after.fetchedAt)) fail('JUDGE_CATALOG_DRIFT');
  if (context.transport === 'official-https' ? context.catalogUrl !== GO_CATALOG_URL : context.billingProvider !== 'opencode-go' || context.catalogUrl !== `${context.configuredGatewayBaseUrl}/models`) fail('JUDGE_CATALOG_CONFIG_INVALID');
  return evidence;
}
