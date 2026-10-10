// QA-скрипт: обходит граф ES-модулей приложения по HTTP и проверяет, что браузер
// действительно сможет его загрузить. Запуск: npm start в другом терминале, затем
// node scripts/check-runtime.mjs [http://localhost:3000]
const BASE = process.argv[2] || 'http://localhost:3000';

const seen = new Set();
const problems = [];

function moduleImports(source) {
  const found = [];
  const patterns = [
    /import\s+[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /import\s*['"]([^'"]+)['"]/g,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
    /export\s+[^'"]*?from\s*['"]([^'"]+)['"]/g
  ];
  for (const re of patterns) for (const m of source.matchAll(re)) found.push(m[1]);
  return found;
}

async function walk(url, depth = 0) {
  if (seen.has(url) || depth > 12) return;
  seen.add(url);
  const res = await fetch(url);
  if (!res.ok) { problems.push(`${res.status} ${url}`); return; }
  const body = await res.text();
  if (!/javascript/.test(res.headers.get('content-type') || '')) return;
  for (const spec of moduleImports(body)) {
    if (/^(https?:)?\/\//.test(spec) || spec.startsWith('data:')) continue;
    await walk(new URL(spec, url).href, depth + 1);
  }
}

await walk(new URL('/app.js', BASE).href);

const routes = ['/', '/styles.css', '/app.js', '/src/engine.js', '/src/license.js', '/src/rules.generated.js', '/src/rules/cabinet-base.json', '/vendor/three.module.js', '/vendor/three.core.js'];
for (const route of routes) {
  const res = await fetch(new URL(route, BASE));
  if (!res.ok) problems.push(`${res.status} ${route}`);
  await res.arrayBuffer();
}

// Модуль three должен раскрывать нужные экспорты.
const three = await (await fetch(new URL('/vendor/three.module.js', BASE))).text();
for (const name of ['WebGLRenderer', 'BoxGeometry', 'EdgesGeometry', 'PerspectiveCamera', 'Group', 'MeshStandardMaterial']) {
  if (!new RegExp(`\\b${name}\\b`).test(three)) problems.push(`в three.module.js нет ${name}`);
}

// Содержимое, а не только код ответа: пустой index.html отдаётся с 200.
const page = await (await fetch(new URL('/', BASE))).text();
for (const needle of [
  'data-param="template"', 'data-param="width"', 'data-param="height"', 'data-param="depth"',
  'data-param="thickness"', 'data-param="doors"', 'data-param="shelfCount"', 'data-param="shelfRemovable"', 'data-param="backPanel"',
  'data-param="edgeThickness"', 'data-param="backPanelMount"', 'data-param="topOverhangSide"',
  'data-param="topOverhangFront"', 'data-param="doorMount"', 'data-param="shelfDepthMode"', 'data-param="shelfDepth"',
  'id="parts"', 'id="showEdge"', 'id="status"', 'id="trace"',
  'id="shelfHeights"', 'id="shelfDepthRow"', 'id="doorMountRow"', 'id="backMountRow"', 'id="hideHints"',
  'data-view="iso"', 'data-view="front"', 'data-view="side"', 'data-view="top"',
  'src="/app.js"', '/vendor/three.module.js'
]) {
  if (!page.includes(needle)) problems.push(`в index.html нет ${needle}`);
}
const columns = (page.match(/<th>/g) || []).length;
if (columns !== 7) problems.push(`в спецификации ${columns} колонок, ожидалось 7`);

const appSource = await (await fetch(new URL('/app.js', BASE))).text();
for (const needle of ["from '/src/engine.js'", "from '/src/license.js'", "from '/src/viewer.js'", 'data-edge-side', 'shelfDepthMode']) {
  if (!appSource.includes(needle)) problems.push(`в app.js нет ${needle}`);
}

const traversal = ['/%2e%2e/index.js', '/src/%2e%2e/index.js', '/vendor/%2e%2e/%2e%2e/package.json'];
for (const route of traversal) {
  const res = await fetch(new URL(route, BASE));
  if (res.ok) problems.push(`обход каталога не заблокирован: ${route}`);
}

console.log(`Модулей в графе: ${seen.size}`);
for (const url of [...seen].sort()) console.log('  ', url.replace(BASE, ''));
if (problems.length) {
  console.error('\nПроблемы:');
  for (const p of problems) console.error('  ', p);
  process.exit(1);
}
console.log('\nВсе маршруты и модули отдаются, обход каталога заблокирован.');
