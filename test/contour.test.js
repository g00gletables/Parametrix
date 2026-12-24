import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, calculate, exportCsv } from '../src/engine.js';

// Контурный режим: внешний полигон → корпус. Прямоугольник здесь — частный случай,
// поэтому состав деталей отличается от старого режима (панели по рёбрам, без цоколя).
const contourProject = (contour, params = {}) => ({
  ...structuredClone(DEFAULT_PROJECT),
  template: 'cabinet-base',
  parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...params },
  contour
});

// Прямоугольник 800×450, обход против часовой: y растёт «вперёд» (к фронту).
const rect = (w = 800, d = 450) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }];

const instById = (r, id) => r.assembly.instances.find(i => i.id === id);

test('CT-01: прямоугольный контур даёт корпус без фасадов — дно, крышку, боковины', () => {
  const r = calculate(contourProject({ points: rect() }));
  assert.equal(r.valid, true);
  assert.equal(r.template, 'cabinet-base');
  // По умолчанию фасадов нет: задняя и фасадная зоны открыты, стоят только боковины (×2).
  // Их торцы у проёмов видны и кромятся с двух сторон — в раскрой 446.
  const panels = r.parts.filter(p => p.id.startsWith('panel'));
  assert.equal(panels.length, 1);
  assert.deepEqual(panels.map(p => [p.length, p.width, p.thickness, p.quantity]), [[446, 652, 16, 2]]);
  assert.ok(!r.parts.some(p => p.name.includes('фасада')), 'фасадных панелей нет');
  assert.ok(!r.parts.some(p => p.name.startsWith('Задняя')), 'задней стенки нет — она включается кнопкой');
  // Открытые зоны видны в предупреждениях, а не молча.
  assert.ok(r.warnings.some(w => w.code === 'BACK_OPEN'));
  assert.ok(r.warnings.some(w => w.code === 'FACADE_OPEN'));
  // Высота панели: H − столешница − зазор − дно = 700 − 16 − 16 − 16 = 652, кромки нет:
  // верх/низ закрыты полигонами, торцы на вершинах — стыки.
  const bottom = r.parts.find(p => p.id === 'bottom');
  assert.deepEqual([bottom.length, bottom.width, bottom.thickness], [796, 446, 16]);
  const top = r.parts.find(p => p.id === 'countertop');
  assert.deepEqual([top.length, top.width, top.thickness], [796, 446, 16]);
  assert.equal(top.name, 'Крышка', 'без данных столешницы это плоская крышка');
  // Габариты: контур задаёт план, высота — параметр.
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 });
});

test('CT-02: боковины контура повёрнуты по своим рёбрам, AABB сходится', () => {
  const r = calculate(contourProject({ points: rect() }));
  const right = instById(r, 'panel-1'); // ребро 1: (800,0)→(800,450) — правая боковина
  assert.ok(Math.abs(right.rotation.y + Math.PI / 2) < 1e-9, 'поворот −90° для ребра вдоль +y');
  assert.deepEqual([right.position.x, right.position.z], [392, 0]);
  assert.deepEqual([right.size.x, right.size.y, right.size.z], [450, 652, 16]);
  // AABB восстанавливается из position/size/rotation: толщина вдоль X, длина вдоль Z.
  const c = Math.abs(Math.cos(right.rotation.y)), s = Math.abs(Math.sin(right.rotation.y));
  const hx = (right.size.x * c + right.size.z * s) / 2;
  const hz = (right.size.x * s + right.size.z * c) / 2;
  assert.ok(Math.abs((right.position.x + hx) - 400) < 1e-9, 'наружная грань панели на линии ребра x=400');
  assert.ok(Math.abs((right.position.z + hz) - 225) < 1e-9);
  const left = instById(r, 'panel-2'); // ребро 3 — левая боковина, зеркальный поворот
  assert.ok(Math.abs(left.rotation.y - Math.PI / 2) < 1e-9);
  assert.deepEqual([left.position.x, left.position.z], [-392, 0]);
  // Общий габарит по деталям: контур плюс цоколь, закрывший зазор от пола (0…700).
  assert.deepEqual(r.overall, { width: 800, height: 700, depth: 450 });
});

test('CT-03: кромка контурного корпуса — открытые торцы по схеме стыковки', () => {
  const r = calculate(contourProject({ points: rect() }));
  const bottom = r.parts.find(p => p.id === 'bottom');
  assert.deepEqual(bottom.edge, ['perimeter'], 'дно — полигон, кромка по периметру');
  const top = r.parts.find(p => p.id === 'countertop');
  assert.deepEqual(top.edge, ['perimeter']);
  for (const p of r.parts.filter(x => x.id.startsWith('panel'))) {
    assert.deepEqual(p.edge, ['left', 'right'], 'торцы у проёмов открыты и кромятся, верх/низ закрыты полигонами');
  }
  // CSV не должен падать на полигонных деталях.
  const csv = exportCsv(r);
  assert.ok(csv.includes('Дно'));
  assert.ok(csv.includes('полигональная деталь'));
});

test('CT-04: двери на фронтальном ребре — полотно и неподвижные панели', () => {
  const r = calculate(contourProject({
    points: rect(),
    frontPanels: true,
    doors: [{ edge: 2, start: 200, end: 600 }]
  }, { doorMount: 'inset' }));
  assert.equal(r.valid, true);
  const door = r.parts.find(p => p.name === 'Дверь');
  // Полотно в сборке: 400 − 2·2 мм зазора, высота: 652 − 2·2 мм; в раскрой — ещё минус кромка
  // 2 мм по всем четырём открытым торцам (R-010).
  assert.deepEqual([door.length, door.width, door.thickness], [392, 644, 16]);
  assert.deepEqual(door.edge, ['left', 'right', 'top', 'bottom'], 'зазоры по контуру — все торцы открыты');
  // Неподвижные панели фронта по бокам двери: в сборке по 200 мм, в раскрой минус кромка
  // двух открытых вертикальных торцов — по 196 мм (фасад накладной, не между боковинами).
  const strips = r.parts.filter(p => p.name === 'Панель фасада (неподвижная)');
  assert.equal(strips.length, 2);
  assert.deepEqual(strips.map(p => p.length).sort((a, b) => a - b), [196, 196]);
  // Фасад накрывает торец боковины снаружи; оба собственных вертикальных торца открыты.
  assert.deepEqual(strips.map(p => p.edge).sort(), [['left','right'], ['left','right']]);
  // Боковины зеркально кромятся по открытому заднему торцу — две позиции в раскрое
  // (у одной кромка слева, у другой справа), задняя зона открыта — стенка выключена.
  assert.equal(r.parts.filter(p => p.name === 'Панель корпуса').length, 2);
});

test('CT-05: полка с дверной зоной кромится по фронту и укорачивается на зазор', () => {
  const r = calculate(contourProject({
    points: rect(),
    frontPanels: true,
    doors: [{ edge: 2, start: 200, end: 600 }],
    shelves: [{ edge: 2, heights: [300] }]
  }, { doorMount: 'inset', backPanel: 'body', backPanelMount: 'inset' }));
  assert.equal(r.valid, true);
  const shelf = r.parts.find(p => p.name === 'Полка');
  // Глубина: 450 − 16 (накладной фасад) − 16 (вкладная дверь) − 2 (зазор) − 16 (стенка) − 2 (кромка).
  assert.deepEqual([shelf.length, shelf.width, shelf.thickness], [768, 398, 16]);
  assert.deepEqual(shelf.edge, ['front']);
});

test('CT-06: полка у вкладной стенки — задний торец прижат, кромки нет', () => {
  const r = calculate(contourProject({
    points: rect(),
    shelves: [{ edge: 0, heights: [300] }]
  }, { backPanel: 'body', backPanelMount: 'inset' }));
  assert.equal(r.valid, true);
  const shelf = r.parts.find(p => p.name === 'Полка');
  // Передний торец прижат к вкладной стенке (16 мм), задний выходит в фасадную зону без панелей:
  // глубина 450 − 16 − 0 = 434, в раскрой минус кромка открытого заднего торца.
  assert.deepEqual([shelf.length, shelf.width], [768, 432]);
  assert.deepEqual(shelf.edge, ['back'], 'открытый задний торец кромится');
});

test('CT-07: перегородка делит секцию на две, полки считаются для каждой', () => {
  const r = calculate(contourProject({
    points: rect(),
    partitions: [{ edge: 0, offset: 400 }],
    shelves: [{ edge: 0, heights: [250, 450] }]
  }));
  assert.equal(r.valid, true);
  const partition = r.parts.find(p => p.name === 'Перегородка');
  // Задняя зона открыта (стенка выключена), фасадная — без панелей: перегородка идёт
  // от линии заднего ребра до линии фронта, оба торца открыты и кромятся.
  assert.deepEqual([partition.length, partition.width], [446, 652]); // 450 − 2·2 кромки в раскрое
  assert.deepEqual(partition.edge, ['left', 'right']);
  // Каждая высота × каждая из двух секций = 4 полки одного размера. Полка у грани
  // перегородки впритык (без отступа), у боковины — впритык к её внутренней грани (16 мм).
  const shelves = r.parts.filter(p => p.name === 'Полка');
  assert.equal(shelves.length, 1);
  assert.equal(shelves[0].quantity, 4);
  assert.deepEqual([shelves[0].length, shelves[0].width], [376, 446]);
  const shelfInstances = r.assembly.instances.filter(i => i.name === 'Полка');
  assert.equal(shelfInstances.length, 4);
  // Центры полок по две стороны от перегородки (секции [16..392] и [408..784]).
  const xs = shelfInstances.map(i => Math.round(i.position.x)).sort((a, b) => a - b);
  assert.deepEqual(xs, [-196, -196, 196, 196]);
});

test('CT-08: Г-образная — 6 рёбер, вогнутая вершина, полигонное дно', () => {
  const r = calculate(contourProject({
    points: [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 450 }, { x: 0, y: 450 }]
  }));
  assert.equal(r.valid, true);
  assert.equal(r.contour.edges, 6);
  // Угловая Г-тумба: рёбра у вогнутого угла — фронт (двери), длинные рёбра вдоль стен —
  // задние, боковины стоят только в торцах буквы Г (самые концы, узкие места):
  // ребро 1 (x=800) и ребро 4 (y=450) по 300 мм — итого 4 элемента + цоколь, как на обычной.
  const sidePanels = r.parts.filter(p => p.id.startsWith('panel'));
  assert.equal(sidePanels.length, 1, 'две одинаковые боковины сгруппированы');
  assert.equal(sidePanels[0].quantity, 2);
  // Торцы боковин у проёмов кромятся: 300−4.
  assert.deepEqual(sidePanels.map(p => p.length), [296]);
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 });
  const bottom = r.parts.find(p => p.id === 'bottom');
  assert.ok(bottom.polygon.length >= 6, 'дно — полигональная деталь по контуру');
  // Стартовый скелет не даёт предупреждений (только инфо о проёмах).
  assert.ok(r.warnings.every(w => w.level === 'info'), 'проёмы — инфо, не предупреждения');
});

test('CT-09: скруглённый угол без свеса — автоскос «2 по 45» и дуга «как один»', () => {
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } }
  }));
  assert.equal(r.valid, true);
  // Скос по касательной к дуге: (2−√2)·50 ≈ 29.29 мм от вершины.
  assert.equal(r.contour.chamfers.length, 1);
  assert.ok(Math.abs(r.contour.chamfers[0].leg - 29.2893) < 0.06, 'округлено до 0.1 мм: 29.3');
  // Рёбер стало 5 (прямоугольник 4 + скос): диагональ скоса — каркасная панель под дугой,
  // боковины на своих рёбрах; заднее и фасадное рёбра без панелей — итого 3 позиции.
  assert.equal(r.parts.filter(p => p.id.startsWith('panel')).length, 3);
  // Диагональ скоса в сборке — leg·√2 ≈ 41.42 мм; в раскрой минус кромка открытого
  // торца у заднего ребра (там панели нет).
  const chamferInst = r.assembly.instances.find(p => Math.abs(p.size.x - 41.4214) < 0.01);
  assert.ok(chamferInst, 'панель скоса длиной leg·√2 ≈ 41.42 мм в сборке');
  const chamferPart = r.parts.find(p => p.id === chamferInst.partId);
  assert.ok(Math.abs(chamferPart.length - 39.4214) < 0.01, 'в раскрой 39.42: минус кромка открытого торца');
  // Столешница: одна дуга R50 на месте скошенной пары вершин.
  const top = r.parts.find(p => p.id === 'countertop');
  assert.equal(top.arcs.length, 1);
  assert.equal(top.arcs[0].radius, 50);
  assert.ok(Math.abs(top.arcs[0].length - 78.54) < 0.06, 'четверть окружности ≈ 78.54 мм');
  assert.deepEqual(top.edge, ['perimeter']);
  const perimeter = top.edges[0];
  assert.ok(perimeter.reason.includes('по дуге'), 'кромка по дуге помечена в обосновании');
});

test('CT-10: достаточный свес сохраняет острый угол корпуса', () => {
  // Свес ≥ R·(1−sin(β/2)) = 50·(1−sin 45°) ≈ 14.64 мм — скос не нужен.
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 15, radii: { 0: 50 } }
  }));
  assert.equal(r.valid, true);
  assert.equal(r.contour.chamfers.length, 0);
  assert.equal(r.parts.filter(p => p.id.startsWith('panel')).length, 1);
  assert.equal(r.parts.find(p => p.id === 'countertop').arcs.length, 1);
  // Столешница со свесом больше контура: 800+30 × 450+30.
  assert.deepEqual([r.parts.find(p => p.id === 'countertop').length, r.parts.find(p => p.id === 'countertop').width], [830 - 4, 480 - 4]);
});

test('CT-11: скос не помещается на коротких сторонах — ошибка', () => {
  const r = calculate(contourProject({
    points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 0, y: 100 }],
    countertop: { overhang: 0, radii: { 0: 200 } }
  }));
  assert.equal(r.valid, false);
  const err = r.warnings.find(w => w.code === 'CHAMFER_DOES_NOT_FIT');
  assert.ok(err, 'скос 117 мм не влезает в сторону 100 мм');
});

test('CT-12: скругление вогнутой вершины — галтель без автоскоса', () => {
  const r = calculate(contourProject({
    points: [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 450 }, { x: 0, y: 450 }],
    countertop: { overhang: 0, radii: { 3: 60 } }
  }));
  assert.equal(r.valid, true);
  assert.equal(r.contour.chamfers.length, 0, 'вогнутый угол спрятан, корпус не трогаем');
  assert.deepEqual(r.contour.rounded, [{ vertex: 3, radius: 60 }]);
  const top = r.parts.find(p => p.id === 'countertop');
  assert.equal(top.arcs.length, 1);
  assert.equal(top.arcs[0].radius, 60);
});

test('CT-13: высоты полок проверяются теми же правилами, что у прямой тумбы', () => {
  const low = calculate(contourProject({ points: rect(), shelves: [{ edge: 0, heights: [50] }] }));
  assert.equal(low.valid, false);
  assert.ok(low.warnings.some(w => w.code === 'SHELF_TOO_LOW'));
  const high = calculate(contourProject({ points: rect(), shelves: [{ edge: 0, heights: [600] }] }));
  assert.equal(high.valid, false);
  assert.ok(high.warnings.some(w => w.code === 'SHELF_TOO_HIGH'));
  const ok = calculate(contourProject({ points: rect(), shelves: [{ edge: 0, heights: [200, 450] }] }));
  assert.equal(ok.valid, true);
});

test('CT-14: пересекающиеся двери и дверь вне ребра — ошибки', () => {
  const overlap = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 100, end: 400 }, { edge: 2, start: 350, end: 700 }]
  }));
  assert.equal(overlap.valid, false);
  assert.ok(overlap.warnings.some(w => w.code === 'DOORS_OVERLAP'));
  const outside = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 700, end: 900 }]
  }));
  assert.equal(outside.valid, false);
  assert.ok(outside.warnings.some(w => w.code === 'DOOR_OUT_OF_EDGE'));
});

test('CT-15: открытая секция — панели нет, полка кромится по фронту, есть предупреждение', () => {
  const r = calculate(contourProject({
    points: rect(),
    openEdges: [2],
    shelves: [{ edge: 2, heights: [300] }]
  }));
  assert.equal(r.valid, true);
  assert.ok(r.warnings.some(w => w.code === 'OPEN_SECTION'));
  // На фронте панелей нет: остаётся одна позиция боковин (задняя зона тоже открыта).
  assert.equal(r.parts.filter(p => p.id.startsWith('panel')).length, 1);
  const shelf = r.parts.find(p => p.name === 'Полка');
  assert.deepEqual(shelf.edge, ['front', 'back'], 'оба торца полки открыты: фронт без панелей, зад без стенки');
  // В сборке глубина 450 (от линии фронта до линии заднего ребра), в раскрой минус кромка двух торцов.
  assert.deepEqual([shelf.length, shelf.width], [768, 446]);
});

test('CT-16: самопересечение контура и вырожденные данные отклоняются', () => {
  const bowtie = calculate(contourProject({
    points: [{ x: 0, y: 0 }, { x: 800, y: 450 }, { x: 800, y: 0 }, { x: 0, y: 450 }]
  }));
  assert.equal(bowtie.valid, false);
  assert.ok(bowtie.warnings.some(w => w.code === 'CONTOUR_INVALID'));
  const two = calculate(contourProject({ points: [{ x: 0, y: 0 }, { x: 800, y: 0 }] }));
  assert.equal(two.valid, false);
  assert.ok(two.warnings.some(w => w.code === 'CONTOUR_INVALID'));
});

test('CT-17: обход по часовой стрелке приводится к CCW автоматически', () => {
  const r = calculate(contourProject({
    points: [{ x: 0, y: 450 }, { x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 450 }]
  }));
  assert.equal(r.valid, true);
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 });
  assert.equal(r.parts.filter(p => p.id.startsWith('panel')).length, 1);
});

test('CT-18: прямая тумба без контура идёт старым путём (обратная совместимость)', () => {
  const r = calculate({ ...structuredClone(DEFAULT_PROJECT) });
  assert.equal(r.valid, true);
  assert.ok(r.parts.some(p => p.id === 'plinth'), 'в старом режиме есть цоколь');
  assert.ok(!('contour' in r) || !r.contour, 'старый результат без контурной сводки');
});

// Г-образная тумба с пользовательским скосом через внутренний угол: ноук (450,450)
// заполнен диагональю (600,450)–(450,600), катеты скоса по 150 мм.
const nookChamfer = () => [
  { x: 0, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 450 },
  { x: 600, y: 450 }, { x: 450, y: 600 }, { x: 450, y: 900 }, { x: 0, y: 900 }
];

test('CT-19: пара вершин вогнутого угла «как один» — галтель над диагональю', () => {
  const r = calculate(contourProject({
    points: nookChamfer(),
    frontPanels: true, // диагональ внутреннего угла — фасадная зона: панели включены, иначе проём
    countertop: { overhang: 0, radii: { 3: 300, 4: 300 }, pairs: [[3, 4]] }
  }));
  assert.equal(r.valid, true, r.warnings.map(w => w.message).join('; '));
  // Дуга одна на обе вершины, вогнутая (галтель): R300, четверть окружности.
  const top = r.parts.find(p => p.id === 'countertop');
  assert.equal(top.arcs.length, 1);
  assert.equal(top.arcs[0].radius, 300);
  assert.ok(Math.abs(top.arcs[0].length - 471.24) < 0.2, `длина дуги четверти ≈ 471.24, получено ${top.arcs[0].length}`);
  assert.deepEqual(r.contour.rounded, [{ vertex: 3, radius: 300, pairWith: 4 }]);
  // Диагональ скоса остаётся панелью корпуса под дугой: 150·√2 ≈ 212.13 мм.
  const diagonalInst = r.assembly.instances.find(i => i.edge === 3 && i.name.includes('Панель'));
  const diagonal = r.parts.find(p=>p.id===diagonalInst?.partId);
  assert.ok(diagonal?.footprint, 'панель диагонали с усовыми стыками присутствует');
  assert.ok(diagonal.edges.filter(e=>e.cutAngle).every(e=>Math.abs(e.cutAngle-22.5)<0.1));
});

test('CT-20: малый радиус пары не покрывает диагональ — ошибка с правилом 1.71', () => {
  const r = calculate(contourProject({
    points: nookChamfer(),
    countertop: { overhang: 0, radii: { 3: 200, 4: 200 }, pairs: [[3, 4]] }
  }));
  assert.equal(r.valid, false);
  const err = r.warnings.find(w => w.code === 'ROUNDING_DOES_NOT_FIT');
  assert.ok(err, 'диагональ видна из-под дуги R200');
  assert.match(err.message, /видна из-под столешницы/);
  // Минимальный радиус: R(√2−1) ≥ 75√2 → R ≥ 256.07 мм = 1.707 × катета 150.
  assert.match(err.message, /≈ 25[67] мм/);
  // Ровно минимальный радиус проходит.
  const ok = calculate(contourProject({
    points: nookChamfer(),
    countertop: { overhang: 0, radii: { 3: 256.1, 4: 256.1 }, pairs: [[3, 4]] }
  }));
  assert.equal(ok.valid, true, ok.warnings.map(w => w.message).join('; '));
});

test('CT-21: выпуклый скос с парой — радиус следует за геометрией скоса (сопряжение)', () => {
  // Пятиугольник со скосом угла (800,450): катеты по 200, симметрично. Радиус дуги
  // определяется расстоянием между вершинами пары: R ≈ 200 мм, касания строго в вершинах.
  const points = [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 250 }, { x: 600, y: 450 }, { x: 0, y: 450 }];
  const base = { points, countertop: { overhang: 0, radii: { 2: 200, 3: 200 }, pairs: [[2, 3]] } };
  const ok = calculate(contourProject(base));
  assert.equal(ok.valid, true, ok.warnings.map(w => w.message).join('; '));
  assert.equal(ok.parts.find(p => p.id === 'countertop').arcs.length, 1);
  assert.equal(ok.contour.chamfers.length, 0, 'парные вершины не автоскашиваются');
  // Подставленный «чужой» радиус подменяется закреплённым скосом — ошибок нет,
  // закругление считается только между вершинами пары, соседние углы не трогаются.
  const wrong = calculate(contourProject({ ...base, countertop: { overhang: 0, radii: { 2: 260, 3: 260 }, pairs: [[2, 3]] } }));
  assert.equal(wrong.valid, true, wrong.warnings.map(w => w.message).join('; '));
  const arc = wrong.parts.find(p => p.id === 'countertop').arcs[0];
  assert.ok(Math.abs(arc.radius - 200) < 1, `радиус дуги следует за скосом: ${arc.radius}`);
  assert.deepEqual(wrong.warnings.filter(w => w.level !== 'info'), [], 'предупреждений у пары не бывает');
});

test('CT-22: пары «как один» проверяются на соседство и уникальность', () => {
  const notAdjacent = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50, 2: 50 }, pairs: [[0, 2]] }
  }));
  assert.equal(notAdjacent.valid, false);
  assert.ok(notAdjacent.warnings.some(w => w.code === 'CONTOUR_INVALID' && /не соседние/.test(w.message)));
  const duplicated = calculate(contourProject({
    points: rect(),
    countertop: { radii: { 0: 50, 1: 50, 2: 50 }, pairs: [[0, 1], [1, 2]] }
  }));
  assert.equal(duplicated.valid, false);
  assert.ok(duplicated.warnings.some(w => w.code === 'CONTOUR_INVALID' && /две пары/.test(w.message)));
  const outOfRange = calculate(contourProject({
    points: rect(),
    countertop: { pairs: [[0, 9]] }
  }));
  assert.equal(outOfRange.valid, false);
  assert.ok(outOfRange.warnings.some(w => w.code === 'CONTOUR_INVALID' && /неверными индексами/.test(w.message)));
  // Пара без радиуса — инертные данные: расчёт идёт, дуги нет.
  const inert = calculate(contourProject({ points: rect(), countertop: { pairs: [[0, 1]] } }));
  assert.equal(inert.valid, true);
  assert.equal(inert.parts.find(p => p.id === 'countertop').arcs.length, 0);
});

test('CT-23: индексы рёбер данных отсчитываются по нарисованному контуру, не по каркасу', () => {
  // Автоскос вершины 0 добавляет диагональное ребро в каркас; перегородка и полки,
  // привязанные к «нарисованному» ребру 0 (нижняя стена), должны попасть на него,
  // а не съехать на диагональ скоса.
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } },
    frontEdges: [0],
    frontPanels: true,
    partitions: [{ edge: 0, offset: 400 }],
    shelves: [{ edge: 0, heights: [300, 450] }]
  }));
  assert.equal(r.valid, true, r.warnings.map(w => w.message).join('; '));
  // Перегородка перпендикулярна нижней стене: её длина — глубина секции 450 − 2T.
  const partition = r.parts.find(p => p.name === 'Перегородка');
  assert.deepEqual([partition.length, partition.width], [418, 652], 'перегородка: 450−2×16 под прилегающие фасады; оба торца закрыты ими без дверного зазора');
  // Полки: 2 высоты × 2 секции по нижней стене (секции разной длины — две позиции).
  const shelfParts = r.parts.filter(p => p.name === 'Полка');
  assert.equal(shelfParts.reduce((s, p) => s + p.quantity, 0), 4);
  // Сдвиг начала каркасного ребра учтён: перегородка на 400 мм от НАРИСОВАННОГО начала
  // (в центре стены). Первая секция короче — её левый край срезан автоскосом; полки
  // у граней перегородки впритык, у боковин — по внутренней грани панели.
  const shelfInst = r.assembly.instances.filter(i => i.name === 'Полка');
  const xs = [...new Set(shelfInst.map(i => Math.round(i.position.x)))].sort((a, b) => a - b);
  assert.deepEqual(xs, [-196, 196], 'фигурная полка заполняет клин у автоскоса; правая секция не меняется');
  // Фронтальность ребра 0 сохраняется: неподвижная панель фасада есть.
  assert.ok(r.parts.some(p => p.name === 'Панель фасада (неподвижная)'));
  // Диагональ скоса остаётся глухой панелью корпуса.
  const diagonal = r.assembly.instances.find(i=>i.edge===0 && i.name==='Панель корпуса');
  assert.ok(diagonal && Math.abs(diagonal.size.x-41.4214)<0.01, 'панель автоскоса на месте; открытый торец дополнительно компенсирован кромкой');
});

test('CT-24: дверь уже minDoorWidth отклоняется правилом, а не молча ставится', () => {
  // Полотно = диапазон − 2·doorInsetGap(2) = 396 мм — проходит.
  const ok = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 200, end: 600 }]
  }));
  assert.equal(ok.valid, true, ok.warnings.map(w => w.message).join('; '));
  // Полотно 96 мм < 100 мм — ошибка DOOR_TOO_NARROW.
  const narrow = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 200, end: 300 }]
  }));
  assert.equal(narrow.valid, false);
  assert.ok(narrow.warnings.some(w => w.code === 'DOOR_TOO_NARROW' && /минимального 100/.test(w.message)));
});

test('CT-25: петля двери и правило дверей в данных сборки', () => {
  const r = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 200, end: 600, hinge: 'right' }]
  }));
  assert.equal(r.valid, true);
  const door = r.assembly.instances.find(i => i.name === 'Дверь');
  assert.equal(door.hinge, 'right', 'сторона петель сохранена');
  assert.ok(r.trace.some(t => t.id === 'RC-005'), 'RC-005 в трассировке');
  assert.equal(r.contour.openEdges.length, 0);
});

test('CT-26: запилы торцов на стыках автоскоса — 45° у смежных панелей, у диагонали торцы квадратные', () => {
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } }
  }));
  assert.equal(r.valid, true);
  const bevels = r.parts.flatMap(p => p.edges.filter(e => e.cutAngle).map(e => ({ part: p.name, ...e })));
  // Из двух смежных панелей панель есть только у бокового ребра: её торец у диагонали
  // запилен под 45°. Второй запил был бы у панели заднего ребра — а она не стоит
  // (стенка выключена), запилать нечего.
  assert.equal(bevels.length, 1, 'запил на боковой панели у диагонали скоса');
  for (const b of bevels) {
    assert.equal(b.cutAngle, 45, 'прямой угол скосится под 45°');
    assert.equal(b.banded, false, 'запиленный торец закрыт — кромки нет');
    assert.ok(b.closedBy.join().includes('диагональная панель скоса'), 'в обосновании назван стык со скосом');
    assert.match(b.reason, /Запил торца 45°/);
  }
  assert.deepEqual(bevels.map(b => b.side), ['right'], 'запилен правый торец боковой панели');
  // У диагональной панели оба торца квадратные: смежные панели запилены под её торцы.
  const diag = r.parts.find(p => Math.abs(p.length - 39.4214) < 0.01);
  assert.ok(diag, 'панель скоса в спецификации (в раскрой минус кромка открытого торца)');
  assert.ok(diag.edges.every(e => !e.cutAngle), 'торцы диагонали прямые');
  const rc6 = r.trace.find(t => t.id === 'RC-006');
  assert.equal(rc6.applied, true);
  assert.match(rc6.result, /^1 /);
  // Без скосов запилов нет: правило не применяется.
  const plain = calculate(contourProject({ points: rect() }));
  assert.ok(plain.parts.every(p => p.edges.every(e => !e.cutAngle)), 'без автоскосов все торцы прямые');
  assert.equal(plain.trace.find(t => t.id === 'RC-006').applied, false);
});

test('CT-27: ведомость фурнитуры — 2 петли на дверь, сторона из разметки (RC-007)', () => {
  const noDoors = calculate(contourProject({ points: rect() }));
  assert.deepEqual(noDoors.hardware, [], 'без дверей фурнитуры нет');
  const one = calculate(contourProject({ points: rect(), doors: [{ edge: 2, start: 200, end: 600 }] }));
  assert.equal(one.hardware.length, 1);
  assert.equal(one.hardware[0].quantity, 2, 'по 2 петли на дверь');
  assert.match(one.hardware[0].note, /слева — 1/, 'петли по умолчанию слева');
  const both = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 100, end: 400, hinge: 'right' }, { edge: 2, start: 400, end: 700 }]
  }));
  assert.equal(both.hardware[0].quantity, 4);
  assert.match(both.hardware[0].note, /справа — 1/);
  assert.match(both.hardware[0].note, /слева — 1/, 'стороны сведены в примечании');
  assert.ok(both.trace.find(t => t.id === 'RC-007').applied);
});

test('CT-28: контур заготовки полигональной детали — чистовой контур минус кромка', () => {
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } }
  }));
  const bottom = r.parts.find(p => p.id === 'bottom');
  const c = bottom.cutContour;
  assert.ok(c, 'приложение контура построено');
  assert.ok(c.clean, 'заготовка = чистовой контур, смещённый внутрь на E');
  assert.deepEqual([c.blank.width, c.blank.depth], [796, 446], 'габарит заготовки = размер в раскрой');
  const xs = c.points.map(pt => pt.x), ys = c.points.map(pt => pt.y);
  assert.equal(Math.min(...xs), 0, 'координаты от левого нижнего угла заготовки');
  assert.equal(Math.min(...ys), 0);
  assert.ok(Math.abs(Math.max(...xs) - 796) < 0.06 && Math.abs(Math.max(...ys) - 446) < 0.06);
  // У обычного прямоугольника углы заготовки лежат в вершинах сетки координат:
  // смещение внутрь ровно на E.
  const plain = calculate(contourProject({ points: rect() })).parts.find(p => p.id === 'bottom').cutContour;
  assert.equal(plain.points.length, 4);
  assert.ok(plain.points.some(pt => Math.abs(pt.x) < 0.01 && Math.abs(pt.y) < 0.01), 'угол сместился внутрь ровно на E');
  // Дуга столешницы в заготовке уменьшается на толщину кромки.
  const top = r.parts.find(p => p.id === 'countertop');
  assert.equal(top.cutContour.arcs.length, 1);
  assert.equal(top.cutContour.arcs[0].radius, 48, 'выпуклая дуга R50 − E2 = 48');
  assert.ok(Math.abs(top.cutContour.arcs[0].length - 75.4) < 0.1, 'длина дуги пропорционально меньше');
  assert.match(top.cutContour.note, /смещён внутрь/);
});

test('CT-29: сводка кромки полигональной детали — прямые и дуги раздельно', () => {
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } }
  }));
  const top = r.parts.find(p => p.id === 'countertop');
  assert.match(top.edgeSummary, /по контуру: прямые [\d.]+ мм \+ 78\.5 мм по дуге/);
  // У скошенного корпуса дно теряет угол и получает диагональ: 2500 − 2·29.29 + 41.42.
  const bottom = r.parts.find(p => p.id === 'bottom');
  assert.equal(bottom.edgeSummary, 'по контуру: 2482.8 мм');
  const plainBottom = calculate(contourProject({ points: rect() })).parts.find(p => p.id === 'bottom');
  assert.equal(plainBottom.edgeSummary, 'по контуру: 2500 мм', 'без дуг — только прямой периметр');
  const panel = r.parts.find(p => p.name === 'Панель корпуса');
  assert.equal(panel.edgeSummary, null, 'у прямоугольных панелей сводки нет');
});

test('CT-30: CSV — приложение с контуром заготовки, кромка без машинных ключей', () => {
  const r = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 0, radii: { 0: 50 } }
  }));
  const csv = exportCsv(r);
  assert.ok(csv.includes('заготовка 796 × 446 мм'), 'приложение названо с габаритом заготовки');
  assert.ok(csv.includes('вершина 1'), 'координаты точек построчно');
  assert.ok(csv.includes('дуга 1'), 'дуги перечислены отдельно');
  assert.ok(csv.includes('R 48'), 'радиус дуги в заготовке');
  assert.ok(!csv.includes('"perimeter"'), 'кромка пишется человеческой сводкой, не ключом');
  // Прямоугольный расчёт не содержит приложения контуров.
  const plainCsv = exportCsv(calculate({ ...structuredClone(DEFAULT_PROJECT) }));
  assert.ok(!plainCsv.includes('заготовка'), 'в прямоугольном режиме полигональных деталей нет');
});

test('CT-30: подрезка стен под заднюю стенку/накладные двери — габарит и столешница не меняются', () => {
  // Главное правило: при свесе 0 стены подрезаются на выступ накладных деталей,
  // столешница остаётся в исходном размере, зад и перед заполнены вровень с контуром.
  const r = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 0, end: 400, hinge: 'left' }, { edge: 2, start: 400, end: 800, hinge: 'right' }]
  }, { backPanel: 'hardboard', doorMount: 'overlay', backPanelMount: 'overlay' }));
  assert.equal(r.valid, true, r.warnings.map(w => w.message).join('; '));
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 }, 'габарит тумбы не изменился');
  assert.deepEqual(r.overall, { width: 800, height: 700, depth: 450 }, 'общий размер с учётом выступов тот же');
  const top = r.parts.find(p => p.id === 'countertop');
  assert.deepEqual([top.length, top.width], [796, 446], 'столешница того же размера (800×450 минус кромка)');
  const bottom = r.parts.find(p => p.id === 'bottom');
  assert.deepEqual([bottom.length, bottom.width], [796, 425], 'дно: глубина 450−5−16−2, кромка 2 только спереди (задний торец закрыт стенкой)');
  // Задняя стенка и двери заполняют полосы вровень с нарисованным контуром.
  const back = r.assembly.instances.find(i => i.name.startsWith('Задняя стенка'));
  assert.ok(Math.abs((back.position.z - back.size.z / 2) + 225) < 0.01, 'задняя стенка заканчивается ровно на контуре');
  const door = r.assembly.instances.find(i => i.name === 'Дверь');
  assert.ok(Math.abs((door.position.z + door.size.z / 2) - 225) < 0.01, 'дверь заканчивается ровно на контуре');
  // При свесе ≥ толщины подрезки нет: стены остаются полной глубины.
  const r2 = calculate(contourProject({
    points: rect(),
    countertop: { overhang: 30, radii: {}, pairs: [] },
    doors: [{ edge: 2, start: 0, end: 400, hinge: 'left' }, { edge: 2, start: 400, end: 800, hinge: 'right' }]
  }, { backPanel: 'hardboard', doorMount: 'overlay', backPanelMount: 'overlay' }));
  assert.equal(r2.parts.find(p => p.id === 'bottom').width, 448, 'свес покрывает выступ — дно полной глубины; задний торец закрыт стенкой и не кромится');
});

test('CT-31: петли по высоте полотна (мебельный стандарт)', () => {
  // Высокая колонна: полотно ~1500 мм → 3 петли; у обычной тумбы ~650 мм → 2.
  const tall = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 0, end: 400, hinge: 'left' }]
  }, { height: 1600 }));
  const hingeNote = tall.hardware.find(h => h.id === 'hinges');
  assert.equal(hingeNote.quantity, 3, 'полотно до 1600 мм — 3 петли');
  const low = calculate(contourProject({
    points: rect(),
    doors: [{ edge: 2, start: 0, end: 400, hinge: 'left' }]
  }));
  assert.equal(low.hardware.find(h => h.id === 'hinges').quantity, 2, 'полотно до 900 мм — 2 петли');
});
