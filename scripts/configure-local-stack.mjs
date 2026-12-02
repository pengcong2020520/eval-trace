import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile, readFile, chmod } from 'node:fs/promises';

const secret = () => randomBytes(32).toString('hex');
const generated = Object.fromEntries(['POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'CLICKHOUSE_PASSWORD', 'MINIO_ROOT_PASSWORD', 'LANGFUSE_NEXTAUTH_SECRET', 'LANGFUSE_SALT', 'LANGFUSE_ENCRYPTION_KEY', 'LANGFUSE_REVIEWER_PASSWORD', 'BIFROST_ADMIN_PASSWORD', 'OTEL_INGEST_TOKEN', 'APP_ADMIN_PASSWORD', 'APP_EVAL_PASSWORD', 'AGENT_EVAL_RESET_SECRET', 'DATABASE_RUNTIME_PASSWORD'].map(name => [name, secret()]));
generated.APP_PLATFORM_INSTANCE_ID = randomUUID();
generated.SHADOW_OWNER_ID = randomUUID();
generated.LANGFUSE_PUBLIC_KEY = `pk-lf-${secret()}`;
generated.LANGFUSE_SECRET_KEY = `sk-lf-${secret()}`;
generated.AGENT_GATEWAY_KEY = `sk-bf-${secret()}`;
let previous = '';
try { previous = await readFile('.env', 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const existing = new Set([...previous.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1]));
const values = Object.fromEntries([...previous.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map(match => [match[1], match[2]]));
generated.LANGFUSE_OTEL_BASIC_AUTH = Buffer.from(`${values.LANGFUSE_PUBLIC_KEY || generated.LANGFUSE_PUBLIC_KEY}:${values.LANGFUSE_SECRET_KEY || generated.LANGFUSE_SECRET_KEY}`).toString('base64');
const additions = Object.entries(generated).filter(([name]) => !existing.has(name)).map(([name, value]) => `${name}=${value}`).join('\n');
await writeFile('.env', `${previous}${previous && !previous.endsWith('\n') ? '\n' : ''}${additions}\n`, { mode: 0o600 });
await chmod('.env', 0o600);
console.log('LOCAL STACK CONFIGURED: generated secrets stored in ignored .env; existing values preserved');
