import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, DEFAULT_PROJECT } from '../src/engine.js';
import { VIEW_NAMES, VIEW_PRESETS, buildScene, cameraPosition, fitDistance, frameOf } from '../src/viewer.js';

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
      assert.equal(band.size[edge.axis], Math.min(E, inst.size[edge.axis]), band.side);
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
