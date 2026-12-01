CREATE TABLE eval_trace.cluster_outbox (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, id uuid NOT NULL, thread_id text NOT NULL,
  task_id text NOT NULL, step_index integer NOT NULL CHECK(step_index>=0), queue_id text NOT NULL,
  trace_id text NOT NULL CHECK(trace_id ~ '^[a-f0-9]{32}$'), snapshot jsonb NOT NULL CHECK(octet_length(snapshot::text)<=16384),
  idempotency_key text NOT NULL CHECK(idempotency_key ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), claim_token uuid, lease_until timestamptz,
  next_attempt timestamptz NOT NULL DEFAULT now(), hydrated boolean NOT NULL DEFAULT false,
  last_code text, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(instance_id,owner_id,id), UNIQUE(instance_id,owner_id,thread_id,task_id,step_index,queue_id),
  UNIQUE(instance_id,idempotency_key),
  FOREIGN KEY(instance_id,owner_id,thread_id) REFERENCES eval_trace.sessions(instance_id,owner_id,id),
  FOREIGN KEY(instance_id,owner_id,task_id,thread_id) REFERENCES eval_trace.tasks(instance_id,owner_id,id,thread_id),
  FOREIGN KEY(instance_id,owner_id,trace_id) REFERENCES eval_trace.turns(instance_id,owner_id,trace_id)
);
CREATE INDEX cluster_outbox_claim ON eval_trace.cluster_outbox(instance_id,owner_id,next_attempt,created_at) WHERE status IN ('queued','running');
CREATE TRIGGER owner_guard BEFORE INSERT OR UPDATE OR DELETE ON eval_trace.cluster_outbox FOR EACH ROW EXECUTE FUNCTION eval_trace.owner_write_guard();
GRANT SELECT,INSERT,UPDATE,DELETE ON eval_trace.cluster_outbox TO eval_trace_node_a,eval_trace_node_b,eval_trace_node_c;
