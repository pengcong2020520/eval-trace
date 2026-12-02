import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../app/server/application.mjs';
import { migratePostgres,openPostgres } from '../app/data/postgres.mjs';
const env=process.env,dataDir=env.APP_DATA_DIR || path.resolve('.data');
const instanceId=env.APP_PLATFORM_INSTANCE_ID;
if(!/^[a-f0-9-]{36}$/.test(instanceId || '') || !/^[a-f0-9]{64}$/.test(env.DATABASE_RUNTIME_PASSWORD || ''))throw new Error('Protected data-plane bootstrap configuration is required');
const accounts=[{username:'admin',role:'admin',password:env.APP_ADMIN_PASSWORD}];
for(let i=1;i<=4;i++)accounts.push({username:`eval_slot_0${i}`,role:'user',password:env.APP_EVAL_PASSWORD});
const app=createApplication({dataDir,provider:{mode:'native',evidenceMode:'live-model',generate:async()=>{throw new Error('bootstrap never generates');}},accounts});
await app.close();
const db=new DatabaseSync(path.join(dataDir,'eval-trace.sqlite'));
const owners=db.prepare('SELECT id,username FROM users').all();db.close();
const pool=openPostgres(`postgresql://postgres:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${env.POSTGRES_HOST || 'postgres'}:5432/eval_trace`);
try{
 await migratePostgres(pool);
 const role='eval_trace_app';
 const exists=(await pool.query('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=$1',[role])).rows[0];
 if(exists && (exists.rolsuper || exists.rolcreatedb || exists.rolcreaterole))throw new Error('Existing runtime principal is unsafe');
 const stmt=(await pool.query("SELECT format($1::text,$2::text,$3::text) AS sql",[exists?'ALTER ROLE %I PASSWORD %L':'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',role,env.DATABASE_RUNTIME_PASSWORD])).rows[0].sql;
 await pool.query(stmt);await pool.query('GRANT eval_trace_node_a TO eval_trace_app');
 await pool.query('INSERT INTO eval_trace.shards VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING',[instanceId,'local','node-a']);
 await pool.query('INSERT INTO eval_trace.control_terms VALUES($1,$2,1) ON CONFLICT DO NOTHING',[instanceId,'node-a']);
 for(const owner of owners)await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[instanceId,owner.id,'local',owner.username.startsWith('eval_slot_')?'eval':'user']);
 if(env.SHADOW_OWNER_ID)await pool.query('INSERT INTO eval_trace.owners VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[instanceId,env.SHADOW_OWNER_ID,'local','shadow']);
 console.log('DATA PLANE READY: checksummed schema, restricted principal, durable owner mapping');
}finally{await pool.end();}
