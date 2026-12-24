import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, DEFAULT_PROJECT } from '../src/engine.js';
import { VIEW_NAMES, VIEW_PRESETS, buildScene, cameraPosition, fitDistance, frameOf, rotateAroundY } from '../src/viewer.js';

const project = (overrides = {}, template = DEFAULT_PROJECT.template) => ({
  ...structuredClone(DEFAULT_PROJECT),
  template,
  parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides }
});
const panels = scene => scene.items.filter(i => i.kind === 'panel');
const bands = scene => scene.items.filter(i => i.kind === 'edge');

test('VS-01: на каждый экземпляр сборки приходится ровно одна панель', () => {
  for (const overrides of [{}, { doors: 2 }, { shelfCount: 1, shelfRemovable: true }]) {
    const r = calculate(project(overrides));
    const scene = buildScene(r, { showEdgeBand: false });
    assert.equal(panels(scene).length, r.assembly.instances.length);
    for (const inst of r.assembly.instances) {
      const item = panels(scene).find(p => p.instanceId === inst.id);
      assert.deepEqual(item.size, inst.size);
      assert.deepEqual(item.position, inst.position);
    }
  }
});

test('VS-02: полосы кромки появляются только на открытых торцах', () => {
  const r = calculate(project({ doors: 1, shelfCount: 1 }));
  const scene = buildScene(r, { showEdgeBand: true });
  const expected = r.parts.reduce((sum, p) => sum + p.edges.filter(e => e.banded).length, 0);
  assert.equal(bands(scene).length, expected);
  assert.equal(buildScene(r, { showEdgeBand: false }).items.length, r.assembly.instances.length);
});

test('VS-03: полоса кромки лежит внутри объёма детали и равна толщине кромки', () => {
  for (const overrides of [{}, { doors: 2, shelfCount: 1, shelfRemovable: true }, { edgeThickness: 5 }]) {
    const r = calculate(project(overrides));
    const E = r.rules.edgeThickness;
    const scene = buildScene(r, { showEdgeBand: true });
    for (const band of bands(scene)) {
      const inst = r.assembly.instances.find(i => i.id === band.instanceId);
      const edge = r.parts.find(p => p.id === band.partId).edges.find(e => e.side === band.side);
      assert.equal(band.size[edge.axis], Math.min(Math.max(E, 6), inst.size[edge.axis]), band.side + ' (полоса утолщена для читаемости)');
      for (const axis of ['x', 'y', 'z']) {
        const lo = band.position[axis] - band.size[axis] / 2;
        const hi = band.position[axis] + band.size[axis] / 2;
        assert.ok(lo >= inst.position[axis] - inst.size[axis] / 2 - 1e-9, `${band.side} ${axis}`);
        assert.ok(hi <= inst.position[axis] + inst.size[axis] / 2 + 1e-9, `${band.side} ${axis}`);
      }
    }
  }
});

test('VS-04: некорректный расчёт не даёт геометрии', () => {
  for (const r of [calculate(project({ width: 0 })), calculate(project({}, 'reception'))]) {
    assert.equal(buildScene(r, { showEdgeBand: true }).items.length, 0);
  }
});

test('VS-05: кадр берёт центр по высоте и радиус по наибольшему габариту', () => {
  const frame = frameOf(calculate(project({ width: 800, height: 700, depth: 450 })));
  assert.deepEqual(frame.target, { x: 0, y: 350, z: 0 });
  assert.equal(frame.radius, 400);
  assert.deepEqual(frameOf(null).target, { x: 0, y: 0, z: 0 });
});

test('VS-06: каждый вид камеры смотрит на изделие со своей стороны', () => {
  const frame = frameOf(calculate(project()));
  const front = cameraPosition('front', frame, { aspect: 1.6 });
  assert.ok(front.position.z > frame.target.z, 'вид спереди — камера со стороны +Z');
  assert.ok(Math.abs(front.position.x) < 1e-9 && Math.abs(front.position.y - frame.target.y) < 1e-9);

  const side = cameraPosition('side', frame, { aspect: 1.6 });
  assert.ok(side.position.x > frame.target.x, 'вид сбоку — камера со стороны +X');
  assert.ok(Math.abs(side.position.z) < 1e-9);

  const top = cameraPosition('top', frame, { aspect: 1.6 });
  assert.ok(top.position.y > frame.target.y, 'вид сверху — камера выше изделия');
  assert.ok(top.position.y - frame.target.y > frame.radius, 'камера действительно над моделью');

  const iso = cameraPosition('iso', frame, { aspect: 1.6 });
  for (const axis of ['x', 'y', 'z']) assert.ok(iso.position[axis] > frame.target[axis], `изометрия ${axis}`);
});

test('VS-07: изометрия отличается от ортогональных видов и все пресеты заданы', () => {
  assert.deepEqual(VIEW_NAMES, ['iso', 'front', 'side', 'top']);
  const frame = frameOf(calculate(project()));
  const shots = VIEW_NAMES.map(v => cameraPosition(v, frame, { aspect: 1.6 }).position);
  for (let i = 0; i < shots.length; i++) {
    for (let j = i + 1; j < shots.length; j++) {
      const distance = Math.hypot(shots[i].x - shots[j].x, shots[i].y - shots[j].y, shots[i].z - shots[j].z);
      assert.ok(distance > frame.radius * 0.1, `${VIEW_NAMES[i]} и ${VIEW_NAMES[j]} не должны совпадать`);
    }
  }
  for (const name of VIEW_NAMES) assert.ok(VIEW_PRESETS[name].label);
});

test('VS-08: неизвестный вид откатывается к изометрии, а не ломает камеру', () => {
  const frame = frameOf(calculate(project()));
  assert.deepEqual(cameraPosition('нет-такого', frame, { aspect: 1.6 }), cameraPosition('iso', frame, { aspect: 1.6 }));
});

test('VS-09: расстояние камеры вмещает изделие и реагирует на масштаб', () => {
  const frame = frameOf(calculate(project({ width: 2000, height: 900, depth: 600 })));
  const base = cameraPosition('front', frame, { fov: 35, aspect: 1.6 });
  assert.ok(base.distance > frame.radius, 'камера должна отойти дальше радиуса изделия');
  const zoomed = cameraPosition('front', frame, { fov: 35, aspect: 1.6, scale: 0.5 });
  assert.ok(Math.abs(zoomed.distance - base.distance * 0.5) < 1e-9);
  assert.equal(Math.hypot(
    base.position.x - frame.target.x,
    base.position.y - frame.target.y,
    base.position.z - frame.target.z
  ), base.distance);
});

test('VS-10: свободное вращение меняет положение камеры вокруг цели', () => {
  const frame = frameOf(calculate(project()));
  const a = cameraPosition('iso', frame, { theta: 0, phi: Math.PI / 2, aspect: 1.6 });
  const b = cameraPosition('iso', frame, { theta: Math.PI / 2, phi: Math.PI / 2, aspect: 1.6 });
  assert.ok(a.position.z > a.position.x, 'при theta=0 камера со стороны +Z');
  assert.ok(b.position.x > b.position.z, 'при theta=90° камера со стороны +X');
  for (const shot of [a, b]) {
    assert.equal(Math.hypot(
      shot.position.x - frame.target.x,
      shot.position.y - frame.target.y,
      shot.position.z - frame.target.z
    ), shot.distance);
  }
  assert.equal(fitDistance(frame, 35, 0.1), fitDistance(frame, 35, 0.2), 'очень узкий viewport не должен уводить камеру в бесконечность');
});

test('VS-11: полосы кромки не рисуются на материале, который не кромится', () => {
  // Оргалит кромкой не закрывают — полос на нём быть не должно, хотя торцы открыты.
  const hardboard = calculate(project({ backPanel: 'hardboard' }));
  const scene = buildScene(hardboard, { showEdgeBand: true });
  assert.ok(partById(hardboard, 'back').edges.some(e => !e.closed), 'торцы стенки открыты');
  assert.equal(bands(scene).filter(b => b.partId === 'back').length, 0);
  // Задняя стенка из ЛДСП кромится — полосы появляются.
  const body = buildScene(calculate(project({ backPanel: 'body' })), { showEdgeBand: true });
  assert.equal(bands(body).filter(b => b.partId === 'back').length, 3);
});

const partById = (result, id) => result.parts.find(p => p.id === id);

// ── Контурный режим: повороты, полигональные детали, разметка дверей ──────────

const contourProject = (contour, params = {}) => ({
  ...structuredClone(DEFAULT_PROJECT),
  template: 'cabinet-base',
  parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...params },
  contour
});
const rect = (w = 800, d = 450) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }];
const byKind = (scene, kind) => scene.items.filter(i => i.kind === kind);

test('VS-12: сцена контурного корпуса — повёрнутые панели и полигональные детали', () => {
  const r = calculate(contourProject({ points: rect(), frontPanels: true, doorMount: 'inset', doors: [{ edge: 2, start: 200, end: 600 }] }));
  const scene = buildScene(r, { showEdgeBand: true });
  const polys = byKind(scene, 'polygon');
  assert.equal(polys.length, 3, 'дно, столешница и цоколь — полигональные детали');
  for (const p of polys) {
    assert.ok(p.polygon.length >= 4, 'контур передан в сцену');
    assert.equal(p.rotationY, 0, 'полигоны не повёрнуты');
  }
  const panels = byKind(scene, 'panel');
  assert.equal(panels.length, r.assembly.instances.length - polys.length, 'остальные экземпляры — панели (включая дверь)');
  assert.ok(panels.some(p => Math.abs(p.rotationY) > 1e-9), 'панели боков повёрнуты');
  assert.ok(panels.every(p => typeof p.rotationY === 'number'), 'поворот задан у всех панелей');
  // Полосы кромки: дверь (4 открытых торца) + по одной у неподвижных панелей фасада
  // рядом с дверью (торец у зазора открыт) + по одной на заднем торце каждой боковины
  // (задняя зона открыта — стенка выключена) + по 4 отрезка на каждую полигональную
  // деталь (кромка по периметру дна, цоколя и столешницы).
  const bands = byKind(scene, 'edge');
  const panelBands = bands.filter(b => b.side !== 'perimeter');
  const polyBands = bands.filter(b => b.side === 'perimeter');
  assert.equal(panelBands.length, 10, '4 торца двери + по 2 вертикальных торца накладных фиксированных фасадов + задний торец каждой боковины; верх фасада закрыт столешницей');
  assert.equal(polyBands.length, 12, 'по 4 отрезка на каждый из трёх полигонов');
  const doorPartId = r.parts.find(p => p.name === 'Дверь').id;
  assert.equal(panelBands.filter(b => b.partId === doorPartId).length, 4, 'дверь — 4 полосы');
  for (const b of panelBands) {
    const inst = r.assembly.instances.find(i => i.id === b.instanceId);
    assert.ok(Math.abs(b.rotationY - (inst.rotation?.y ?? 0)) < 1e-12, 'полоса повёрнута вместе со своей панелью');
  }
});

test('VS-13: полоса кромки повёрнутой панели лежит в локальных пределах детали', () => {
  const r = calculate(contourProject({ points: rect(), frontPanels: true, doorMount: 'inset', doors: [{ edge: 2, start: 200, end: 600 }] }));
  const scene = buildScene(r, { showEdgeBand: true });
  const E = r.rules.edgeThickness;
  for (const band of byKind(scene, 'edge')) {
    if (band.side === 'perimeter') continue; // у полигонов своя геометрия полос (вдоль отрезков контура)
    const inst = r.assembly.instances.find(i => i.id === band.instanceId);
    const edge = r.parts.find(p => p.id === band.partId).edges.find(e => e.side === band.side);
    assert.equal(band.size[edge.axis], Math.min(Math.max(E, 6), inst.size[edge.axis]), 'полоса утолщена для читаемости (не уже 6 мм)');
    // Сдвиг полосы относительно центра переводим в локальные оси детали обратным поворотом.
    const local = rotateAroundY({
      x: band.position.x - inst.position.x, y: band.position.y - inst.position.y, z: band.position.z - inst.position.z
    }, -(inst.rotation?.y ?? 0));
    for (const axis of ['x', 'y', 'z']) {
      assert.ok(Math.abs(local[axis]) <= inst.size[axis] / 2 + 1e-9, `${band.side} ${axis}`);
    }
  }
});

test('VS-14: разметка двери — дуга открывания радиусом с полотно на стороне петель', () => {
  const r = calculate(project({ doors: 1 })); // прямоугольная: поворота нет, петля слева
  const scene = buildScene(r, { showEdgeBand: false, showDoorMarks: true });
  const marks = byKind(scene, 'doorMark');
  assert.equal(marks.length, 1);
  const inst = r.assembly.instances.find(i => i.partId === 'door');
  const w = inst.size.x;
  const hinge = { x: inst.position.x - w / 2, y: inst.position.y, z: inst.position.z };
  for (const pt of marks[0].points) {
    assert.ok(Math.abs(Math.hypot(pt.x - hinge.x, pt.y - hinge.y, pt.z - hinge.z) - w) < 1e-6, 'дуга радиусом с полотно');
  }
  assert.equal(marks[0].points.length, 13, '13 точек на четверть окружности');
  const open = marks[0].points.at(-1), closed = marks[0].points[0];
  assert.ok(open.z < closed.z, 'полотно выметается наружу корпуса (−Z)');
  assert.ok(Math.abs(open.x - hinge.x) < 1e-6, 'при 90° полотно стоит по нормали от петли');
  // Без опции разметки сцена не меняется — контракт для старых потребителей сохранён.
  assert.equal(byKind(buildScene(r), 'doorMark').length, 0);
  // Петли справа — дуга зеркалится на другой край полотна.
  const right = buildScene(calculate(contourProject({ points: rect(), doors: [{ edge: 2, start: 200, end: 600, hinge: 'right' }] })), { showDoorMarks: true });
  const mark = byKind(right, 'doorMark')[0];
  assert.equal(mark.hinge, 'right');
  const dInst = right.items.find(i => i.kind === 'panel' && i.partId === mark.partId);
  const dw = dInst.size.x;
  const hingeWorld = rotateAroundY({ x: dw / 2, y: 0, z: 0 }, dInst.rotationY);
  for (const pt of mark.points) {
    assert.ok(Math.abs(Math.hypot(pt.x - (dInst.position.x + hingeWorld.x), pt.y - dInst.position.y, pt.z - (dInst.position.z + hingeWorld.z)) - dw) < 1e-6);
  }
});

test('VS-15: поворот вокруг вертикали — та же конвенция, что у панелей контура', () => {
  const q = Math.PI / 2;
  const a = rotateAroundY({ x: 1, y: 2, z: 0 }, q);
  assert.ok(Math.abs(a.x) < 1e-12 && Math.abs(a.y - 2) < 1e-12 && Math.abs(a.z + 1) < 1e-12);
  const b = rotateAroundY({ x: 0, y: 0, z: 1 }, q);
  assert.ok(Math.abs(b.x - 1) < 1e-12 && Math.abs(b.z) < 1e-12);
  const back = rotateAroundY(rotateAroundY({ x: 3, y: 4, z: 5 }, 0.7), -0.7);
  assert.ok(Math.abs(back.x - 3) < 1e-12 && Math.abs(back.z - 5) < 1e-12, 'обратный поворот возвращает точку');
});
