import { readFile } from 'node:fs/promises';

const root = new URL('../web/dist/', import.meta.url);
const views = new Set(['/','/index.html','/traces','/datasets','/experiments','/review','/rollout','/sandbox']);
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export async function serveConsole(req,res,url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const { pathname } = url;
  // The trace JSON route shares a name with the History API route.
  if (pathname === '/traces' && !req.headers.accept?.includes('text/html')) return false;
  const shell=views.has(pathname);
  if (!shell && !/^\/assets\/[a-zA-Z0-9._-]+\.(?:js|css)$/.test(pathname) && pathname!=='/mark.svg') return false;
  const file=shell?'index.html':pathname.slice(1);
  try {
    const bytes=await readFile(new URL(file,root));
    const type=shell?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.svg')?'image/svg+xml':'text/css';
    res.writeHead(200,{
      'content-security-policy':policy,
      'content-type':type+'; charset=utf-8',
      'content-length':bytes.length,
      'cache-control':file.startsWith('assets/')?'public, max-age=31536000, immutable':'no-store',
    });
    res.end(req.method==='HEAD'?undefined:bytes);
  } catch(error) {
    if (error.code!=='ENOENT') throw error;
    res.writeHead(404,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','content-security-policy':policy});
    res.end(shell?'Run npm run build:web to build the console.':'Asset not found');
  }
  return true;
}
