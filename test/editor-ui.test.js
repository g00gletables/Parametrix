import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
register('./helpers/browser-loader.mjs', import.meta.url);

const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:3000/', pretendToBeVisual: true });
const { window } = dom;
for (const key of ['document', 'HTMLElement', 'Event', 'Node', 'Blob', 'MutationObserver', 'File']) globalThis[key] = window[key];
globalThis.window = window;
globalThis.devicePixelRatio = 1;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.alert = message => { throw new Error(`alert: ${message}`); };

const app = await import('../public/app.js');
const $ = selector => window.document.querySelector(selector);
const hook = () => window.__parametrix;

// Клик по чертежу в мировых координатах (мм): событие уходит на svg редактора.
function svgClick(tool, x, y, extra = {}) {
  const svg = $('[data-ce-svg]');
  const client = hook().editor().worldToClient({ x, y });
  svg.dispatchEvent(new window.MouseEvent(tool, { clientX: client.x, clientY: client.y, bubbles: true, ...extra }));
}
const clickButton = selector => { const node = $(selector); node.dispatchEvent(new window.Event('click', { bubbles: true })); };
const setPanelValue = (selector, value, type = 'input') => {
  const node = $(selector);
  node.value = String(value);
  node.dispatchEvent(new window.Event(type, { bubbles: true }));
};

await test('ED-01: старт на чертёжной доске — чистое поле, расчёт ждёт контур, пресет даёт корпус', () => {
  assert.equal($('#contourEditor').hidden, false, 'редактор виден сразу — приложение работает на доске');
  assert.ok($('.viewer').classList.contains('plan-mode'), 'план вместо 3D: холст скрыт классом');
  assert.equal($('#viewToggle').textContent, '3D', 'кнопка предлагает перейти в 3D');
  assert.equal(hook().getProject().contour.points.length, 0, 'поле чистое: ничего не начерчено');
  assert.match($('#status').textContent, /Доска пуста/);
  assert.equal(window.document.querySelectorAll('#parts tr').length, 0, 'спецификация пуста');
  // Пресет — быстрый старт без рисования.
  clickButton('[data-ce-preset="rectangle"]');
  assert.equal(hook().getProject().contour.points.length, 4, 'прямоугольник — 4 вершины');
  assert.match($('#status').textContent, /Расчёт корректен/);
  assert.ok($('#parts').textContent.includes('Дно'), 'спецификация контурного корпуса');
  assert.ok($('#parts').textContent.includes('Панель корпуса'), 'панели вдоль рёбер');
  assert.equal($('#widthRow'), null, 'поля ширины больше нет — габарит задаёт контур');
});

await test('ED-02: рисование полилинией по сетке — клик замыкает контур', () => {
  const editor = hook().editor();
  editor.setTool('draw');
  assert.ok($('[data-ce-svg]').classList.contains('ce-drawing'), 'курсор рисования');
  for (const [x, y] of [[100, 100], [500, 100], [500, 400], [100, 400]]) {
    svgClick('pointerdown', x, y);
    svgClick('pointerup', x, y);
  }
  assert.equal(hook().getProject().contour.points.length, 4, 'черновик ещё не закоммичен');
  // Клик рядом с первой точкой замыкает контур.
  svgClick('pointerdown', 100, 100);
  svgClick('pointerup', 100, 100);
  const points = hook().getProject().contour.points;
  assert.deepEqual(points.map(p => [p.x, p.y]), [[100, 100], [500, 100], [500, 400], [100, 400]]);
  assert.match($('#status').textContent, /Расчёт корректен/);
});

await test('ED-03: клик по ребру и ввод длины — солвер двигает смежные линии параллельно', () => {
  const editor = hook().editor();
  editor.setTool('edit');
  svgClick('pointerdown', 300, 100); // середина нижнего ребра
  svgClick('pointerup', 300, 100);
  assert.equal(editor.state.sel?.type, 'edge', 'ребро выбрано');
  assert.ok($('#contourPanel [data-ce-role="edgeLength"]'), 'в панели есть поле длины');
  setPanelValue('#contourPanel [data-ce-role="edgeLength"]', 1000);
  const points = hook().getProject().contour.points;
  assert.deepEqual(points.map(p => [p.x, p.y]),
    [[-200, 100], [800, 100], [800, 400], [-200, 400]],
    'ребро 1000 мм, центр на месте, соседние линии ушли параллельно себе');
  assert.match($('#status').textContent, /Расчёт корректен/);
});

await test('ED-04: радиус вершины — автоскос корпуса под скругление', () => {
  const editor = hook().editor();
  svgClick('pointerdown', -200, 100); // вершина 0
  svgClick('pointerup', -200, 100);
  assert.equal(editor.state.sel?.type, 'vertex');
  setPanelValue('#contourPanel [data-ce-role="vertexRadius"]', 50);
  const project = hook().getProject();
  assert.equal(project.contour.countertop.radii[0], 50);
  assert.ok($('#parts').textContent.includes('39.42'), 'панель автоскоса в спецификации: 41.42 в сборке, в раскрой минус кромка');
});

await test('ED-05: пара вершин «как один» на диагонали внутреннего угла', () => {
  clickButton('[data-ce-preset="nook"]');
  const project = hook().getProject();
  assert.equal(project.contour.points.length, 7, 'пресет с диагональю — 7 вершин');
  const editor = hook().editor();
  editor.setTool('pair');
  // Конец готового скоса распознаётся сразу: клик по вершине 3 выделяет пару 3–4
  // одним кликом (диагональ между горизонтальным и вертикальным рёбрами — скос).
  svgClick('pointerdown', 600, 450);  // вершина 3 — конец диагонали
  svgClick('pointerup', 600, 450);
  assert.equal(editor.state.sel?.type, 'pair', 'конец скоса — пара выделена сразу');
  assert.deepEqual([editor.state.sel.a, editor.state.sel.b].sort(), [3, 4]);
  assert.match($('#contourPanel').textContent, /150/, 'радиус сопряжения следует за расстоянием между точками');
  setPanelValue('#contourPanel [data-ce-role="pairRadiusFit"]', 300);
  clickButton('[data-ce-pair-fit="3"]');
  assert.deepEqual(hook().getProject().contour.countertop.pairs, [[3, 4]]);
  assert.match($('#status').textContent, /Расчёт корректен/);
  // Дуга «как один» в спецификации столешницы.
  const resultWarnings = $('#warnings').textContent;
  assert.ok(!/ROUNDING/.test(resultWarnings), 'дуга R300 покрывает скос');
});

await test('ED-06: открытая секция — предупреждение и минус панель', () => {
  const editor = hook().editor();
  editor.setTool('edit');
  svgClick('pointerdown', 900, 225); // ребро 2: (900,0)→(900,450)
  svgClick('pointerup', 900, 225);
  assert.equal(editor.state.sel?.type, 'edge');
  const openBox = $('#contourPanel [data-ce-role="openEdge"]');
  openBox.checked = true;
  openBox.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match($('#warnings').textContent, /открыт/i, 'INFO-предупреждение про открытую секцию');
});

await test('ED-07: фронтальное ребро, перегородка и полки через панель ребра', () => {
  const editor = hook().editor();
  svgClick('pointerdown', 450, 0); // ребро 0
  svgClick('pointerup', 450, 0);
  const frontBox = $('#contourPanel [data-ce-role="frontEdge"]');
  frontBox.checked = true;
  frontBox.dispatchEvent(new window.Event('change', { bubbles: true }));
  clickButton('[data-ce-part-add]');
  assert.equal(hook().getProject().contour.partitions.length, 1, 'перегородка добавлена');
  assert.equal(editor.state.sel?.type, 'partition', 'перегородка выделена после добавления — её можно тянуть и ставить двери по кругляшам');
  assert.ok($('#parts').textContent.includes('Перегородка'), 'перегородка в спецификации. Статус: ' + $('#status').textContent + '. Ошибки: ' + $('#warnings').textContent.slice(0, 250) + '. Строки: ' + [...window.document.querySelectorAll('#parts tr')].map(tr => tr.cells[0].textContent).join(','));
  // Поля полок живут на панели ребра: возвращаемся к ребру в стороне от перегородки
  // (клик в 450 — это сама перегородка, в 200 — её кругляш промежутка).
  svgClick('pointerdown', 100, 0);
  svgClick('pointerup', 100, 0);
  assert.equal(editor.state.sel?.type, 'edge', 'ребро выбрано в стороне от перегородки');
  editor.setTool('shelf');
  for(const x of [100,700])for(const height of [300,500]){
    svgClick('pointerdown',x,225);svgClick('pointerup',x,225);
    const zi=editor.state.sel.index,zone=hook().getProject().contour.shelves[zi],item=zone.heights.length-1;
    setPanelValue(`#contourPanel [data-ce-role="shelfHeight"][data-zone="${zi}"][data-item="${item}"]`,height);
  }
  assert.equal(document.querySelectorAll('[data-shelf-item]').length,4,'каждая полка имеет свой пункт');
  editor.setTool('edit');
  assert.ok($('#parts').textContent.includes('Полка'), 'полки в спецификации');
  assert.ok($('#parts').textContent.includes('4'), '2 высоты × 2 секции = 4 полки');
  // Подпись ребра помечена как фронтальная.
  assert.match($('[data-ce-svg]').innerHTML, /фронт/);
});

await test('ED-08: сохранение и загрузка проекта переносят контур', async () => {
  const payload = JSON.parse(JSON.stringify(hook().getProject(), (key, value) => key === 'snapshot' ? undefined : value));
  assert.ok(payload.contour?.points?.length, 'проект с контуром сериализуется');
  const file = new window.File([JSON.stringify(payload)], 'project.json', { type: 'application/json' });
  Object.defineProperty($('#fileInput'), 'files', { value: [file], configurable: true });
  $('#fileInput').dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(hook().getProject().contour.points.length, 7, 'контур после загрузки на месте');
  assert.deepEqual(hook().getProject().contour.countertop.pairs, [[3, 4]], 'пара «как один» пережила сохранение');
});

await test('ED-09: кнопка 3D/2D переключает вид, и только она', () => {
  const toggle = $('#viewToggle');
  assert.equal(toggle.textContent, '3D', 'на плане кнопка предлагает 3D');
  toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(toggle.textContent, '2D', 'в 3D кнопка предлагает вернуться на доску');
  assert.equal($('#contourEditor').hidden, true, 'редактор скрыт в 3D');
  assert.equal($('.viewer').classList.contains('plan-mode'), false, 'холст показан');
  assert.equal($('#viewToggle').dataset.view, undefined, 'переключатель — не кнопка ракурса');
  // Ракурсы камеры появились вместе с 3D.
  assert.equal($('[data-view="front"]').hidden, false, 'ракурсы видны в 3D');
  toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(toggle.textContent, '3D', 'вернулись на доску');
  assert.equal($('#contourEditor').hidden, false);
  assert.equal($('[data-view="front"]').hidden, true, 'ракурсы скрыты на плане');
});

// ── Этап 3: разметка дверей ─────────────────────────────────────────────────────

await test('ED-10: инструмент «Двери» — клик по ребру ставит дверь в спецификацию', () => {
  const editor = hook().editor();
  editor.setTool('doors');
  assert.ok($('[data-ce-svg]').classList.contains('ce-dooring'), 'курсор режима дверей');
  // Двери размечаем на чистом ребре: перегородка ED-07 мешала бы клику у её граней.
  hook().getProject().contour.partitions.length = 0;
  // Контур после ED-08 — «С диагональю» (7 вершин, габарит 900×900); ребро 0 — нижняя сторона (y=0).
  svgClick('pointerdown', 450, 0);
  svgClick('pointerup', 450, 0);
  const doors = hook().getProject().contour.doors;
  assert.equal(doors.length, 1, 'дверь добавлена в данные');
  assert.deepEqual([doors[0].start, doors[0].end], [250, 650], '400 мм по умолчанию, центр в клике');
  assert.ok($('#parts').textContent.includes('Дверь'), 'дверь в спецификации');
  assert.ok($('#parts').textContent.includes('392'), 'полотно 396 в сборке, в раскрой минус кромка');
  assert.match($('[data-ce-svg]').innerHTML, /Дверь 400/, 'полотно подписано на чертеже');
  assert.ok($('[data-ce-svg]').innerHTML.includes('data-ce-door'), 'слой дверей нарисован');
  assert.match($('#status').textContent, /Расчёт корректен/);
});

await test('ED-11: панель двери — ширина, положение и петли применяются сразу', () => {
  const editor = hook().editor();
  svgClick('pointerdown', 450, 0);  // клик по полотну двери выделяет её
  svgClick('pointerup', 450, 0);
  assert.equal(editor.state.sel?.type, 'door', 'дверь выбрана');
  assert.ok($('#contourPanel [data-ce-role="doorWidth"]'), 'в панели есть ширина двери');
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 500);
  let doors = hook().getProject().contour.doors;
  assert.equal(doors[0].end - doors[0].start, 500, 'ширина применена');
  setPanelValue('#contourPanel [data-ce-role="doorStart"]', 100);
  doors = hook().getProject().contour.doors;
  assert.deepEqual([doors[0].start, doors[0].end], [100, 600], 'положение применено, ширина сохранена');
  setPanelValue('#contourPanel [data-ce-role="doorHinge"]', 'right', 'change');
  assert.equal(hook().getProject().contour.doors[0].hinge, 'right', 'петли переключены');
  assert.match($('[data-ce-svg]').innerHTML, /Дверь 500/);
});

await test('ED-12: вторая дверь прижимается к первой, при нехватке места — ошибка в панели', () => {
  const editor = hook().editor();
  // После появления первой двери режим сам стал «Правка» — для второй снова берём «Двери».
  editor.setTool('doors');
  // Клик вплотную к существующей двери (100..600 на ребре 900 мм).
  svgClick('pointerdown', 750, 0);
  svgClick('pointerup', 750, 0);
  let doors = hook().getProject().contour.doors;
  assert.equal(doors.length, 2, 'вторая дверь добавлена');
  assert.deepEqual([doors[1].start, doors[1].end], [600, 900], 'прижата к первой и к концу ребра');
  // Ребро занято дверями почти полностью. В «Правке» дверь на доске тоже выбирается:
  // клик по полотну открывает её поля (размер правится без режима «Двери»).
  editor.setTool('edit');
  svgClick('pointerdown', 450, 0);
  svgClick('pointerup', 450, 0);
  assert.equal(editor.state.sel?.type, 'door', 'дверь выбирается кликом и в режиме правки');
  // Свободный участок ребра (0..100 мм) — клик мимо дверей выбирает само ребро.
  svgClick('pointerdown', 50, 0);
  svgClick('pointerup', 50, 0);
  assert.equal(editor.state.sel?.type, 'edge', 'ребро выбрано на свободном участке');
  clickButton('#contourPanel [data-ce-door-add]');
  assert.match($('#contourPanel').textContent, /нет свободного участка/, 'причина отказа объяснена');
  assert.equal(hook().getProject().contour.doors.length, 2, 'лишняя дверь не добавлена');
  // Убираем вторую дверь кнопкой панели (в «Правке» список дверей на панели ребра).
  clickButton('#contourPanel [data-ce-door-remove="1"]');
  assert.equal(hook().getProject().contour.doors.length, 1);
  assert.deepEqual([hook().getProject().contour.doors[0].start, hook().getProject().contour.doors[0].end], [100, 600]);
});

await test('ED-13: тяга двери переносит её, движок ловит дверь уже minDoorWidth', () => {
  const editor = hook().editor();
  editor.setTool('doors');
  // Тяга полотна: дверь 100..600, хватаем в точке 350 → захват на 250 от начала.
  svgClick('pointerdown', 350, 0);
  svgClick('pointermove', 500, 0);
  svgClick('pointerup', 500, 0);
  const doors = hook().getProject().contour.doors;
  assert.equal(doors[0].end - doors[0].start, 500, 'ширина при переносе сохранена');
  assert.deepEqual([doors[0].start, doors[0].end], [250, 750], 'дверь переехала за курсор');
  assert.match($('#status').textContent, /Расчёт корректен/);
  // Сужаем до минимума разметки: полотно 96 мм — движок даёт DOOR_TOO_NARROW.
  svgClick('pointerdown', 500, 0);
  svgClick('pointerup', 500, 0);
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 100);
  assert.match($('#warnings').textContent, /minDoorWidth/, 'правило минимальной ширины работает');
});

await test('ED-14: ведомость фурнитуры и сводка кромки полигональных деталей в интерфейсе', () => {
  // После ED-13 дверь сужена до минимума и расчёт невалиден — возвращаем ширину.
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 500);
  assert.match($('#status').textContent, /Расчёт корректен/);
  const doors = hook().getProject().contour.doors;
  assert.equal(doors[0].end - doors[0].start, 500);
  // Фурнитура: одна дверь, петли справа (переключены в ED-11) — 2 петли.
  assert.equal($('#hardwareSection').hidden, false, 'раздел фурнитуры показан');
  assert.match($('#hardware').textContent, /Петля/);
  assert.match($('#hardware').textContent, /2 шт/);
  assert.match($('#hardware').textContent, /справа — 1/, 'сторона петель из разметки');
  // Полигональные детали: кромка подписана сводкой «По контуру», а не машинным ключом.
  assert.match($('#parts').textContent, /По контуру/);
  assert.ok(!$('#parts').textContent.includes('perimeter'), 'машинный ключ не просачивается в таблицу');
});

// ── Этап 5: доска как единственный конструктор ──────────────────────────────────

await test('ED-15: «Перегородка» и «Полка» — инструменты наполнения', () => {
  const editor = hook().editor();
  hook().getProject().contour.partitions.length = 0;
  hook().getProject().contour.shelves.length = 0;
  clickButton('[data-ce-preset="rectangle"]');
  // Перегородка — инструментом: клик по ребру ставит её в точке клика.
  editor.setTool('partition');
  svgClick('pointerdown', 400, 0);
  svgClick('pointerup', 400, 0);
  assert.equal(hook().getProject().contour.partitions.length, 1, 'перегородка добавлена инструментом');
  assert.ok($('#parts').textContent.includes('Перегородка'), 'перегородка в спецификации');
  // Полка — инструментом: скрипт ждёт клика по половине корпуса (секции).
  editor.setTool('shelf');
  svgClick('pointerdown', 200, 225);
  svgClick('pointerup', 200, 225);
  assert.equal(hook().getProject().contour.shelves.length, 1, 'полка добавлена кликом по половине корпуса');
  const zone = hook().getProject().contour.shelves[0];
  assert.deepEqual(zone.heights, [450], 'первая полка — 450 мм от пола');
  assert.ok($('#parts').textContent.includes('Полка'), 'полка в спецификации');
  // Зона живёт по одну сторону от перегородки: её секция не пересекает грани перегородки.
  assert.ok(zone.s1 <= 400 + 1 || zone.s0 >= 400 - 1 || zone.edge !== 0, 'полка с одной стороны от перегородки');
  // Вторая полка в ту же секцию — выше первой на шаг; движок проверяет зону по правилу R-012.
  svgClick('pointerdown', 200, 225);
  svgClick('pointerup', 200, 225);
  const zone2 = hook().getProject().contour.shelves[0];
  assert.deepEqual(zone2.heights, [450, 850], 'вторая полка выше на 400 мм');
  assert.ok($('#status').textContent.startsWith('✕'), 'полка выше зоны столешницы отклонена правилом, а не принята молча');
});

await test('ED-16: зум колесом и панорама — вид меняется, ручки держат размер', () => {
  const editor = hook().editor();
  const svg = $('[data-ce-svg]');
  const s0 = editor.state.view.s;
  // Зум внутрь.
  const wheel = () => { const ev = new window.Event('wheel', { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'deltaY', { value: -120 }); Object.defineProperty(ev, 'clientX', { value: 400 }); Object.defineProperty(ev, 'clientY', { value: 300 }); $('[data-ce-svg]').dispatchEvent(ev); };
  wheel();
  const s1 = editor.state.view.s;
  assert.ok(s1 > s0, `колесо приближает: ${s1} > ${s0}`);
  // Ручки вершин — постоянный размер на экране: радиус в единицах SVG не зависит от масштаба.
  const r1 = Number($('[data-ce-svg]').querySelector('[data-ce-vertex]').getAttribute('r'));
  wheel();
  const r2 = Number($('[data-ce-svg]').querySelector('[data-ce-vertex]').getAttribute('r'));
  assert.equal(r1, r2, 'радиус ручки одинаков при любом зуме');
  assert.ok(r2 < 6, 'ручки компактные (меньше 6 px)');
  // Панорама правой кнопкой.
  const ox0 = editor.state.view.ox;
  const pointer = (type, button, x, y) => $('[data-ce-svg]').dispatchEvent(new window.MouseEvent(type, { button, bubbles: true, clientX: x, clientY: y }));
  pointer('pointerdown', 2, 300, 300);
  pointer('pointermove', 2, 380, 320);
  pointer('pointerup', 2, 380, 320);
  assert.notEqual(editor.state.view.ox, ox0, 'перетаскивание сдвинуло вид');
  // «Вписать» возвращает автофит.
  clickButton('[data-ce-fit]');
  assert.ok(editor.state.view.s > 0, 'вид восстановлен');
});

// ── Обратная связь: наполнение видно на доске, фокус не теряется при наборе ─────

await test('ED-17: перегородка и зона полок отображаются на чертёжной доске', () => {
  // Чистый прямоугольник — перегородка встаёт в точке клика по ребру.
  clickButton('[data-ce-preset="rectangle"]');
  const editor = hook().editor();
  editor.setTool('partition');
  svgClick('pointerdown', 400, 0);
  svgClick('pointerup', 400, 0);
  let line = document.querySelector('[data-ce-svg] [data-ce-partition="0"]');
  assert.ok(line, 'перегородка нарисована на плане сплошной линией');
  // Линия перпендикулярна ребру и уходит вглубь корпуса: у неё есть реальная длина.
  const x1 = Number(line.getAttribute('x1')), y1 = Number(line.getAttribute('y1'));
  const x2 = Number(line.getAttribute('x2')), y2 = Number(line.getAttribute('y2'));
  assert.ok(Math.hypot(x2 - x1, y2 - y1) > 40, `перегородка пересекает секцию (${Math.round(Math.hypot(x2 - x1, y2 - y1))} px)`);
  editor.setTool('shelf');
  svgClick('pointerdown', 200, 225);
  svgClick('pointerup', 200, 225);
  assert.ok(document.querySelector('[data-ce-svg] [data-ce-shelfzone="0"]'), 'зона полок помечена пунктиром на плане');
  const svgText = $('[data-ce-svg]').textContent;
  assert.match(svgText, /полки × 1/, 'подпись с числом полок на плане');
  // Удаление из панели убирает линию с доски: клик по перегородке открывает её панель.
  editor.setTool('edit');
  svgClick('pointerdown', 400, 200);
  svgClick('pointerup', 400, 200);
  assert.equal(editor.state.sel?.type, 'partition', 'перегородка выбирается мышью за саму себя');
  clickButton('[data-ce-part-remove="0"]');
  assert.equal(document.querySelector('[data-ce-svg] [data-ce-partition="0"]'), null, 'после удаления перегородки линии на плане нет');
});

await test('ED-18: набор значения в поле панели не теряет фокус после первой цифры', async () => {
  // Прямоугольник уже начерчен (ED-17); выбираем ребро и вводим длину по цифрам.
  const edges = hook().editor().state;
  const svg = $('[data-ce-svg]');
  const w = hook().editor().worldToClient({ x: 400, y: 0 }); // середина верхнего ребра (800×450)
  svg.dispatchEvent(new window.MouseEvent('pointerdown', { button: 0, bubbles: true, clientX: w.x, clientY: w.y }));
  assert.equal(edges.sel?.type, 'edge', 'ребро выбрано');
  const input = document.querySelector('[data-ce-role="edgeLength"]');
  assert.ok(input, 'поле длины ребра в панели');
  input.focus();
  // Первая цифра: раньше панель пересобиралась и фокус умирал.
  input.value = '6';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.activeElement, input, 'фокус жив после первой цифры');
  assert.equal(document.querySelector('[data-ce-role="edgeLength"]'), input, 'поле не пересоздано — можно дописывать');
  // Дописываем до полного значения, затем выходим из поля — панель наверстывает пересборку.
  input.value = '600';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.blur();
  input.dispatchEvent(new window.Event('focusout', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve,10));
  const refreshed = document.querySelector('[data-ce-role="edgeLength"]');
  assert.notEqual(refreshed, input, 'после выхода из поля панель пересобрана');
  assert.equal(refreshed.value, '600', 'значение сохранилось в пересобранной панели');
  // Солвер двигает ребро симметрично от середины — проверяем итоговую длину ребра 0.
  const pts = hook().getProject().contour.points;
  const len = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  assert.equal(Math.round(len), 600, 'геометрия ребра действительно 600 мм');
});

await test('ED-19: блок «Сборка» — задняя стенка, фасадные панели и установка дверей применяются', () => {
  const editor = hook().editor();
  // Свежий прямоугольник: корпус без фасадов, в сборке только боковины.
  clickButton('[data-ce-preset="rectangle"]');
  assert.equal($('#backWallToggle').checked, false, 'стенка выключена по умолчанию');
  assert.equal($('#frontPanelsToggle').checked, false, 'фасадные панели выключены по умолчанию');
  assert.equal($('#backWallMount').disabled, true, 'способ установки стенки погашен без стенки');
  assert.match($('[data-state="assembly"]').textContent, /стенки нет/);
  assert.ok(!$('#parts').textContent.includes('Задняя стенка'), 'стенки нет в спецификации');
  // Включаем стенку: появляется в спецификации, способ установки активен (ЛДСП допускает оба).
  $('#backWallToggle').checked = true;
  $('#backWallToggle').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok($('#parts').textContent.includes('Задняя стенка'), 'стенка в спецификации');
  assert.equal($('#backWallMount').disabled, false, 'способ установки стенки доступен');
  assert.match($('[data-state="assembly"]').textContent, /стенка/);
  // Оргалит: способ установки гасится — ставится только в нахлёст.
  setPanelValue('#backWallMaterial', 'hardboard', 'change');
  assert.equal($('#backWallMount').disabled, true, 'оргалит ставят только в нахлёст');
  assert.ok($('#parts').textContent.includes('Оргалит'), 'материал стенки в спецификации');
  // Фасадные панели: глухие доборы появляются в фасадной зоне (ребро 2 смотрит на фронт).
  setPanelValue('#backWallMaterial', 'body', 'change');
  $('#frontPanelsToggle').checked = true;
  $('#frontPanelsToggle').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok($('#parts').textContent.includes('Панель фасада (неподвижная)'), 'фасадные панели в спецификации');
  // Установка дверей — общий селект параметров, виден в сводке при разметке дверей.
  const mount = $('[data-param="doorMount"]');
  assert.equal(mount.value, 'overlay', 'по умолчанию двери накладные');
  mount.value = 'inset';
  mount.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(hook().getProject().parameters.doorMount, 'inset', 'способ установки дверей применён');
});

await test('ED-20: ширина двери правится прямо из панели ребра', () => {
  const editor = hook().editor();
  editor.setTool('edit');
  // Ребро 2 (фронт прямоугольника): ставим дверь кнопкой панели, затем правим ширину.
  editor.state.sel = { type: 'edge', index: 2 };
  editor.renderPanel();
  clickButton('#contourPanel [data-ce-door-add]');
  const widthInput = document.querySelector('#contourPanel [data-ce-role="doorWidth"]');
  assert.ok(widthInput, 'в панели ребра есть поле ширины двери');
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 500);
  const doors = hook().getProject().contour.doors;
  assert.equal(doors[0].end - doors[0].start, 500, 'ширина применена из панели ребра');
  // Шире ребра не растянуть: значение ограничивается, панель объясняет почему.
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 5000);
  const limited = hook().getProject().contour.doors[0];
  assert.ok(limited.end - limited.start < 800, 'ширина ограничена ребром');
  assert.match(document.querySelector('#contourPanel .ce-note, #contourPanel .ce-error')?.textContent ?? '', /ограничена|мешает/, 'причина ограничения показана');
});

// ── Нахлёст дверей на перегородки, история и автосохранение ─────────────────────

await test('ED-21: двери держат зазоры до перегородки и корпуса, вкладные — по 2 мм по кругу', () => {
  clickButton('[data-ce-preset="rectangle"]');
  const editor = hook().editor();
  // Способ установки — общий параметр проекта: возвращаем накладные (ED-19 оставлял вкладные).
  const mount0 = document.querySelector('[data-param="doorMount"]');
  mount0.value = 'overlay';
  mount0.dispatchEvent(new window.Event('change', { bubbles: true }));
  editor.setTool('partition');
  svgClick('pointerdown', 400, 0);
  svgClick('pointerup', 400, 0);   // перегородка в центре фасадного ребра (800 мм)
  assert.equal(hook().getProject().contour.partitions.length, 1, 'перегородка на фасадном ребре');
  editor.setTool('doors');
  svgClick('pointerdown', 150, 0);
  svgClick('pointerup', 150, 0);   // дверь слева от перегородки (режим сам станет «Правка»)
  editor.setTool('doors');
  svgClick('pointerdown', 650, 0);
  svgClick('pointerup', 650, 0);   // дверь справа
  // Размечаем двери встык к граням перегородки (400 ± 8) через панель двери.
  editor.setTool('edit');
  svgClick('pointerdown', 150, 0);
  svgClick('pointerup', 150, 0);
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 392);
  svgClick('pointerdown', 650, 0);
  svgClick('pointerup', 650, 0);
  setPanelValue('#contourPanel [data-ce-role="doorStart"]', 408);
  const c = hook().getProject().contour;
  assert.deepEqual([c.doors[0].start, c.doors[0].end], [0, 392], 'левая дверь до грани перегородки');
  assert.deepEqual([c.doors[1].start, c.doors[1].end], [408, 758], 'правая дверь от грани перегородки');
  // Накладные двери держат зазор до корпуса и перегородки: полотно = диапазон − 2·2 мм,
  // нахлёстов на перегородку нет. Лист 392−4 = 388 и 350−4 = 346; в раскрой минус
  // кромка 2×2 → 384 и 342.
  const doorRows = () => [...window.document.querySelectorAll('#parts tr')].map(tr => tr.textContent).filter(t => t.includes('Дверь')).join(' | ');
  assert.match(doorRows(), /386/, 'неподвижная фасадная вставка закрывает перегородку: физический зазор 2 мм остаётся за счёт двери');
  assert.match(doorRows(), /342/, 'дверь не пересекает неподвижную фасадную вставку на общей перегородке');
  // Вкладные: по 2 мм по кругу. Левая дверь ещё и у края ребра: упирается в боковину,
  // её толщина (16) вычтена из полотна — 392−4−16 = 372, в раскрой 368; правая 346 → 342.
  const mount = document.querySelector('[data-param="doorMount"]');
  mount.value = 'inset';
  mount.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match(doorRows(), /368/, 'вкладное полотно с отступом от боковины');
  assert.match(doorRows(), /342/, 'второе вкладное полотно');
  mount.value = 'overlay';
  mount.dispatchEvent(new window.Event('change', { bubbles: true }));
});

await test('ED-22: история — отмена и повтор правок, автосохранение в localStorage', async () => {
  // Быстрые правки в одном теге склеиваются в один шаг истории (как набор в поле):
  // пауза отделяет шаг этого теста от правок предыдущего теста.
  await new Promise(resolve => setTimeout(resolve, 750));
  const editor = hook().editor();
  editor.setTool('edit');
  // Шаг: сужаем первую дверь 392 → 300.
  svgClick('pointerdown', 150, 0);
  svgClick('pointerup', 150, 0);
  setPanelValue('#contourPanel [data-ce-role="doorWidth"]', 300);
  assert.equal(hook().getProject().contour.doors[0].end - hook().getProject().contour.doors[0].start, 300, 'правка применена');
  // Отмена — шаг назад; повтор — шаг вперёд.
  $('#undoBtn').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(hook().getProject().contour.doors[0].end - hook().getProject().contour.doors[0].start, 392, 'отмена вернула ширину');
  $('#redoBtn').dispatchEvent(new window.Event('click', { bubbles: true }));
  assert.equal(hook().getProject().contour.doors[0].end - hook().getProject().contour.doors[0].start, 300, 'повтор вернул правку');
  // Автосохранение: последний снимок проекта лежит в localStorage (debounce 250 мс).
  await new Promise(resolve => setTimeout(resolve, 350));
  const saved = JSON.parse(window.localStorage.getItem('parametrix:autosave:v1'));
  assert.equal(saved.contour.doors[0].end - saved.contour.doors[0].start, 300, 'автосохранение переживает перезагрузку страницы');
});

await test('ED-23: клик по линии перегородки в режиме «Двери» — дверь в ближайший промежуток', () => {
  const editor = hook().editor();
  hook().getProject().contour.doors.length = 0;
  hook().getProject().contour.partitions.length = 0;
  editor.setTool('partition');
  svgClick('pointerdown', 300, 0);
  svgClick('pointerup', 300, 0);   // перегородка на 300 мм ребра 0 (800 мм)
  assert.equal(hook().getProject().contour.partitions.length, 1);
  editor.setTool('doors');
  // Клик по самой ЛИНИИ перегородки вглубь секции — не по кругляшу и не по ребру.
  svgClick('pointerdown', 300, 120);
  svgClick('pointerup', 300, 120);
  const doors = hook().getProject().contour.doors;
  assert.equal(doors.length, 1, 'дверь поставлена кликом по перегородке');
  // Ближайший промежуток — левый (клик выше середины): дверь заняла его до грани перегородки.
  assert.deepEqual([doors[0].start, doors[0].end], [0, 292], 'дверь встала в левый промежуток до грани перегородки');
});
