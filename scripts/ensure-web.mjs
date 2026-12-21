import { existsSync, globSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const html='app/web/dist/index.html';
const builtAt=existsSync(html)?statSync(html).mtimeMs:0;
const stale=existsSync('web/src') && ['package-lock.json', ...globSync('web/**/*')].some(path=>statSync(path).mtimeMs>builtAt);
if (!builtAt||stale) {
  const built=spawnSync(process.execPath,[process.env.npm_execpath,'run','build:web'],{stdio:'inherit'});
  if (built.status!==0) process.exitCode=1;
}
