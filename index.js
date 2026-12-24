import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRulesModule, loadRuleFiles, RULES_DIR } from './scripts/generate-rules.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const NODE_MODULES = path.join(ROOT, 'node_modules');
const PUBLIC_VENDOR = path.join(PUBLIC, 'vendor');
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
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(await fs.readFile(file));
    return true;
  } catch { return false; }
}

// Правила шаблонов живут в src/rules/*.json. Модуль src/rules.generated.js
// собирается из них на лету, чтобы правка JSON была видна сразу, без отдельной сборки.
async function serveRulesModule(res) {
  try {
    const source = renderRulesModule(await loadRuleFiles(RULES_DIR));
    res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
    res.end(source);
    return true;
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Не удалось собрать правила: ${error.message}`);
    return true;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let file;
    if (url.pathname === '/src/rules.generated.js') {
      if (await serveRulesModule(res)) return;
    } else if (url.pathname.startsWith('/vendor/')) {
      // three.module.js импортирует ./three.core.js, поэтому отдаём всю папку сборки.
      // Сначала копия из public/vendor (едет в архиве и работает без npm install),
      // затем — установленный пакет three (после npm install версию обновляет npm).
      const rel = url.pathname.slice('/vendor'.length);
      const shipped = safePath(PUBLIC_VENDOR, rel);
      if (shipped && await serveFile(res, shipped)) return;
      file = safePath(path.join(NODE_MODULES, 'three', 'build'), rel);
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
