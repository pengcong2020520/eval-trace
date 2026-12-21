CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_ms INTEGER NOT NULL);
CREATE TABLE api_keys(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL, created_by TEXT NOT NULL, last_used_ms INTEGER, expires_ms INTEGER,
  revoked_ms INTEGER, created_ms INTEGER NOT NULL
);

CREATE TABLE traces(
  trace_id TEXT PRIMARY KEY, name TEXT NOT NULL, session_id TEXT, parent_trace_id TEXT,
  owner_id TEXT NOT NULL, source TEXT NOT NULL, environment TEXT NOT NULL DEFAULT 'development',
  provenance TEXT NOT NULL, experiment_id TEXT, dataset_item_id TEXT, trial_index INTEGER,
  agent_id TEXT, agent_version TEXT, agent_hash TEXT, model TEXT, status TEXT NOT NULL, error_code TEXT,
  input_preview TEXT NOT NULL DEFAULT '', output_preview TEXT NOT NULL DEFAULT '', tool_names TEXT NOT NULL DEFAULT '',
  input_json TEXT, output_json TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', tags_json TEXT NOT NULL DEFAULT '[]',
  start_ms INTEGER NOT NULL, end_ms INTEGER, elapsed_ms INTEGER, queue_wait_ms INTEGER, ttft_ms INTEGER,
  input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
  cost_amount REAL, cost_currency TEXT, cost_source TEXT, span_count INTEGER NOT NULL DEFAULT 0,
  has_bloat INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL
);
CREATE INDEX idx_traces_created ON traces(created_ms DESC);
CREATE INDEX idx_traces_session ON traces(session_id,start_ms);
CREATE INDEX idx_traces_owner ON traces(owner_id,created_ms DESC);
CREATE INDEX idx_traces_experiment ON traces(experiment_id,dataset_item_id);
CREATE INDEX idx_traces_filter ON traces(source,status,agent_version,created_ms DESC);
CREATE INDEX idx_traces_retention ON traces(pinned,created_ms);

CREATE TABLE spans(
  trace_id TEXT NOT NULL REFERENCES traces ON DELETE CASCADE, span_id TEXT NOT NULL,
  parent_span_id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, status_message TEXT,
  start_ms INTEGER, end_ms INTEGER, elapsed_ms INTEGER, ttft_ms INTEGER, decode_ms INTEGER,
  input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
  payload_bytes INTEGER, fed_bytes INTEGER, truncated INTEGER NOT NULL DEFAULT 0,
  reasoning_mode TEXT NOT NULL DEFAULT 'unavailable', input_json TEXT, output_json TEXT,
  attributes_json TEXT NOT NULL DEFAULT '{}', links_json TEXT NOT NULL DEFAULT '[]',
  model TEXT, cost_amount REAL, cost_currency TEXT, cost_source TEXT, trace_status TEXT, error_code TEXT,
  PRIMARY KEY(trace_id,span_id)
);
CREATE INDEX idx_spans_trace ON spans(trace_id,start_ms);
CREATE VIRTUAL TABLE traces_fts USING fts5(
  trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names,
  content='traces',content_rowid='rowid'
);
CREATE TRIGGER trace_added AFTER INSERT ON traces BEGIN
  INSERT INTO traces_fts(rowid,trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names)
  VALUES(new.rowid,new.trace_id,new.session_id,new.agent_version,new.model,new.error_code,new.input_preview,new.output_preview,new.tool_names);
END;
CREATE TRIGGER trace_removed AFTER DELETE ON traces BEGIN
  INSERT INTO traces_fts(traces_fts,rowid,trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names)
  VALUES('delete',old.rowid,old.trace_id,old.session_id,old.agent_version,old.model,old.error_code,old.input_preview,old.output_preview,old.tool_names);
END;
CREATE TRIGGER trace_changed AFTER UPDATE OF trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names ON traces BEGIN
  INSERT INTO traces_fts(traces_fts,rowid,trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names)
  VALUES('delete',old.rowid,old.trace_id,old.session_id,old.agent_version,old.model,old.error_code,old.input_preview,old.output_preview,old.tool_names);
  INSERT INTO traces_fts(rowid,trace_id,session_id,agent_version,model,error_code,input_preview,output_preview,tool_names)
  VALUES(new.rowid,new.trace_id,new.session_id,new.agent_version,new.model,new.error_code,new.input_preview,new.output_preview,new.tool_names);
END;

CREATE TABLE datasets(
  id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK(kind IN ('regression','capability','calibration','mixed')),
  created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
);
CREATE TABLE dataset_versions(
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets, version INTEGER NOT NULL,
  content_sha256 TEXT NOT NULL, item_count INTEGER NOT NULL, split_counts_json TEXT NOT NULL,
  frozen INTEGER NOT NULL DEFAULT 1, notes TEXT, created_by TEXT NOT NULL, created_ms INTEGER NOT NULL,
  UNIQUE(dataset_id,version), UNIQUE(dataset_id,id)
);
CREATE TABLE dataset_items(
  id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets, version_id TEXT, item_key TEXT NOT NULL,
  split TEXT NOT NULL CHECK(split IN ('regression','capability','train','dev','test')),
  tier TEXT, case_type TEXT, tags_json TEXT NOT NULL DEFAULT '[]', input_json TEXT NOT NULL,
  expected_json TEXT, assertions_json TEXT NOT NULL DEFAULT '{}', source_trace_id TEXT REFERENCES traces,
  source_span_id TEXT, tdd_status TEXT, status TEXT NOT NULL DEFAULT 'draft', created_ms INTEGER NOT NULL,
  FOREIGN KEY(dataset_id,version_id) REFERENCES dataset_versions(dataset_id,id)
);
CREATE UNIQUE INDEX idx_dataset_keys ON dataset_items(dataset_id,ifnull(version_id,''),item_key);
CREATE INDEX idx_items_source ON dataset_items(source_trace_id);

CREATE TABLE experiments(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, version_id TEXT REFERENCES dataset_versions, dataset_sha256 TEXT,
  agent_id TEXT, agent_version TEXT, agent_hash TEXT, provider TEXT, provenance TEXT NOT NULL,
  repeat_k INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, summary_json TEXT NOT NULL DEFAULT '{}',
  config_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
);
CREATE INDEX idx_experiments_time ON experiments(created_ms DESC);
CREATE TABLE trials(
  id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments, dataset_item_id TEXT REFERENCES dataset_items,
  item_key TEXT NOT NULL, trial_index INTEGER NOT NULL, trace_id TEXT REFERENCES traces, status TEXT NOT NULL,
  passed INTEGER, elapsed_ms INTEGER, cost_amount REAL, cost_currency TEXT, result_json TEXT NOT NULL,
  UNIQUE(experiment_id,item_key,trial_index)
);
CREATE INDEX idx_trials_source ON trials(trace_id);
CREATE TABLE evaluators(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, rubric TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, config_json TEXT NOT NULL DEFAULT '{}', published_id TEXT,
  created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
);
CREATE TABLE scores(
  id TEXT PRIMARY KEY, evaluator_id TEXT REFERENCES evaluators, target_type TEXT NOT NULL,
  target_id TEXT NOT NULL, trace_id TEXT REFERENCES traces ON DELETE CASCADE, name TEXT NOT NULL,
  value REAL, label TEXT, explanation TEXT, evidence_json TEXT, source TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE INDEX idx_scores_target ON scores(target_type,target_id);
CREATE INDEX idx_scores_trace ON scores(trace_id);
CREATE TABLE calibrations(
  id TEXT PRIMARY KEY, evaluator_id TEXT NOT NULL REFERENCES evaluators, revision INTEGER NOT NULL,
  tp INTEGER, fp INTEGER, tn INTEGER, fn INTEGER, tpr REAL, tnr REAL, cohen_kappa REAL,
  report_json TEXT NOT NULL, source TEXT NOT NULL, passed INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE TABLE failure_taxonomy(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  merged_into TEXT REFERENCES failure_taxonomy, updated_ms INTEGER NOT NULL
);
INSERT INTO failure_taxonomy(id,name,updated_ms) VALUES
  ('F1','上下文缺失或污染',0),('F2','工具或必读技能契约违背',0),('F3','规则或人工确认边界违背',0),
  ('F4','状态或修订丢失',0),('F5','输入完整但推理失误',0);
CREATE TABLE review_queue(
  id TEXT PRIMARY KEY, trace_id TEXT REFERENCES traces ON DELETE SET NULL, other_trace_id TEXT REFERENCES traces ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'single', status TEXT NOT NULL DEFAULT 'pending', priority INTEGER NOT NULL DEFAULT 0,
  material_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE INDEX idx_review_status ON review_queue(status,priority,created_ms);
CREATE INDEX idx_review_trace ON review_queue(trace_id,status);
CREATE INDEX idx_review_other_trace ON review_queue(other_trace_id,status);
CREATE TABLE review_decisions(
  id TEXT PRIMARY KEY, queue_id TEXT NOT NULL REFERENCES review_queue, reviewer_id TEXT NOT NULL,
  role TEXT NOT NULL, status TEXT NOT NULL, verdict TEXT, failure_id TEXT REFERENCES failure_taxonomy,
  data_json TEXT NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
  UNIQUE(queue_id,reviewer_id)
);
