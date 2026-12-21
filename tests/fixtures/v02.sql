-- sqlite_schema from archive/v0.2-with-vertical-demos, tables read during upgrade.
CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, agent_variant TEXT, agent_hash TEXT, experiment_id TEXT, is_whitelist INTEGER NOT NULL DEFAULT 0);
CREATE TABLE tasks (owner_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id), status TEXT NOT NULL,
      step_index INTEGER NOT NULL DEFAULT 0, revise_count INTEGER NOT NULL DEFAULT 0, request_hash TEXT NOT NULL, prompt TEXT NOT NULL, revision TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL, storage_key TEXT NOT NULL, result_json TEXT, error_json TEXT, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, agent_variant TEXT, is_shadow INTEGER NOT NULL DEFAULT 0, agent_hash TEXT, proposal_json TEXT, scene TEXT,
      PRIMARY KEY(owner_id,id));
CREATE TABLE turns (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, step_index INTEGER NOT NULL,
      revise_count INTEGER NOT NULL, status TEXT NOT NULL, result_json TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      previous_trace_id TEXT, previous_span_id TEXT, created_ms INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL);
CREATE TABLE triage (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL, step_index INTEGER NOT NULL,
      trace_id TEXT, text TEXT NOT NULL, reasons_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_ms INTEGER NOT NULL, source_bucket TEXT NOT NULL DEFAULT 'anomaly_funnel', audit_seed TEXT, sampling_json TEXT, updated_ms INTEGER, metadata_json TEXT,
      UNIQUE(owner_id,session_id,task_id,step_index));
CREATE TABLE cases (id TEXT PRIMARY KEY, queue_id TEXT UNIQUE NOT NULL REFERENCES triage(id), content_hash TEXT NOT NULL, case_json TEXT NOT NULL, tdd_status TEXT NOT NULL DEFAULT 'unverified');
CREATE TABLE eval_run_records (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      variant TEXT NOT NULL,
      git_ref TEXT,
      provider TEXT NOT NULL,
      provenance TEXT NOT NULL,
      dataset_id TEXT,
      dataset_sha256 TEXT NOT NULL,
      repeat_k INTEGER NOT NULL DEFAULT 1,
      summary_json TEXT NOT NULL,
      cases_json TEXT NOT NULL,
      created_ms INTEGER NOT NULL
    );
CREATE TABLE evaluation_jobs(
        id TEXT PRIMARY KEY,
        stage TEXT NOT NULL,
        status TEXT NOT NULL,
        owner_pid INTEGER,
        created_ms INTEGER NOT NULL,
        updated_ms INTEGER NOT NULL,
        result_json TEXT NOT NULL,
        reason_json TEXT NOT NULL DEFAULT '[]'
      );
