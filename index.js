import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const NODE_MODULES = path.join(ROOT, 'node_modules');
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function safePath(base, requestPath) {
  const resolved = path.resolve(base, '.' + requestPath);
  return resolved.startsWith(path.resolve(base) + path.sep) ? resolved : null;
}

async function serveFile(res, file) {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(await fs.readFile(file));
    return true;
  } catch { return false; }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let file;
    if (url.pathname.startsWith('/vendor/')) {
      // three.module.js импортирует ./three.core.js, поэтому отдаём всю папку сборки.
      file = safePath(path.join(NODE_MODULES, 'three', 'build'), url.pathname.slice('/vendor'.length));
    } else if (url.pathname.startsWith('/src/')) {
      file = safePath(path.join(ROOT, 'src'), url.pathname.slice('/src'.length));
    } else if (url.pathname.startsWith('/node_modules/')) {
      file = safePath(NODE_MODULES, url.pathname.slice('/node_modules'.length));
    } else {
      const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
      file = safePath(PUBLIC, pathname);
    }
    if (file && await serveFile(res, file)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(error.message);
  }
});

server.listen(PORT, () => {
  console.log(`Parametrix MVP: http://localhost:${PORT}`);
});
