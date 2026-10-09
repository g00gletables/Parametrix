import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, calculate } from '../src/engine.js';

const project = () => structuredClone(DEFAULT_PROJECT);

test('AT-01: базовая тумба', () => {
  const p = project();
  const r = calculate(p);
  assert.equal(r.valid, true);
  assert.equal(r.parts.find(x => x.id === 'side-left').length, 684);
  assert.equal(r.parts.find(x => x.id === 'top').length, 768);
});

test('AT-02: толщина материала влияет на внутреннюю ширину', () => {
  const p = project(); p.parameters.thickness = 18;
  const r = calculate(p);
  assert.equal(r.parts.find(x => x.id === 'top').length, 764);
  assert.equal(r.parts.find(x => x.id === 'side-left').length, 684);
});

test('AT-03: нулевой зазор допустим', () => {
  const p = project(); p.parameters.floorGap = 0;
  const r = calculate(p);
  assert.equal(r.valid, true);
  assert.equal(r.parts.find(x => x.id === 'side-left').length, 700);
});

test('AT-04: отрицательная ширина блокирует расчёт', () => {
  const p = project(); p.parameters.width = -1;
  const r = calculate(p);
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
});

test('AT-08: полка добавляется как отдельный компонент', () => {
  const p = project(); p.parameters.shelf = true;
  const r = calculate(p);
  assert.equal(r.parts.some(x => x.id === 'shelf'), true);
});


test('AT-09: сборочная модель содержит экземпляры и единую систему координат', () => {
  const r = calculate(project());
  assert.equal(r.valid, true);
  assert.deepEqual(r.assembly.coordinateSystem, {
    units: 'mm',
    axes: { x: 'width', y: 'height', z: 'depth' },
    positionReference: 'center'
  });
  assert.equal(r.assembly.instances.length, 4);
  const byId = id => r.assembly.instances.find(item => item.id === id);
  assert.deepEqual(byId('side-left-1').size, { x: 16, y: 684, z: 450 });
  assert.deepEqual(byId('side-left-1').position, { x: -392, y: 358, z: 0 });
  assert.deepEqual(byId('side-right-1').position, { x: 392, y: 358, z: 0 });
  assert.deepEqual(byId('top-1').size, { x: 768, y: 16, z: 450 });
  assert.deepEqual(byId('top-1').position, { x: 0, y: 692, z: 0 });
  assert.deepEqual(byId('bottom-1').position, { x: 0, y: 24, z: 0 });
});

test('AT-10: двери представлены отдельными экземплярами сборки', () => {
  const p = project();
  p.parameters.doors = 2;
  const r = calculate(p);
  assert.equal(r.valid, true);
  const doors = r.assembly.instances.filter(item => item.partId === 'door');
  assert.equal(doors.length, 2);
  assert.deepEqual(doors[0].size, { x: 381, y: 680, z: 16 });
  assert.equal(doors[0].position.x, -191.5);
  assert.equal(doors[1].position.x, 191.5);
  assert.equal(doors[0].position.y, 358);
  assert.equal(doors[0].position.z, 233);
});

test('AT-11: сборочная модель включает полку и не создаёт её без параметра', () => {
  const p = project();
  assert.equal(calculate(p).assembly.instances.some(item => item.partId === 'shelf'), false);
  p.parameters.shelf = true;
  const r = calculate(p);
  const shelf = r.assembly.instances.find(item => item.partId === 'shelf');
  assert.ok(shelf);
  assert.deepEqual(shelf.size, { x: 768, y: 16, z: 448 });
  assert.equal(shelf.position.y, 358);
  assert.equal(shelf.position.z, -1);
});

test('AT-12: нулевой напольный зазор сохраняется и в сборочной геометрии', () => {
  const p = project();
  p.parameters.floorGap = 0;
  const r = calculate(p);
  assert.equal(r.valid, true);
  assert.equal(r.parts.find(item => item.id === 'side-left').length, 700);
  assert.equal(r.assembly.instances.find(item => item.id === 'bottom-1').position.y, 8);
});

test('AT-13: внутренняя ширина не может стать отрицательной в сборке', () => {
  const p = project();
  p.parameters.width = 32;
  const r = calculate(p);
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
});


test('AT-14: ручные переопределения кромки накладываются на рассчитанные значения', () => {
  const p = project();
  p.parameters.shelf = true;
  p.edgeOverrides = {
    'side-left': { front: true, left: true },
    shelf: { front: false, back: true }
  };
  const r = calculate(p);
  const side = r.parts.find(item => item.id === 'side-left');
  const shelf = r.parts.find(item => item.id === 'shelf');
  assert.deepEqual(side.calculatedEdge, []);
  assert.deepEqual(side.edge, ['left', 'front']);
  assert.deepEqual(side.edgeOverrides, { front: true, left: true });
  assert.deepEqual(shelf.calculatedEdge, ['front']);
  assert.deepEqual(shelf.edge, ['back']);
});

test('AT-15: неизвестные стороны кромки игнорируются', () => {
  const p = project();
  p.edgeOverrides = { top: { diagonal: true } };
  const r = calculate(p);
  assert.equal(r.valid, true);
  assert.deepEqual(r.parts.find(item => item.id === 'top').edge, []);
});


test('AT-16: сборка не создаётся с отрицательной глубиной стационарной полки', () => {
  const p = project();
  p.parameters.shelf = true;
  p.parameters.depth = 1;
  const r = calculate(p);
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
});
