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
for (const key of ['document', 'HTMLElement', 'Event', 'Node', 'Blob']) globalThis[key] = window[key];
globalThis.window = window;
globalThis.devicePixelRatio = 1;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.alert = message => { throw new Error(`alert: ${message}`); };

const app = await import('../public/app.js');
const $ = selector => window.document.querySelector(selector);
const rowOf = name => [...window.document.querySelectorAll('#parts tr')].find(tr => tr.cells[0].textContent === name);
const boxOf = (name, side) => rowOf(name).querySelector(`input[data-edge-side="${side}"]`);
const sizeOf = name => rowOf(name).cells[2].textContent.trim();
const toggle = (name, side, value) => {
  const input = boxOf(name, side);
  assert.ok(input, `нет чекбокса ${name}/${side}`);
  input.checked = value;
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
};

// Загрузка Three.js асинхронна: ждём, пока отработает запасной путь.
async function waitFor(predicate, limit = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > limit) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return true;
}

await test('UI-01: приложение поднимается и рисует спецификацию с чекбоксами по сторонам', async () => {
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  assert.equal(window.document.querySelectorAll('#parts tr').length, 4);
  for (const name of ['Боковина левая', 'Боковина правая', 'Верх', 'Дно']) {
    assert.equal(rowOf(name).querySelectorAll('input[data-edge-side]').length, 4, name);
  }
  for (const side of ['top', 'bottom', 'front', 'back']) assert.equal(boxOf('Боковина левая', side).checked, true, side);
  for (const side of ['left', 'right']) assert.equal(boxOf('Верх', side).checked, false, side);
  assert.equal(sizeOf('Боковина левая'), '680 × 446');
  assert.ok(await waitFor(() => /3D недоступна/.test($('#modelStatus').textContent)),
    'без WebGL включается запасной путь, а не падение');
});

await test('UI-02: снятие чекбокса пересчитывает всё сразу, без кнопки «Пересчитать»', () => {
  toggle('Боковина левая', 'bottom', false);
  assert.equal(sizeOf('Боковина левая'), '682 × 446', 'размер вырос на толщину снятой кромки');
  assert.equal(rowOf('Боковина левая').className, 'has-override');
  assert.equal(rowOf('Боковина левая').querySelector('[data-edge-reset]') !== null, true, 'появился сброс');
  assert.equal(sizeOf('Боковина правая'), '680 × 446', 'соседняя деталь не задета');
  assert.match($('#trace').textContent, /R-011|вручную|Вручную/i);
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  assert.match($('#modelStatus').textContent, /3D недоступна/, 'предупреждение о 3D переживает пересчёт');
});

await test('UI-03: добавление чекбокса на закрытый торец уменьшает деталь', () => {
  assert.equal(sizeOf('Верх'), '768 × 446');
  toggle('Верх', 'left', true);
  toggle('Верх', 'right', true);
  assert.equal(sizeOf('Верх'), '764 × 446');
  assert.equal(boxOf('Верх', 'left').checked, true, 'состояние после перерисовки берётся из модели');
});

await test('UI-04: ручная правка переживает пересчёт по другим параметрам', () => {
  const width = window.document.querySelector('[data-param="width"]');
  width.value = '900';
  width.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(sizeOf('Верх'), '864 × 446', '900 − 2·16 − 2·2 мм кромки');
  assert.equal(boxOf('Верх', 'left').checked, true, 'выбор оператора не стёрт');
  assert.equal(boxOf('Боковина левая', 'bottom').checked, false, 'снятая кромка осталась снятой');
});

await test('UI-05: сброс возвращает значения, рассчитанные по правилу', () => {
  rowOf('Верх').querySelector('[data-edge-reset]').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(sizeOf('Верх'), '868 × 446');
  assert.equal(boxOf('Верх', 'left').checked, false);
  assert.equal(rowOf('Верх').className, '', 'подсветка правок снята');
  assert.equal(boxOf('Боковина левая', 'bottom').checked, false, 'сброс одной детали не трогает другую');
});

await test('UI-06: переключатель «Кромка в 3D» не меняет расчёт', () => {
  const before = $('#parts').innerHTML;
  const toggle3d = $('#showEdge');
  toggle3d.checked = false;
  toggle3d.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('#parts').innerHTML, before, 'спецификация не должна меняться от видимости в 3D');
  assert.equal(sizeOf('Боковина левая'), '682 × 446');
});

await test('UI-07: спецификация и CSV отражают ручные правки', () => {
  const project = { ...engine.DEFAULT_PROJECT, edgeOverrides: { 'side-left': { bottom: false } } };
  const row = engine.exportCsv(engine.calculate(project)).split('\r\n')[1];
  assert.match(row, /"682";"446";"16";"ЛДСП";"top, front, back"/);
});

await test('UI-08: количество полок применяется сразу', () => {
  assert.equal(rowOf('Полка'), undefined, 'по умолчанию полок нет');
  const select = window.document.querySelector('[data-param="shelfCount"]');
  select.value = '3';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(rowOf('Полка').cells[1].textContent, '3');
  assert.equal(sizeOf('Полка'), '868 × 446', 'ширина в этом сценарии уже 900 мм');
});

await test('UI-09: задняя стенка появляется в спецификации и снимает кромку с задних торцов', () => {
  const select = window.document.querySelector('[data-param="backPanel"]');
  select.value = 'hardboard';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(rowOf('Задняя стенка (оргалит)').cells[4].textContent, 'Оргалит');
  assert.equal(sizeOf('Задняя стенка (оргалит)'), '896 × 680');
  const backBox = boxOf('Боковина левая', 'back');
  assert.equal(backBox.checked, false, 'задний торец закрыт стенкой — кромка снята автоматически');
  assert.equal(backBox.disabled, false, 'оператор по-прежнему может вернуть её вручную');
  assert.equal(sizeOf('Верх'), '868 × 443');
});

await test('UI-10: строковые значения select не превращаются в NaN', async () => {
  const save = window.document.querySelector('#saveProject');
  let payload = null;
  globalThis.Blob = class { constructor(parts) { payload = parts[0]; } };
  globalThis.URL.createObjectURL = () => 'blob:stub';
  globalThis.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {};
  save.dispatchEvent(new window.Event('click', { bubbles: true }));
  const saved = JSON.parse(payload);
  assert.equal(saved.parameters.backPanel, 'hardboard');
  assert.equal(saved.parameters.shelfCount, 3);
  assert.equal(saved.parameters.width, 900);
  assert.deepEqual(saved.edgeOverrides, { 'side-left': { bottom: false } });
});

assert.equal(typeof app, 'object');
