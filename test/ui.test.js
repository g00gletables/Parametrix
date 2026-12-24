import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import * as engine from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
register('./helpers/browser-loader.mjs', import.meta.url);

const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:3000/', pretendToBeVisual: true });
const { window } = dom;
for (const key of ['document', 'HTMLElement', 'Event', 'Node', 'Blob', 'MutationObserver']) globalThis[key] = window[key];
globalThis.window = window;
globalThis.devicePixelRatio = 1;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.alert = message => { throw new Error(`alert: ${message}`); };

const app = await import('../public/app.js');
const $ = selector => window.document.querySelector(selector);
const rowOf = name => [...window.document.querySelectorAll('#parts tr')].find(tr => tr.cells[0].textContent === name);
const hook = () => window.__parametrix;

const clickButton = selector => $(selector).dispatchEvent(new window.Event('click', { bubbles: true }));
const setParam = (name, value) => {
  const input = window.document.querySelector(`[data-param="${name}"]`);
  assert.ok(input, `нет поля ${name}`);
  input.value = String(value);
  input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  return input;
};

await test('UI-01: приложение стартует с чистой доски — без расчёта и без деталей', () => {
  assert.match($('#status').textContent, /Доска пуста/);
  assert.equal($('#status').classList.contains('error'), false, 'пустая доска — не ошибка');
  assert.equal(window.document.querySelectorAll('#parts tr').length, 0, 'спецификация пуста');
  assert.equal(hook().getProject().contour.points.length, 0, 'контур не начерчен');
  assert.equal($('#contourEditor').hidden, false, 'доска доступна сразу');
  assert.ok($('.viewer').classList.contains('plan-mode'), 'план — стартовый вид');
  assert.equal($('#summary').textContent.trim(), '', 'сводка пуста, пока не начерчено');
  // Кнопку «Угловая (контур)» сняли: изделие всегда строится на доске.
  assert.equal($('#toContour'), null, 'переключателя режимов больше нет');
  assert.equal($('[data-param="width"]'), null, 'ширина задаётся контуром, а не полем');
});

await test('UI-02: контур с доски превращается в расчёт и спецификацию', () => {
  clickButton('[data-ce-preset="lshape"]');
  assert.equal(hook().getProject().contour.points.length, 6, 'Г-образная — 6 вершин');
  assert.match($('#status').textContent, /Расчёт корректен/);
  for (const name of ['Дно', 'Столешница', 'Панель корпуса']) assert.ok(rowOf(name), `${name} в спецификации`);
  assert.match($('[data-state="size"]').textContent, /900 × 700 × 900/, 'габарит контура виден в строке размеров');
  // Сводка в левой панели заполнена фактом, «правило undefined» не просачивается.
  assert.ok($('#summary').textContent.includes('Г-образная') || $('#summary').textContent.includes('Тумбочка'));
  assert.ok(!$('#summary').textContent.includes('undefined'), 'машинные дыры не показываются');
  assert.match($('#summary').textContent, /R-001/, 'нижний зазор подписан правилом');
});

await test('UI-03: высота и толщина применяются сразу, ошибка ввода помечает спецификацию как устаревшую', () => {
  const parts = window.document.querySelectorAll('#parts tr').length;
  assert.ok(parts > 0);
  setParam('height', 640);
  assert.match($('#status').textContent, /Расчёт корректен/);
  assert.equal(window.document.querySelectorAll('#parts tr').length, parts, 'расчёт остался корректным');
  setParam('height', '');
  assert.ok($('#status').textContent.startsWith('✕'), 'пустая высота — ошибка');
  assert.equal($('#parts').classList.contains('stale'), true, 'таблица помечена как устаревшая');
  assert.ok(window.document.querySelectorAll('#parts tr').length > 0, 'последний расчёт не исчез');
  setParam('height', 640);
  assert.equal($('#parts').classList.contains('stale'), false, 'пометка снята');
});

await test('UI-04: сохранение переносит контур, загрузка воспринимает файл без пересчёта из снимка', async () => {
  let payload = null;
  globalThis.Blob = class { constructor(parts) { payload = parts[0]; } };
  globalThis.URL.createObjectURL = () => 'blob:stub';
  globalThis.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {};
  clickButton('#saveProject');
  const saved = JSON.parse(payload);
  assert.equal(saved.contour.points.length, 6, 'контур в файле');
  assert.ok(saved.snapshot.specification.length > 0, 'снимок раскроя в файле');
  assert.equal(saved.snapshot.valid, true);
  // Подделка снимка не должна подменить расчёт.
  saved.snapshot.specification = [{ id: 'fake', name: 'Подделка', quantity: 9, length: 1, width: 1, thickness: 1, material: 'x', edge: [], rules: [] }];
  const file = new window.File([JSON.stringify(saved)], 'p.json', { type: 'application/json' });
  const input = $('#fileInput');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(rowOf('Подделка'), undefined, 'спецификация пересчитана из данных');
  assert.ok(rowOf('Дно'), 'контур из файла на месте');
});

await test('UI-05: старый прямоугольный проект мигрирует в прямоугольный контур', async () => {
  const legacy = { template: 'cabinet-base', name: 'Старая тумба',
    parameters: { ...engine.DEFAULT_PROJECT.parameters, width: 600, depth: 400, height: 700 } };
  const file = new window.File([JSON.stringify(legacy)], 'old.json', { type: 'application/json' });
  const input = $('#fileInput');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  const project = hook().getProject();
  assert.equal(project.contour.points.length, 4, 'прямоугольник из W×D');
  assert.deepEqual(project.contour.points[1], { x: 600, y: 0 }, 'габариты совпали');
  assert.match($('#status').textContent, /Расчёт корректен/);
});

await test('UI-06: «Новый» возвращает чистую доску, подсказки прячутся и запоминаются', () => {
  clickButton('#newProject');
  assert.equal(hook().getProject().contour.points.length, 0, 'поле чистое');
  assert.match($('#status').textContent, /Доска пуста/);
  const box = $('#hideHints');
  box.checked = true;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.body.classList.contains('hide-hints'), true);
  assert.equal(window.localStorage.getItem('parametrix:hideHints'), '1');
  box.checked = false;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.body.classList.contains('hide-hints'), false);
});

await test('UI-07: в отчёте русские подписи правил и ни одного машинного ключа', () => {
  clickButton('[data-ce-preset="rectangle"]');
  const text = $('#trace').textContent;
  assert.match(text, /Контур изделия|Столешница/);
  assert.match(text, /RC-001/, 'номера правил остаются для сверки');
  assert.doesNotMatch(text, /innerWidth|floorGap\b|cutSize|edgeRules/, 'машинные ключи не показываются');
});

await test('UI-08: отчёт о расчёте открывается кнопкой и закрывается', () => {
  clickButton('#reportOpen');
  assert.equal($('#reportModal').hidden, false, 'модалка показана');
  assert.ok($('#reportSummary').textContent.includes('×'), 'в отчёте есть сводка');
  assert.ok($('#warnings').textContent.length > 0, 'предупреждения на месте');
  assert.ok($('#trace').textContent.includes('RC-001'), 'правила на месте');
  clickButton('[data-report-close]');
  assert.equal($('#reportModal').hidden, true, 'модалка закрыта');
});

await test('UI-09: «Экспорт спецификации» отдаёт CSV с приложением контуров', () => {
  assert.equal($('#exportCsv').textContent, 'Экспорт спецификации', 'кнопка переименована');
  let payload = null;
  globalThis.Blob = class { constructor(parts) { payload = parts[0]; } };
  clickButton('#exportCsv');
  const csv = payload;
  assert.match(csv, /"ID детали";"Название"/, 'таблица спецификации');
  assert.match(csv, /— заготовка \d+ × \d+ мм/, 'контуры заготовок полигональных деталей в приложении');
});

await test('UI-10: кнопка 3D/2D меняет название и показывает объёмную модель', async () => {
  const toggle = $('#viewToggle');
  assert.equal(toggle.textContent, '3D');
  clickButton('#viewToggle');
  assert.equal(toggle.textContent, '2D', 'в 3D кнопка возвращает на доску');
  assert.equal($('#contourEditor').hidden, true, 'доска скрыта в 3D');
  assert.equal($('.viewer').classList.contains('plan-mode'), false, 'холст показан');
  clickButton('#viewToggle');
  assert.equal(toggle.textContent, '3D', 'вернулись на план');
  assert.equal($('#contourEditor').hidden, false);
});

await test('UI-11: фасады с доски попадают в ведомость фурнитуры', () => {
  // Прямоугольник 800×450 из пресета; ребро 0 — нижняя сторона y=0.
  const editor = hook().editor();
  editor.setTool('doors');
  const svg = $('[data-ce-svg]');
  const client = editor.worldToClient({ x: 400, y: 0 });
  svg.dispatchEvent(new window.MouseEvent('pointerdown', { clientX: client.x, clientY: client.y, bubbles: true }));
  svg.dispatchEvent(new window.MouseEvent('pointerup', { clientX: client.x, clientY: client.y, bubbles: true }));
  assert.equal(hook().getProject().contour.doors.length, 1, 'дверь размечена');
  assert.equal($('#hardwareSection').hidden, false, 'ведомость показана');
  assert.match($('#hardware').textContent, /Петля/);
  assert.match($('#hardware').textContent, /2 шт/);
});

await test('UI-12: кромка в панели правил — толщина из шаблона, стороны по сопряжению', () => {
  assert.equal($('[data-param="edgeThickness"]').value, '2', 'edgeThickness из правила шаблона');
  const bottom = rowOf('Дно');
  assert.ok(bottom, 'дно в спецификации');
  const boxes = bottom.querySelectorAll('input[data-edge-side]');
  assert.ok(boxes.length > 0, 'стороны кромки размечены чекбоксами');
});
