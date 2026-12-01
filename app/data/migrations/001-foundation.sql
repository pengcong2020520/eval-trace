CREATE SCHEMA IF NOT EXISTS eval_trace;
CREATE TABLE eval_trace.shards (
  instance_id uuid NOT NULL, shard_id text NOT NULL,
  node_id text NOT NULL CHECK(node_id IN ('node-a','node-b','node-c')),
  epoch bigint NOT NULL CHECK(epoch >= 0), PRIMARY KEY(instance_id,shard_id)
);
CREATE TABLE eval_trace.control_terms (
  instance_id uuid PRIMARY KEY, node_id text NOT NULL CHECK(node_id IN ('node-a','node-b','node-c')),
  epoch bigint NOT NULL CHECK(epoch >= 0)
);
CREATE TABLE eval_trace.owners (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, shard_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('user','eval','shadow')), PRIMARY KEY(instance_id,owner_id),
  FOREIGN KEY(instance_id,shard_id) REFERENCES eval_trace.shards(instance_id,shard_id)
);
-- Row locks require UPDATE privilege. These bounded SECURITY DEFINER readers hold
-- mapping locks without granting node roles any ability to mutate ownership.
CREATE FUNCTION eval_trace.lock_owner_mapping(inst uuid, owner uuid) RETURNS TABLE(node_id text,epoch bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,eval_trace,pg_temp AS $$
  SELECT s.node_id,s.epoch FROM eval_trace.owners o JOIN eval_trace.shards s USING(instance_id,shard_id)
    WHERE o.instance_id=inst AND o.owner_id=owner FOR SHARE OF o,s
$$;
CREATE FUNCTION eval_trace.lock_control_mapping(inst uuid) RETURNS TABLE(node_id text,epoch bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,eval_trace,pg_temp AS $$
  SELECT c.node_id,c.epoch FROM eval_trace.control_terms c WHERE c.instance_id=inst FOR SHARE
$$;
REVOKE ALL ON FUNCTION eval_trace.lock_owner_mapping(uuid,uuid),eval_trace.lock_control_mapping(uuid) FROM PUBLIC;
CREATE FUNCTION eval_trace.owner_write_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,eval_trace AS $$
DECLARE r jsonb; mapping record; BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) AND current_setting('app.maintenance',true)='on' THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(CASE WHEN TG_OP='INSERT' THEN jsonb_build_array(to_jsonb(NEW)) WHEN TG_OP='DELETE' THEN jsonb_build_array(to_jsonb(OLD)) ELSE jsonb_build_array(to_jsonb(OLD),to_jsonb(NEW)) END) LOOP
    SELECT * INTO mapping FROM eval_trace.lock_owner_mapping((r->>'instance_id')::uuid,(r->>'owner_id')::uuid);
    IF mapping IS NULL OR mapping.node_id IS DISTINCT FROM current_setting('app.node',true)
      OR current_user IS DISTINCT FROM 'eval_trace_' || replace(mapping.node_id,'-','_')
      OR mapping.epoch::text IS DISTINCT FROM nullif(current_setting('app.shard_epoch',true),'')
      OR r->>'owner_id' IS DISTINCT FROM nullif(current_setting('app.owner_id',true),'') THEN
      RAISE EXCEPTION 'owner write requires current shard lease and owner context' USING ERRCODE='SH001';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE FUNCTION eval_trace.global_write_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,eval_trace AS $$
DECLARE mapping record; inst uuid; BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) AND current_setting('app.maintenance',true)='on' THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  FOR inst IN SELECT value::uuid FROM jsonb_array_elements_text(CASE WHEN TG_OP='INSERT' THEN jsonb_build_array(NEW.instance_id) WHEN TG_OP='DELETE' THEN jsonb_build_array(OLD.instance_id) ELSE jsonb_build_array(OLD.instance_id,NEW.instance_id) END) LOOP
    SELECT * INTO mapping FROM eval_trace.lock_control_mapping(inst);
    IF mapping IS NULL OR mapping.node_id IS DISTINCT FROM current_setting('app.node',true)
       OR current_user IS DISTINCT FROM 'eval_trace_' || replace(mapping.node_id,'-','_')
       OR mapping.epoch::text IS DISTINCT FROM nullif(current_setting('app.control_epoch',true),'') THEN
      RAISE EXCEPTION 'global write requires current control lease' USING ERRCODE='SH001';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TABLE eval_trace.sessions (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, id text NOT NULL, name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(instance_id,owner_id,id),
  FOREIGN KEY(instance_id,owner_id) REFERENCES eval_trace.owners(instance_id,owner_id)
);
CREATE TABLE eval_trace.tasks (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, id text NOT NULL, thread_id text NOT NULL,
  agent_hash text NOT NULL CHECK(agent_hash ~ '^[a-f0-9]{64}$'), variant text NOT NULL, experiment_id text,
  status text NOT NULL CHECK(status IN ('queued','running','waiting','completed','failed','cancelled','unconfirmed','needs-review')),
  is_seed boolean NOT NULL DEFAULT false, is_shadow boolean NOT NULL DEFAULT false, is_eval boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  elapsed_ms integer NOT NULL DEFAULT 0 CHECK(elapsed_ms>=0), revise_count integer NOT NULL DEFAULT 0 CHECK(revise_count>=0), contract_passed boolean,
  PRIMARY KEY(instance_id,owner_id,id),
  UNIQUE(instance_id,owner_id,id,thread_id),
  FOREIGN KEY(instance_id,owner_id,thread_id) REFERENCES eval_trace.sessions(instance_id,owner_id,id),
  CHECK(finished_at IS NULL OR finished_at>=created_at)
);
CREATE TABLE eval_trace.turns (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, id text NOT NULL, task_id text NOT NULL,
  step_index integer NOT NULL CHECK(step_index>=0), trace_id text NOT NULL CHECK(trace_id ~ '^[a-f0-9]{32}$'),
  snapshot jsonb NOT NULL CHECK(octet_length(snapshot::text)<=16384), elapsed_ms integer NOT NULL CHECK(elapsed_ms>=0),
  PRIMARY KEY(instance_id,owner_id,id), UNIQUE(instance_id,owner_id,trace_id),
  FOREIGN KEY(instance_id,owner_id,task_id) REFERENCES eval_trace.tasks(instance_id,owner_id,id)
);
CREATE TABLE eval_trace.workspace_facts (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, path text NOT NULL,
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), size bigint NOT NULL CHECK(size>=0),
  PRIMARY KEY(instance_id,owner_id,path), FOREIGN KEY(instance_id,owner_id) REFERENCES eval_trace.owners(instance_id,owner_id),
  CHECK(path ~ '^(inputs|drafts|outputs)/' AND path !~ '(^|/)\.\.?(/|$)' AND position(chr(92) in path)=0)
);
CREATE TABLE eval_trace.usage (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, id uuid NOT NULL, task_id text NOT NULL,
  cost numeric NOT NULL CHECK(cost>=0 AND cost<1000000), currency text NOT NULL CHECK(currency IN ('CNY','USD')),
  source text NOT NULL CHECK(source IN ('live','fixture')), is_shadow boolean NOT NULL DEFAULT false,
  price_known boolean NOT NULL, CHECK(source='fixture' OR price_known),
  PRIMARY KEY(instance_id,owner_id,id), FOREIGN KEY(instance_id,owner_id,task_id) REFERENCES eval_trace.tasks(instance_id,owner_id,id)
);
CREATE TABLE eval_trace.adoption_events (
  instance_id uuid NOT NULL, owner_id uuid NOT NULL, task_id text NOT NULL, event_key text NOT NULL,
  event_type text NOT NULL CHECK(event_type IN ('rating_up','rating_down','artifact_adopted','confirm','revise','cancel')),
  created_at timestamptz NOT NULL DEFAULT now(), edit_distance numeric CHECK(edit_distance>=0 AND edit_distance<=1),
  PRIMARY KEY(instance_id,owner_id,task_id,event_key), FOREIGN KEY(instance_id,owner_id,task_id) REFERENCES eval_trace.tasks(instance_id,owner_id,id)
);
CREATE FUNCTION eval_trace.usage_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,eval_trace AS $$
DECLARE expected boolean; BEGIN
  SELECT is_shadow INTO expected FROM eval_trace.tasks WHERE instance_id=NEW.instance_id AND owner_id=NEW.owner_id AND id=NEW.task_id;
  IF expected IS NOT NULL AND expected IS DISTINCT FROM NEW.is_shadow THEN RAISE EXCEPTION 'usage shadow flag must match task' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usage_binding_guard BEFORE INSERT OR UPDATE ON eval_trace.usage FOR EACH ROW EXECUTE FUNCTION eval_trace.usage_binding_guard();
CREATE TABLE eval_trace.rollout_policies (
  instance_id uuid NOT NULL, agent_id text NOT NULL, policy jsonb NOT NULL CHECK(
    jsonb_typeof(policy)='object' AND policy ?& ARRAY['mode','weight','stableHash','canaryHash','blockedHashes','minUsersPerArm','minTasksPerArm']
    AND (policy->>'stableHash') ~ '^[a-f0-9]{64}$' AND (policy->>'canaryHash') ~ '^[a-f0-9]{64}$'
    AND policy->>'stableHash'<>policy->>'canaryHash' AND jsonb_typeof(policy->'blockedHashes')='array'
    AND ((policy->>'mode' IN ('off','shadow') AND (policy->>'weight')::int=0)
      OR (policy->>'mode'='canary' AND (policy->>'weight')::int IN (5,20))
      OR (policy->>'mode'='ab_50_50' AND (policy->>'weight')::int=50)
      OR (policy->>'mode'='full' AND (policy->>'weight')::int=100))),
  rollback_epoch bigint NOT NULL DEFAULT 0 CHECK(rollback_epoch>=0), revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
  PRIMARY KEY(instance_id,agent_id)
);
CREATE TABLE eval_trace.rollout_operations (
  instance_id uuid NOT NULL, id uuid NOT NULL, agent_id text NOT NULL, actor_id uuid NOT NULL, reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(instance_id,id),
  FOREIGN KEY(instance_id,agent_id) REFERENCES eval_trace.rollout_policies(instance_id,agent_id)
);
DO $$ DECLARE r text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sessions','tasks','turns','workspace_facts','usage','adoption_events'] LOOP
    EXECUTE format('CREATE TRIGGER owner_guard BEFORE INSERT OR UPDATE OR DELETE ON eval_trace.%I FOR EACH ROW EXECUTE FUNCTION eval_trace.owner_write_guard()',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['rollout_policies','rollout_operations'] LOOP
    EXECUTE format('CREATE TRIGGER global_guard BEFORE INSERT OR UPDATE OR DELETE ON eval_trace.%I FOR EACH ROW EXECUTE FUNCTION eval_trace.global_write_guard()',t);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['eval_trace_node_a','eval_trace_node_b','eval_trace_node_c'] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT',r); END IF;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolcanlogin)) THEN RAISE EXCEPTION 'existing node role violates least privilege'; END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA eval_trace TO %I',r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION eval_trace.lock_owner_mapping(uuid,uuid),eval_trace.lock_control_mapping(uuid) TO %I',r);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA eval_trace TO %I',r);
    EXECUTE format('GRANT INSERT,UPDATE,DELETE ON eval_trace.sessions,eval_trace.tasks,eval_trace.turns,eval_trace.workspace_facts,eval_trace.usage,eval_trace.adoption_events TO %I',r);
    EXECUTE format('GRANT INSERT,UPDATE ON eval_trace.rollout_policies,eval_trace.rollout_operations TO %I',r);
  END LOOP;
END $$;
