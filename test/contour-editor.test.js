import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePoints, solveEdgeLength, deleteVertex, insertVertexOnEdge,
  pairInfo, minPairRadius, fitPairToRadius, PRESETS, countertopOutline,
  DOOR_MIN, placeDoor, resizeDoor, moveDoor, removeDoor, setDoorHinge, doorZones
} from '../src/contour-editor.js';
import { calculate, DEFAULT_PROJECT } from '../src/engine.js';

const rect = (w = 800, d = 450) => PRESETS.rectangle(w, d);
const lshape = () => PRESETS.lshape();
// Пятиугольник со скосом угла (800,450): катеты по 200 мм (пара выпуклая).
const pentagon = () => [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 250 }, { x: 600, y: 450 }, { x: 0, y: 450 }];
// Г-образная со скосом внутреннего угла (катеты по 150 мм, пара вогнутая).
const nook = () => PRESETS.nookDiagonal();

test('CE-01: нормализация — обход по часовой разворачивается, дубли точек склеиваются', () => {
  const cw = [{ x: 0, y: 450 }, { x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 450 }];
  const poly = normalizePoints(cw);
  assert.equal(poly[0].x, 0, 'начало после разворота — та же геометрия, порядок CCW');
  // Площадь CCW положительна.
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  assert.ok(s / 2 > 0, 'обход против часовой');
  const dup = normalizePoints([{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800.3, y: 0.2 }, { x: 800, y: 450 }, { x: 0, y: 450 }]);
  assert.equal(dup.length, 4, 'точка в 0.36 мм от соседней склеена');
});

test('CE-02: солвер на прямоугольнике — симметричное растяжение, углы сохранены', () => {
  const r = solveEdgeLength(rect(), 0, 900);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.points.map(p => [p.x, p.y]),
    [[-50, 0], [850, 0], [850, 450], [-50, 450]],
    'нижнее ребро 900, центр на месте, соседние линии ушли параллельно себе');
  const r2 = solveEdgeLength(rect(), 2, 400); // верхнее ребро 800 → 400
  assert.deepEqual(r2.points.map(p => [p.x, p.y]), [[200, 0], [600, 0], [600, 450], [200, 450]]);
});

test('CE-03: солвер на Г-образной — растёт только крыло, остальное на месте', () => {
  const r = solveEdgeLength(lshape(), 0, 1000);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.points.map(p => [p.x, p.y]),
    [[-50, 0], [950, 0], [950, 450], [450, 450], [450, 900], [-50, 900]],
    'нижнее крыло 1000, выемка не сдвинулась');
  // Укорачивание внутреннего ребра: смежные линии двигаются параллельно себе,
  // обе — на половину правки (симметрично).
  const r2 = solveEdgeLength(lshape(), 2, 200); // (900,450)→(450,450), 450 → 200
  assert.equal(r2.ok, true, r2.reason);
  assert.deepEqual(r2.points.map(p => [p.x, p.y]),
    [[0, 0], [775, 0], [775, 450], [575, 450], [575, 900], [0, 900]],
    'обе смежные линии ушли внутрь на 125 мм, углы сохранены');
});

test('CE-04: солвер отклоняет вырожденные правки', () => {
  const tiny = solveEdgeLength(rect(), 0, 0.5);
  assert.equal(tiny.ok, false, 'ребро сжимается в ноль');
  assert.match(tiny.reason, /ноль|почти/);
  // С обеих сторон коллинеарные продолжения (стена из трёх рёбер) — тянуть некуда.
  const wall = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 600, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 400 }, { x: 0, y: 400 }];
  const stuck = solveEdgeLength(wall, 1, 500);
  assert.equal(stuck.ok, false);
  assert.match(stuck.reason, /коллинеарные/);
});

test('CE-05: удаление вершины ремапит радиусы, пары, перегородки и фронтальные рёбра', () => {
  const contour = {
    points: nook(),
    countertop: { overhang: 0, radii: { 3: 300, 6: 40 }, pairs: [[3, 4]] },
    frontEdges: [1, 2], openEdges: [6],
    partitions: [{ edge: 0, offset: 300 }],
    doors: [], shelves: []
  };
  // Удаляем вершину 4 (одна из пары): пара распадается, радиус 3 остаётся.
  const d4 = deleteVertex(contour, 4);
  assert.equal(d4.ok, true);
  assert.equal(d4.contour.points.length, 6);
  assert.deepEqual(d4.contour.countertop.radii, { 3: 300, 5: 40 });
  assert.deepEqual(d4.contour.countertop.pairs, [], 'пара 3–4 распалась');
  assert.deepEqual(d4.contour.partitions, [{ edge: 0, offset: 300 }]);
  assert.deepEqual(d4.contour.openEdges, [5], 'открытое ребро 6 сдвинулось');
  assert.deepEqual(d4.contour.frontEdges, [1, 2]);
  // Удаляем вершину 0: рёбра 6 и 0 сливаются, перегородка ребра 0 исчезает.
  const d0 = deleteVertex(contour, 0);
  assert.equal(d0.ok, true);
  assert.equal(d0.contour.points.length, 6);
  assert.deepEqual(d0.contour.partitions, [], 'перегородка бывшего ребра 0 снята');
  assert.deepEqual(d0.contour.frontEdges, [0, 1], 'рёбра 1 и 2 сдвинулись');
  assert.deepEqual(d0.contour.countertop.radii, { 2: 300, 5: 40 });
  // Пара (3,4) не содержит вершину 0 и после сдвига остаётся соседней (2,3).
  assert.deepEqual(d0.contour.countertop.pairs, [[2, 3]]);
});

test('CE-06: вставка вершины делит ребро и переносит хвостовые привязки', () => {
  const contour = {
    points: rect(),
    countertop: { overhang: 0, radii: { 3: 50 }, pairs: [] },
    frontEdges: [0], openEdges: [],
    partitions: [{ edge: 0, offset: 600 }],
    doors: [{ edge: 0, start: 100, end: 150 }],
    shelves: [{ edge: 0, heights: [300] }]
  };
  const r = insertVertexOnEdge(contour, 0, 200);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.contour.points.length, 5);
  assert.deepEqual(r.contour.points[1], { x: 200, y: 0 }, 'новая вершина на ребре 0');
  assert.deepEqual(r.contour.countertop.radii, { 4: 50 }, 'радиус вершины 3 сдвинулся на 4');
  assert.deepEqual(r.contour.doors, [{ edge: 0, start: 100, end: 150 }], 'дверь до места разреза осталась');
  assert.deepEqual(r.contour.partitions, [{ edge: 1, offset: 400 }], 'перегородка за разрезом переехала на ребро 1');
  assert.deepEqual(r.contour.frontEdges, [0, 1], 'фронтальность наследуют обе половины');
  assert.deepEqual(r.contour.shelves, [
    { edge: 0, s0: 0, s1: 200, heights: [300] },
    { edge: 1, s0: 0, s1: 600, heights: [300] }
  ], 'зона полок разрезалась по месту вставки вершины — полки сохранены на обеих половинах');
  // Пара, лежавшая на разбиваемом ребре, снимается.
  const withPair = insertVertexOnEdge({ ...structuredClone(contour), countertop: { radii: { 0: 100, 1: 100 }, pairs: [[0, 1]] } }, 0, 200);
  assert.deepEqual(withPair.contour.countertop.pairs, [], 'пара 0–1 распалась при разрезе');
});

test('CE-07: pairInfo — выпуклая пара закреплена, вогнутая имеет минимум 1.71×скоса', () => {
  const convex = pairInfo(pentagon(), 2);
  assert.equal(convex.convex, true);
  assert.ok(Math.abs(convex.pinnedR - 200) < 0.01, `закреплённый радиус 200, получено ${convex.pinnedR}`);
  assert.equal(convex.minR, convex.pinnedR);
  const reflex = pairInfo(nook(), 3);
  assert.equal(reflex.convex, false);
  assert.ok(Math.abs(reflex.minR - 256.07) < 0.6, `минимум ≈ 256.07, получено ${reflex.minR}`);
  assert.ok(Math.abs(reflex.legA - 150) < 0.01 && Math.abs(reflex.legB - 150) < 0.01, 'катеты скоса по 150');
});

test('CE-08: fitPairToRadius двигает вершины скоса по рёбрам', () => {
  const contour = { points: pentagon(), countertop: { overhang: 0, radii: { 2: 250, 3: 250 }, pairs: [[2, 3]] } };
  const fit = fitPairToRadius(contour, 2, 250);
  assert.equal(fit.ok, true, fit.reason);
  const info = pairInfo(fit.contour.points, 2);
  assert.ok(Math.abs(info.pinnedR - 250) < 0.5, `скос подогнан: закреплённый радиус стал 250, получено ${info.pinnedR}`);
  // Слишком большой радиус — скос не помещается на рёбрах.
  const big = fitPairToRadius(contour, 2, 500);
  assert.equal(big.ok, false);
  assert.match(big.reason, /не помещается/);
});

test('CE-09: пресеты дают валидные контуры для движка', () => {
  for (const [name, preset] of Object.entries(PRESETS)) {
    const project = { ...structuredClone(DEFAULT_PROJECT), contour: { points: preset() } };
    const r = calculate(project);
    assert.equal(r.valid, true, `${name}: ${r.warnings.map(w => w.message).join('; ')}`);
  }
});

test('CE-10: предпросмотр столешницы — свес и дуги своих радиусов', () => {
  const plain = countertopOutline({ points: rect() });
  assert.equal(plain.arcs.length, 0);
  assert.equal(Math.round(plain.poly[1].x), 800);
  const rounded = countertopOutline({ points: rect(), countertop: { overhang: 0, radii: { 0: 50 }, pairs: [] } });
  assert.equal(rounded.arcs.length, 1);
  assert.equal(rounded.arcs[0].radius, 50);
  const overhang = countertopOutline({ points: rect(), countertop: { overhang: 15, radii: {}, pairs: [] } });
  assert.equal(Math.round(overhang.poly[1].x), 815, 'свес 15 наружу по каждой стороне');
  // Пара скругляется одной дугой.
  const pair = countertopOutline({ points: nook(), countertop: { overhang: 0, radii: { 3: 300, 4: 300 }, pairs: [[3, 4]] } });
  assert.equal(pair.arcs.length, 1, 'две вершины пары — одна дуга');
  assert.equal(pair.arcs[0].radius, 300);
});

test('CE-11: контур короче трёх вершин не удаляется', () => {
  const r = deleteVertex({ points: rect().slice(0, 3), countertop: {} }, 0);
  assert.equal(r.ok, false);
});

// ── Двери (этап 3) ─────────────────────────────────────────────────────────────
const rectContour = (extra = {}) => ({ points: rect(), countertop: { overhang: 0, radii: {}, pairs: [] }, frontEdges: [], openEdges: [], doors: [], partitions: [], shelves: [], ...extra });

test('CE-12: placeDoor — клик ставит дверь по центру, зажим в границы ребра', () => {
  const mid = placeDoor(rectContour(), 0, 400);
  assert.equal(mid.ok, true, mid.reason);
  assert.deepEqual(mid.contour.doors, [{ edge: 0, start: 200, end: 600, hinge: 'left' }], '400 мм по умолчанию, центр в клике');
  assert.equal(mid.index, 0);
  // Клик у края: диапазон зажимается в ребро, не вылезая за него.
  const near = placeDoor(rectContour(), 0, 100);
  assert.equal(near.ok, true);
  assert.deepEqual([near.contour.doors[0].start, near.contour.doors[0].end], [0, 300]);
  // Открытое ребро — дверей нет.
  const open = placeDoor({ ...rectContour(), openEdges: [0] }, 0, 400);
  assert.equal(open.ok, false);
  assert.match(open.reason, /открытым/);
  // Короткое ребро — минимальной двери не хватает (80 < 100).
  const tiny = placeDoor({ points: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 400 }, { x: 0, y: 400 }], doors: [] }, 0, 40);
  assert.equal(tiny.ok, false);
  assert.match(tiny.reason, /минимальную/);
});

test('CE-13: placeDoor прижимается к соседней двери, а при нехватке места отказывает', () => {
  const base = { ...rectContour(), doors: [{ edge: 0, start: 0, end: 400, hinge: 'left' }] };
  // Клик справа от занятой зоны: дверь прижата к соседке.
  const right = placeDoor(base, 0, 600);
  assert.equal(right.ok, true, right.reason);
  assert.deepEqual([right.contour.doors[1].start, right.contour.doors[1].end], [400, 800]);
  // Клик внутрь существующей двери — свободного места нет.
  const stuck = placeDoor(base, 0, 200);
  assert.equal(stuck.ok, false);
  assert.match(stuck.reason, /свободного участка/);
});

test('CE-14: resizeDoor и moveDoor держат границы, соседей и ширину', () => {
  const base = { ...rectContour(), doors: [{ edge: 0, start: 200, end: 600, hinge: 'left' }] };
  const wider = resizeDoor(base, 0, 'end', 900);
  assert.equal(wider.ok, true);
  assert.equal(wider.contour.doors[0].end, 800, 'конец зажат длиной ребра');
  const shrinkStart = resizeDoor(base, 0, 'start', 590);
  assert.equal(shrinkStart.contour.doors[0].start, 500, `минимальная ширина разметки ${DOOR_MIN} мм`);
  // Соседи: дверь B не пролезает за дверь A и за конец ребра.
  const pair = { ...rectContour(), doors: [{ edge: 0, start: 0, end: 400, hinge: 'left' }, { edge: 0, start: 450, end: 800, hinge: 'left' }] };
  const moved = moveDoor(pair, 1, 50);
  assert.equal(moved.ok, true);
  assert.deepEqual([moved.contour.doors[1].start, moved.contour.doors[1].end], [400, 750], 'прижата к концу соседки, ширина сохранена');
  const toEnd = moveDoor(pair, 1, 950);
  assert.deepEqual([toEnd.contour.doors[1].start, toEnd.contour.doors[1].end], [450, 800], 'конец зажат ребром 800 мм');
  const rm = removeDoor(pair, 0);
  assert.deepEqual(rm.contour.doors, [{ edge: 0, start: 450, end: 800, hinge: 'left' }]);
  const hinge = setDoorHinge(pair, 1, 'right');
  assert.equal(hinge.contour.doors[1].hinge, 'right');
  const nope = resizeDoor(base, 7, 'end', 100);
  assert.equal(nope.ok, false, 'несуществующая дверь отклоняется');
});

test('CE-15: doorZones режет ребро на дверь и неподвижные панели', () => {
  const zones = doorZones({ ...rectContour(), doors: [{ edge: 0, start: 200, end: 600, hinge: 'left' }] }, 0);
  assert.deepEqual(zones, [
    { s0: 0, s1: 200, door: false },
    { s0: 200, s1: 600, door: true, doorIndex: 0 },
    { s0: 600, s1: 800, door: false }
  ]);
  const full = doorZones({ ...rectContour(), doors: [{ edge: 0, start: 0, end: 800, hinge: 'left' }] }, 0);
  assert.equal(full.length, 1);
  assert.equal(full[0].door, true);
  // Индекс двери — позиция в общем списке, а не в отфильтрованной выборке по ребру.
  const two = doorZones({ ...rectContour(), doors: [{ edge: 1, start: 100, end: 300 }, { edge: 0, start: 200, end: 600 }] }, 0);
  assert.equal(two.find(z => z.door).doorIndex, 1);
});

test('CE-16: двери из редактора доходят до движка — полотно и петли в сборке', () => {
  const placed = placeDoor(rectContour(), 0, 400);
  const hinge = setDoorHinge(placed.contour, 0, 'right');
  hinge.contour.frontPanels = true; // неподвижные панели фасада включены: проверяем доборку полотна панелями
  const r = calculate({ ...structuredClone(DEFAULT_PROJECT), parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), doorMount: 'inset' }, contour: hinge.contour });
  assert.equal(r.valid, true, r.warnings.map(w => w.message).join('; '));
  const door = r.parts.find(p => p.name === 'Дверь');
  assert.deepEqual([door.length, door.thickness], [392, 16], 'полотно 396 в сборке, в раскрой минус кромка 2·E');
  assert.ok(r.parts.some(p => p.name === 'Панель фасада (неподвижная)'), 'остальное ребро — неподвижная панель');
  const inst = r.assembly.instances.find(i => i.name === 'Дверь');
  assert.equal(inst.hinge, 'right', 'петля проходит в данные сборки');
  assert.ok(r.trace.some(t => t.id === 'RC-005'), 'правило дверей отражено в трассировке');
});
