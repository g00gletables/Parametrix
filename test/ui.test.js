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
  assert.equal(window.document.querySelectorAll('#parts tr').length, 5);
  for (const name of ['Боковина левая', 'Боковина правая', 'Столешница', 'Дно', 'Цоколь']) {
    assert.equal(rowOf(name).querySelectorAll('input[data-edge-side]').length, 4, name);
  }
  // Столешница лежит поверх всего изделия, её толщина по высоте — значит торцы это
  // left/right/front/back, и все они видны.
  for (const side of ['left', 'right', 'front', 'back']) assert.equal(boxOf('Столешница', side).checked, true, side);
  // У боковины верх закрыт столешницей, поэтому галочки там нет.
  assert.equal(boxOf('Боковина левая', 'top').checked, false, 'top');
  for (const side of ['bottom', 'front', 'back']) assert.equal(boxOf('Боковина левая', side).checked, true, side);
  for (const side of ['left', 'right']) assert.equal(boxOf('Дно', side).checked, false, side);
  assert.equal(sizeOf('Боковина левая'), '666 × 446');
  assert.equal(sizeOf('Цоколь'), '696 × 346', 'цоколь утоплен на 50 мм с каждой стороны');
  assert.ok(await waitFor(() => /3D недоступна/.test($('#modelStatus').textContent)),
    'без WebGL включается запасной путь, а не падение');
});

await test('UI-02: снятие чекбокса пересчитывает всё сразу, без кнопки «Пересчитать»', () => {
  toggle('Боковина левая', 'bottom', false);
  assert.equal(sizeOf('Боковина левая'), '668 × 446', 'размер вырос на толщину снятой кромки');
  assert.equal(rowOf('Боковина левая').className, 'has-override');
  assert.equal(rowOf('Боковина левая').querySelector('[data-edge-reset]') !== null, true, 'появился сброс');
  assert.equal(sizeOf('Боковина правая'), '666 × 446', 'соседняя деталь не задета');
  assert.match($('#trace').textContent, /R-011|вручную|Вручную/i);
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  assert.match($('#modelStatus').textContent, /3D недоступна/, 'предупреждение о 3D переживает пересчёт');
});

await test('UI-03: добавление чекбокса на закрытый торец уменьшает деталь', () => {
  assert.equal(sizeOf('Дно'), '768 × 446');
  toggle('Дно', 'left', true);
  toggle('Дно', 'right', true);
  assert.equal(sizeOf('Дно'), '764 × 446');
  assert.equal(boxOf('Дно', 'left').checked, true, 'состояние после перерисовки берётся из модели');
});

await test('UI-04: ручная правка переживает пересчёт по другим параметрам', () => {
  const width = window.document.querySelector('[data-param="width"]');
  width.value = '900';
  width.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(sizeOf('Дно'), '864 × 446', '900 − 2·16 − 2·2 мм кромки');
  assert.equal(sizeOf('Столешница'), '896 × 446', 'столешница идёт по наружному габариту');
  assert.equal(boxOf('Дно', 'left').checked, true, 'выбор оператора не стёрт');
  assert.equal(boxOf('Боковина левая', 'bottom').checked, false, 'снятая кромка осталась снятой');
});

await test('UI-05: сброс возвращает значения, рассчитанные по правилу', () => {
  rowOf('Дно').querySelector('[data-edge-reset]').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(sizeOf('Дно'), '868 × 446');
  assert.equal(boxOf('Дно', 'left').checked, false);
  assert.equal(rowOf('Дно').className, '', 'подсветка правок снята');
  assert.equal(boxOf('Боковина левая', 'bottom').checked, false, 'сброс одной детали не трогает другую');
});

await test('UI-06: переключатель «Кромка в 3D» не меняет расчёт', () => {
  const before = $('#parts').innerHTML;
  const toggle3d = $('#showEdge');
  toggle3d.checked = false;
  toggle3d.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('#parts').innerHTML, before, 'спецификация не должна меняться от видимости в 3D');
  assert.equal(sizeOf('Боковина левая'), '668 × 446');
});

await test('UI-07: спецификация и CSV отражают ручные правки', () => {
  const project = { ...engine.DEFAULT_PROJECT, edgeOverrides: { 'side-left': { bottom: false } } };
  const row = engine.exportCsv(engine.calculate(project)).split('\r\n')[2];
  assert.match(row, /"668";"446";"16";"ЛДСП";"front, back"/);
});

await test('UI-08: количество полок применяется сразу', () => {
  assert.equal(rowOf('Полка'), undefined, 'по умолчанию полок нет');
  const select = window.document.querySelector('[data-param="shelfCount"]');
  select.value = '3';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(rowOf('Полка').cells[1].textContent, '3');
  assert.equal(sizeOf('Полка'), '868 × 446', 'ширина в этом сценарии уже 900 мм');
  assert.equal(window.document.querySelectorAll('#shelfHeights [data-shelf-index]').length, 3,
    'на каждую полку появилось своё поле высоты');
});

await test('UI-09: задняя стенка появляется в спецификации и снимает кромку с задних торцов', () => {
  const select = window.document.querySelector('[data-param="backPanel"]');
  select.value = 'hardboard';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(rowOf('Задняя стенка (оргалит)').cells[4].textContent, 'Оргалит');
  // Оргалит не кромится вообще: в раскрой идёт полный размер, без вычета кромки.
  assert.equal(sizeOf('Задняя стенка (оргалит)'), '900 × 668');
  const backBox = boxOf('Боковина левая', 'back');
  assert.equal(backBox.checked, false, 'задний торец закрыт стенкой — кромка снята автоматически');
  assert.equal(backBox.disabled, false, 'оператор по-прежнему может вернуть её вручную');
  assert.equal(sizeOf('Столешница'), '896 × 446', 'столешница перекрывает весь габарит по глубине');
  assert.equal(sizeOf('Полка'), '868 × 443', 'полка упирается в стенку: 450 − 5 − 2 мм кромки спереди');
  // У оргалита чекбоксы кромки недоступны: материал её не держит.
  assert.equal(boxOf('Задняя стенка (оргалит)', 'left').disabled, true);
  assert.equal(boxOf('Задняя стенка (оргалит)', 'left').checked, false);
  assert.equal($('#backMountRow').hidden, true, 'оргалит ставят только в нахлёст — выбора установки нет');
});

await test('UI-11: высота каждой полки задаётся отдельно и применяется сразу', () => {
  const first = window.document.querySelector('#shelfHeights [data-shelf-index="0"]');
  const before = first.value;
  first.value = '200';
  first.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.notEqual(before, '200', 'исходное значение было другим');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  const shelf = window.document.querySelector('[data-shelf-index="0"]');
  assert.equal(shelf.value, '200', 'значение осталось в поле после перерисовки');
  assert.equal(shelf.classList.contains('auto'), false, 'поле больше не помечено как автоматическое');
});

await test('UI-12: высота полки вне зоны отклоняется правилом, а не молча правится', () => {
  const first = window.document.querySelector('#shelfHeights [data-shelf-index="0"]');
  first.value = '40';
  first.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok($('#status').textContent.startsWith('✕'), 'расчёт помечен как ошибочный');
  const bad = engine.calculate({ ...engine.DEFAULT_PROJECT, parameters: { ...engine.DEFAULT_PROJECT.parameters, width: 900, shelfCount: 3, shelfHeights: [40] } });
  assert.equal(bad.valid, false);
  assert.ok(bad.warnings.some(w => w.code === 'SHELF_TOO_LOW'), bad.warnings.map(w => w.code).join(','));
  first.value = '200';
  first.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

await test('UI-13: свесы столешницы задаются отдельно по бокам и спереди', () => {
  const side = window.document.querySelector('[data-param="topOverhangSide"]');
  const front = window.document.querySelector('[data-param="topOverhangFront"]');
  side.value = '20';
  side.dispatchEvent(new window.Event('input', { bubbles: true }));
  front.value = '30';
  front.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(sizeOf('Столешница'), '936 × 476', '900 + 2·20 и 450 + 30, минус 2·2 мм кромки');
});

await test('UI-14: установка стенки внутрь корпуса укорачивает полку', () => {
  // Внутрь ставят ЛДСП: оргалит такого варианта не допускает.
  setParam('backPanel', 'body');
  assert.equal($('#backMountRow').hidden, false, 'для ЛДСП способ установки выбирают');
  const mount = window.document.querySelector('[data-param="backPanelMount"]');
  mount.value = 'inset';
  mount.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(sizeOf('Полка'), '868 × 432', 'полка упирается в стенку: 450 − 16 − 2 мм кромки спереди');
  assert.equal(sizeOf('Столешница'), '936 × 476', 'свесы от способа установки стенки не зависят');
  assert.equal(boxOf('Боковина левая', 'back').checked, true, 'задний торец боковины снова открыт');
  // Для оргалита строку установки скрываем, а недоступный вариант приводим к нахлёсту.
  setParam('backPanel', 'hardboard');
  assert.equal($('#backMountRow').hidden, true, 'оргалит — только в нахлёст');
  assert.equal(mount.value, 'overlay', 'недоступный варианта приводится к единственно возможному');
});

let lastPayload = null;

await test('UI-10: строковые значения select не превращаются в NaN, а файл хранит весь раскрой', async () => {
  // Фасады включаем здесь же, чтобы проверить, что они попадают в файл.
  const doors = window.document.querySelector('[data-param="doors"]');
  doors.value = '2';
  doors.dispatchEvent(new window.Event('change', { bubbles: true }));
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
  assert.equal(saved.parameters.doors, 2);

  // Файл изделия содержит не только параметры, но и готовый раскрой.
  const spec = saved.snapshot.specification;
  assert.equal(spec.length, window.document.querySelectorAll('#parts tr').length,
    'в файле столько же позиций, сколько в спецификации');
  for (const row of spec) {
    assert.ok(Number.isFinite(row.length) && Number.isFinite(row.width) && Number.isFinite(row.thickness),
      `${row.id}: размеры на месте`);
    assert.ok(Array.isArray(row.edge), `${row.id}: кромка на месте`);
  }
  assert.ok(spec.some(r => r.name === 'Дверь'), 'фасады видны в файле');
  assert.ok(spec.some(r => r.name === 'Полка'), 'полки видны в файле');
  assert.equal(saved.snapshot.valid, true);
  assert.ok(saved.snapshot.overall.width >= 900, 'общий габарит сохранён');
  lastPayload = payload;
});

await test('UI-15: снимок раскроя в файле не подменяет расчёт при загрузке', async () => {
  const doctored = JSON.parse(lastPayload);
  doctored.snapshot = {
    generatedAt: 'x', rulesVersion: '0', valid: true, overall: { width: 1, height: 1, depth: 1 },
    specification: [{ id: 'top', name: 'Подделка', quantity: 9, length: 1, width: 1, thickness: 1, material: 'x', edge: [], rules: [] }]
  };
  const file = new window.File([JSON.stringify(doctored)], 'p.json', { type: 'application/json' });
  const input = window.document.querySelector('#fileInput');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(rowOf('Подделка'), undefined, 'спецификация пересчитана, а не взята из файла');
  assert.ok(rowOf('Столешница'), 'столешница на месте');
  assert.ok(rowOf('Дверь'), 'фасады из параметров восстановлены');
});

await test('UI-16: чекбокс «Скрыть подсказки» прячет пояснения и запоминает выбор', () => {
  const box = window.document.querySelector('#hideHints');
  assert.ok(box, 'чекбокс есть');
  assert.ok(window.document.querySelectorAll('.left-panel .hint').length > 0, 'подсказки есть');
  box.checked = true;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.body.classList.contains('hide-hints'), true, 'класс для CSS выставлен');
  assert.equal(window.localStorage.getItem('parametrix:hideHints'), '1', 'выбор запомнен');
  box.checked = false;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.body.classList.contains('hide-hints'), false);
  assert.equal(window.localStorage.getItem('parametrix:hideHints'), '0');
});

await test('UI-18: при ошибке ввода спецификация не исчезает, а помечается как устаревшая', () => {
  const count = window.document.querySelector('[data-param="shelfCount"]');
  count.value = '1';
  count.dispatchEvent(new window.Event('change', { bubbles: true }));
  const before = window.document.querySelectorAll('#parts tr').length;
  assert.ok(before > 0);
  const height = window.document.querySelector('#shelfHeights [data-shelf-index="0"]');
  height.value = '30';
  height.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok($('#status').textContent.startsWith('✕'), 'расчёт помечен как ошибочный');
  assert.equal(window.document.querySelectorAll('#parts tr').length, before, 'таблица не опустела');
  assert.equal(window.document.querySelector('#parts').classList.contains('stale'), true, 'помечена как устаревшая');
  assert.match($('#warnings').textContent, /последний корректный расчёт/);
  height.value = '300';
  height.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.querySelector('#parts').classList.contains('stale'), false, 'пометка снята');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

await test('UI-17: в расчёте русские подписи, а не машинные ключи', () => {
  const text = window.document.querySelector('#trace').textContent;
  assert.match(text, /Высота корпуса/);
  assert.match(text, /Внутренняя ширина/);
  assert.match(text, /Столешница/);
  assert.match(text, /Нижний зазор/);
  assert.doesNotMatch(text, /bodyHeight|innerWidth|floorGap|cutSize|edgeRules/, 'машинные ключи не показываются');
  assert.match(text, /R-002/, 'номер правила остался для сверки со спецификацией');
});


// Общий помощник: выставить параметр так же, как это делает оператор в интерфейсе.
function setParam(name, value) {
  const input = window.document.querySelector(`[data-param="${name}"]`);
  assert.ok(input, `нет поля ${name}`);
  input.value = String(value);
  input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  return input;
}
const sizeOfPair = name => sizeOf(name).split('×').map(part => Number(part.trim()));
// Второй размер полки — её глубина в раскрой.
const depthOf = () => sizeOfPair('Полка')[1];

await test('UI-19: установка фасада появляется вместе с дверями и меняет их размер', () => {
  setParam('backPanel', 'none');
  setParam('shelfCount', 1);
  setParam('doors', 0);
  assert.equal($('#doorMountRow').hidden, true, 'без дверей выбор установки не нужен');
  setParam('doors', 1);
  assert.equal($('#doorMountRow').hidden, false, 'с дверьми выбор установки появился');
  const overlay = sizeOfPair('Дверь');
  setParam('doorMount', 'inset');
  const inset = sizeOfPair('Дверь');
  assert.equal($('[data-param="doorMount"]').value, 'inset');
  assert.match($('#trace').textContent, /Установка фасада/);
  // Вкладная дверь считается от проёма: уже на две толщины боковин и ниже на толщину дна.
  assert.equal(overlay[0] - inset[0], 2 * 16, 'ширина: наружный габарит против проёма');
  assert.equal(overlay[1] - inset[1], 16, 'высота: проём между дном и столешницей');
  // Полка пересчитывается под фасад: до задней плоскости двери остаётся 2 мм.
  assert.equal(sizeOfPair('Полка')[1], 428, 'вкладная дверь: 450 − 16 − 2 − 2 мм кромки');
  setParam('doorMount', 'overlay');
  assert.equal(sizeOfPair('Полка')[1], 428, 'накладная дверь стоит с отступом — тот же отступ');
  setParam('doors', 0);
  assert.equal(sizeOfPair('Полка')[1], 446, 'без дверей полка идёт на всю глубину');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

await test('UI-20: глубина полки задаётся долей или своим значением', () => {
  setParam('doors', 0);
  setParam('shelfCount', 1);
  assert.equal($('#shelfDepthRow').hidden, false, 'пока полка есть, глубину можно задать');
  setParam('shelfDepthMode', 'full');
  const full = depthOf();
  setParam('shelfDepthMode', 'half');
  const half = depthOf();
  setParam('shelfDepthMode', 'third');
  const third = depthOf();
  assert.ok(full > half && half > third, `${full} > ${half} > ${third}`);
  assert.equal(full, 446, '450 − 2·2 мм кромки');
  assert.equal(half, 221, '225 − 2·2 мм кромки');
  assert.equal(third, 146, '150 − 2·2 мм кромки');
  // Поле показывает рассчитанное значение, а ручной ввод переводит режим в «своя».
  const field = window.document.querySelector('[data-param="shelfDepth"]');
  assert.equal(Number(field.value), 150, 'в поле видно фактическую глубину');
  field.value = '300';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('[data-param="shelfDepthMode"]').value, 'custom', 'ручной ввод переключает режим');
  assert.equal(depthOf(), 296, '300 − 2·2 мм кромки');
  assert.match($('#trace').textContent, /Глубина полки/);
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  setParam('shelfCount', 0);
  assert.equal($('#shelfDepthRow').hidden, true, 'без полок глубину задавать нечего');
});

await test('UI-21: глубина полки больше доступной не проходит молча', () => {
  setParam('shelfCount', 1);
  const field = window.document.querySelector('[data-param="shelfDepth"]');
  field.value = '900';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok($('#status').textContent.startsWith('✕'), 'расчёт помечен как ошибочный');
  assert.match($('#warnings').textContent, /Глубина полки/);
  field.value = '200';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  // Очищенное поле — это «значение не задано», а не ошибка: берётся полная глубина.
  field.value = '';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  assert.equal(depthOf(), 446, 'без своего значения полка снова на всю глубину');
});

await test('UI-22: глубина задаётся для каждой полки отдельно', () => {
  setParam('backPanel', 'none');
  setParam('doors', 0);
  setParam('shelfCount', 2);
  const index = $('#shelfDepthIndex');
  assert.equal(index.children.length, 2, 'у каждой полки свой номер');
  assert.match($('.shelf-no').textContent, /^\s*№/, 'перед полем глубины стоит подпись №');
  // Полка 1 — половина глубины, полка 2 — своё значение 300 мм.
  index.value = '0';
  index.dispatchEvent(new window.Event('change', { bubbles: true }));
  setParam('shelfDepthMode', 'half');
  index.value = '1';
  index.dispatchEvent(new window.Event('change', { bubbles: true }));
  setParam('shelfDepthMode', 'custom');
  assert.equal($('#shelfDepthValueRow').hidden, false, 'своё значение вводится в своём поле');
  const field = window.document.querySelector('[data-param="shelfDepth"]');
  field.value = '300';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  const rows = [...window.document.querySelectorAll('#parts tr')].filter(tr => tr.cells[0].textContent === 'Полка');
  assert.equal(rows.length, 2, 'разная глубина — две позиции в спецификации');
  const depths = rows.map(tr => Number(tr.cells[2].textContent.split('×')[1].trim())).sort((a, b) => b - a);
  assert.deepEqual(depths, [296, 221], '300 − 4 и 225 − 4 мм кромки');
  // Переключение номера показывает настройки выбранной полки, а не соседней.
  index.value = '0';
  index.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('[data-param="shelfDepthMode"]').value, 'half', 'у полки 1 свой режим');
  assert.equal($('#shelfDepthValueRow').hidden, true, 'своё значение полки 2 к полке 1 не относится');
  assert.equal(Number(field.value), 225, 'в поле видна глубина полки 1');
  setParam('shelfCount', 0);
  assert.equal($('#shelfDepthRow').hidden, true, 'без полок глубину задавать нечего');
});

await test('UI-23: служебный элемент nl-badge-frame удаляется при появлении', async () => {
  assert.equal(window.document.getElementById('nl-badge-frame'), null);
  const badge = window.document.createElement('div');
  badge.id = 'nl-badge-frame';
  badge.textContent = 'hosting badge';
  window.document.body.appendChild(badge);
  assert.ok(await waitFor(() => window.document.getElementById('nl-badge-frame') === null),
    'элемент убирается наблюдателем, как только появляется');
  // Сторонняя разметка приложения при этом не трогается.
  assert.equal($('#parts').textContent.length > 0, true);
});

await test('UI-24: боковые панели по высоте блока визуализации', () => {
  const slots = [...window.document.querySelectorAll('.workspace > .panel-slot')];
  assert.equal(slots.length, 2, 'каждая боковая панель лежит в своём слоте сетки');
  for (const slot of slots) {
    const panel = slot.querySelector(':scope > .panel');
    assert.ok(panel, 'в слоте лежит панель');
    assert.ok(panel.matches('.left-panel, .right-panel'), panel.className);
  }
  const viewer = window.document.querySelector('.workspace > .viewer.panel');
  assert.ok(viewer, 'визуализация — третий элемент той же строки сетки');
  // Равенство высот задаёт вёрстка, а не замеры в JS: слот растягивается по строке,
  // строка получает высоту визуализации, панель занимает слот целиком.
  const css = readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
  assert.match(css, /\.panel-slot\{position:relative[^}]*\}/, 'слот — область позиционирования');
  assert.match(css, /\.left-panel,\.right-panel\{[^}]*position:absolute[^}]*\}/, 'панель занимает слот целиком');
  assert.match(css, /\.workspace\{[^}]*align-items:stretch[^}]*\}/, 'слоты растягиваются по строке');
  assert.match(css, /\.viewer\{[^}]*align-self:start[^}]*\}/, 'визуализация не растягивается');
});

await test('UI-25: разделы параметров свёрнуты, кроме размеров изделия', () => {
  const sections = [...window.document.querySelectorAll('.left-panel details.subsection')];
  assert.equal(sections.length, 6, 'все разделы параметров — раскрывающиеся блоки');
  const title = section => section.querySelector('.subsection-title').childNodes[0].textContent.trim();
  const opened = sections.filter(section => section.open);
  assert.equal(opened.length, 1, 'по умолчанию раскрыт один раздел');
  assert.equal(title(opened[0]), 'Размеры изделия');
  for (const section of sections) assert.ok(section.querySelector('.section-state'), `у раздела «${title(section)}» нет строки состояния`);
  // Свёрнутый раздел не выключает свои параметры: движок их по-прежнему видит.
  setParam('shelfCount', 2);
  // Полки разной глубины идут разными позициями, поэтому считаем их сумму по количеству.
  const shelfRows = [...window.document.querySelectorAll('#parts tr')].filter(tr => tr.cells[0].textContent === 'Полка');
  assert.equal(shelfRows.reduce((sum, tr) => sum + Number(tr.cells[1].textContent), 0), 2, 'полки посчитались, хотя раздел свёрнут');
  assert.equal($('[data-state="shelves"]').textContent, '2 · стационарные', 'в заголовке видно, что выбрано');
  setParam('shelfRemovable', 'true');
  assert.equal($('[data-state="shelves"]').textContent, '2 · съёмные');
  assert.match($('[data-state="size"]').textContent, /^\d+ × \d+ × \d+ · T \d+$/, 'размеры видны прямо в заголовке');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

const shelfFields = () => [...window.document.querySelectorAll('#shelfHeights [data-shelf-index]')].map(i => i.value);
const setHeight = (index, value) => {
  const field = window.document.querySelector(`#shelfHeights [data-shelf-index="${index}"]`);
  field.value = String(value);
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
};

await test('UI-26: автозначение высоты берётся у своей полки, а не у соседней', () => {
  setParam('shelfCount', 2);
  setHeight(0, 450);
  // Полка № 1 закреплена сверху, поэтому незаданная полка № 2 оказалась снизу: её поле должно
  // показывать её собственную высоту, а не высоту соседней.
  assert.equal(shelfFields()[0], '450', 'закреплённая полка на своём месте');
  assert.equal(shelfFields()[1], '291', 'незаданная полка показывает свою высоту, а не чужую');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  // Показанную высоту можно принять как свою: полка обязана остаться там, где стояла.
  const shown = shelfFields();
  setHeight(1, shown[1]);
  assert.deepEqual(shelfFields(), shown, 'принятое автозначение не двигает полку');
  // Высоты живут в разреженном массиве, поэтому после проверки поля очищаем:
  // следующие тесты должны начинаться с незакреплённых полок.
  setHeight(0, '');
  setHeight(1, '');
});

await test('UI-27: сохранённый проект открывается тем же изделием', async () => {
  setParam('shelfCount', 2);
  setHeight(0, 250);                 // закреплена только нижняя полка: массив высот разреженный
  assert.equal(shelfFields()[0], '250');
  // Число полок меняется при уже закреплённой высоте: высоты — разреженный массив,
  // и перестройка полей не имеет права его обнулять.
  setParam('shelfCount', 3);
  assert.equal(shelfFields()[0], '250', 'высота нижней полки уцелела при смене числа полок');
  const before = shelfFields();
  let payload = null;
  globalThis.Blob = class { constructor(parts) { payload = parts[0]; } };
  window.document.querySelector('#saveProject').dispatchEvent(new window.Event('click', { bubbles: true }));
  const saved = JSON.parse(payload);
  assert.equal(saved.parameters.shelfCount, 3);
  assert.equal(saved.parameters.shelfHeights[0], 250, 'закреплена только нижняя полка');
  assert.ok(saved.parameters.shelfHeights.slice(1).every(v => v === null || v === undefined),
    'остальные высоты в файле пустые: ' + JSON.stringify(saved.parameters.shelfHeights));
  // Перед загрузкой меняем число полок: поля перестраиваются, и высоты должны уцелеть.
  setParam('shelfCount', 2);
  const file = { text: async () => payload };
  const fileInput = window.document.querySelector('#fileInput');
  Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok(await waitFor(() => shelfFields().length === 3), 'после загрузки снова три полки');
  assert.deepEqual(shelfFields(), before, 'высоты полок не потерялись и не переехали');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

await test('UI-28: развёрнутый чертёж детали не обрезает ленту остальных', () => {
  const host = window.document.querySelector('#partsDrawing');
  const cards = () => [...host.querySelectorAll('[data-instance-id]')];
  const order = () => cards().map(card => card.dataset.instanceId);
  const total = cards().length;
  assert.ok(total > 3, 'схемы деталей отрисованы');
  assert.equal(host.classList.contains('has-selection'), false, 'по умолчанию показан общий список');
  const baseline = order();
  cards()[0].dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(host.classList.contains('has-selection'), true, 'чертёж развёрнут');
  const detail = host.querySelector('.part-detail');
  assert.ok(detail, 'у развёрнутого чертежа свой контейнер');
  assert.equal(detail.querySelectorAll('[data-instance-id]').length, 1);
  assert.equal(detail.querySelector('.part-card').classList.contains('expanded'), true);
  const strip = host.querySelector('.parts-strip');
  assert.ok(strip, 'остальные карточки собраны в отдельную ленту');
  // Выбранная деталь остаётся в ленте на своём месте и только помечается: иначе карточки
  // сдвигаются, под курсором оказывается соседняя и лента «гоняет» их по кругу.
  assert.equal(strip.querySelectorAll('[data-instance-id]').length, total, 'ни одна карточка не пропала');
  assert.deepEqual([...strip.querySelectorAll('[data-instance-id]')].map(c => c.dataset.instanceId), baseline,
    'порядок карточек не зависит от выбора');
  const marked = strip.querySelectorAll('.part-card.selected');
  assert.equal(marked.length, 1, 'выбранная карточка помечена');
  assert.equal(marked[0].dataset.instanceId, baseline[0], 'помечена именно выбранная');
  // Размер подписан на чертеже и в развёрнутой карточке, а в ленте карточки остаются короткими.
  assert.ok(detail.querySelector('.part-size'), 'в развёрнутой карточке размер показан');
  assert.equal(strip.querySelector('.part-size'), null, 'в ленте размер не дублируем');
  // Лента — это та же сетка, что и при объёмной визуализации: карточки не обрезаны, а прокручиваются.
  const css = readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
  const columns = 'grid-template-columns:repeat(auto-fit,minmax(125px,1fr))';
  assert.match(css, new RegExp(`\\.parts-drawing\\{[^}]*${columns.replace(/[()]/g, m => '\\' + m)}[^}]*\\}`), 'сетка общего списка');
  assert.match(css, new RegExp(`\\.parts-strip\\{[^}]*${columns.replace(/[()]/g, m => '\\' + m)}[^}]*overflow:auto[^}]*\\}`), 'лента — та же сетка и с прокруткой');
  // Контейнер развёрнутого чертежа — flex-колонка, а базовое правило держит align-items:start:
  // без явного растягивания лента сжимается по содержимому и выстраивается в один столбец слева.
  assert.match(css, /\.parts-drawing\.has-selection\{[^}]*align-items:stretch[^}]*\}/, 'лента растянута на всю ширину');
  // Повторный клик возвращает общий список.
  detail.querySelector('[data-instance-id]').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(host.classList.contains('has-selection'), false);
  assert.equal(host.querySelector('.part-detail'), null);
  assert.equal(cards().length, total);
});

await test('UI-29: в расчёте показано только то, что применено', () => {
  // Чистый проект: ручных правок кромки нет, значит правило R-011 не применялось.
  window.document.querySelector('#newProject').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
  assert.equal(/нет правок/.test($('#trace').textContent), false, 'неприменённое правило не показываем');
  assert.equal(/Ручная кромка/.test($('#trace').textContent), false);
  assert.match($('#trace').textContent, /Кромка по смежности/, 'применённые правила остались на месте');
  assert.match($('#trace').textContent, /Габарит изделия/);
  // Появилась ручная правка — правило применено и снова в расчёте.
  toggle('Боковина левая', 'top', true);
  assert.match($('#trace').textContent, /Ручная кромка/);
  assert.match($('#trace').textContent, /Оператор вручную изменил кромку: Боковина левая/);
});

await test('UI-30: полки нумеруются сверху вниз', () => {
  window.document.querySelector('#newProject').dispatchEvent(new window.Event('click', { bubbles: true }));
  setParam('shelfCount', 2);
  const [first, second] = shelfFields().map(Number);
  assert.ok(first > second, `полка № 1 выше полки № 2, а показано ${first} и ${second}`);
  // Номер — это имя полки, а не её место: закреплённая внизу полка № 1 там и остаётся.
  setHeight(0, 200);
  assert.equal(shelfFields()[0], '200', 'полка № 1 стоит там, где её закрепили');
  assert.ok(Number(shelfFields()[1]) > 200, 'полка № 2 осталась выше');
  assert.equal($('#status').textContent, '✓ Расчёт корректен');
});

await test('UI-31: развёрнутый чертёж подписывает размер, кромку и правила детали', () => {
  const host = window.document.querySelector('#partsDrawing');
  const card = [...host.querySelectorAll('[data-part-id]')]
    .find(node => /Цоколь/.test(node.querySelector('.part-name').textContent));
  card.dispatchEvent(new window.Event('click', { bubbles: true }));
  const big = host.querySelector('.part-detail .part-card');
  assert.match(big.querySelector('.part-size').textContent, /^\d+ × \d+ × \d+ мм$/, 'размер детали подписан');
  const edgeText = big.querySelector('.part-edge').textContent;
  assert.match(edgeText, /^Кромка: \d+ сторон(?:а|ы)? \(/, 'сколько сторон окромлено и каких');
  assert.match(big.querySelector('.part-rules').textContent, /^\d+ правил(?:о|а)?: R-\d+(?:, R-\d+)*$/,
    'сколько правил применено к детали и каких именно');
  // Кромку видно на самом чертеже: полоса ложится на каждую окромлённую грань.
  const sides = Number(edgeText.match(/(\d+)/)[1]);
  const bands = [...big.querySelectorAll('.part-band')];
  assert.equal(bands.length, sides, 'полоса нарисована на каждой стороне с кромкой');
  const rect = big.querySelector('svg rect:not(.part-band)');
  const box = ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name)));
  const geometry = new Set();
  for (const band of bands) {
    const x = Number(band.getAttribute('x')), y = Number(band.getAttribute('y'));
    const w = Number(band.getAttribute('width')), h = Number(band.getAttribute('height'));
    assert.ok(x >= box[0] - 0.01 && y >= box[1] - 0.01
      && x + w <= box[0] + box[2] + 0.01 && y + h <= box[1] + box[3] + 0.01,
      `полоса «${band.dataset.edgeSide}» лежит внутри контура детали`);
    assert.ok(band.dataset.edgeSide, 'полоса знает свою сторону');
    assert.match(band.querySelector('title').textContent, /^Кромка: /, 'у полосы есть подпись');
    geometry.add([x, y, w, h].join(':'));
  }
  assert.equal(geometry.size, bands.length, 'полосы лежат на разных гранях, а не друг на друге');
  // В ленте подпись короткая — только число сторон, без перечисления.
  const stripCard = host.querySelector('.parts-strip .part-card');
  assert.match(stripCard.querySelector('.part-edge').textContent, /^(Кромка: \d+ сторон(?:а|ы)?|Без кромки)$/);
  assert.ok(stripCard.querySelectorAll('.part-band').length > 0, 'кромку видно и на мелкой схеме');
  big.dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(host.classList.contains('has-selection'), false, 'чертёж свёрнут обратно');
});

await test('UI-32: чертёж повторяет расположение детали в изделии', () => {
  const host = window.document.querySelector('#partsDrawing');
  const cardOf = name => [...host.querySelectorAll('[data-part-id]')]
    .find(card => new RegExp(name).test(card.querySelector('.part-name').textContent));
  const contour = card => {
    const rect = card.querySelector('svg rect:not(.part-band)');
    return ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name)));
  };
  // Боковина в изделии стоит: её высота 666 мм больше глубины 446 мм — и на чертеже она выше.
  const side = cardOf('Боковина левая');
  const sideBox = contour(side);
  assert.ok(sideBox[3] > sideBox[2], 'боковина стоит вертикально, а не лежит на боку');
  // Дно — пласть: ширина по горизонтали, глубина по вертикали.
  const bottomBox = contour(cardOf('Дно'));
  assert.ok(bottomBox[2] > bottomBox[3], 'дно на чертеже лежит пластью');
  // Полосы кромки ложатся на те же грани: низ боковины — внизу чертежа.
  const low = side.querySelector('.part-band[data-edge-side="bottom"]');
  assert.ok(low, 'у боковины окромлён низ');
  assert.ok(Math.abs(Number(low.getAttribute('y')) + Number(low.getAttribute('height')) - (sideBox[1] + sideBox[3])) < 0.01,
    'полоса низа прижата к нижней границе чертежа');
  assert.ok(Math.abs(Number(low.getAttribute('width')) - sideBox[2]) < 0.01, 'полоса идёт во всю ширину грани');
});

await test('UI-33: одинаковые детали — отдельные карточки, выбор не ездит по кругу', () => {
  window.document.querySelector('#newProject').dispatchEvent(new window.Event('click', { bubbles: true }));
  setParam('shelfCount', 2);
  const host = window.document.querySelector('#partsDrawing');
  const shelfNames = () => [...host.querySelectorAll('[data-instance-id]')]
    .map(card => card.querySelector('.part-name').textContent).filter(name => /^Полка/.test(name));
  assert.deepEqual(shelfNames(), ['Полка 1', 'Полка 2'], 'две одинаковые полки — две карточки');
  const ids = [...host.querySelectorAll('[data-instance-id]')].map(card => card.dataset.instanceId);
  assert.equal(new Set(ids).size, ids.length, 'у каждой детали свой номер в сборке');
  // Клик по второй полке разворачивает именно её и помечает её карточку.
  const second = () => [...host.querySelectorAll('[data-instance-id]')]
    .filter(card => !card.closest('.part-detail'))
    .find(card => card.querySelector('.part-name').textContent === 'Полка 2');
  second().dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(host.querySelector('.part-detail .part-name').textContent, 'Полка 2', 'развернули вторую полку');
  const marked = [...host.querySelectorAll('.parts-strip .part-card.selected')];
  assert.equal(marked.length, 1, 'помечена одна карточка');
  assert.equal(marked[0].querySelector('.part-name').textContent, 'Полка 2', 'помечена выбранная');
  // Повторный клик по той же карточке закрывает чертёж, а не переключает на соседнюю деталь.
  second().dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(host.classList.contains('has-selection'), false, 'повторный клик закрыл чертёж');
  assert.deepEqual(shelfNames(), ['Полка 1', 'Полка 2'], 'карточки остались на своих местах');
});

assert.equal(typeof app, 'object');
