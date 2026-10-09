import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, calculate } from '../src/engine.js';

function project(overrides = {}) {
  return { ...structuredClone(DEFAULT_PROJECT), parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides } };
}

test('base cabinet calculates expected parts', () => {
  const result = calculate(project());
  assert.equal(result.valid, true);
  assert.equal(result.parts.length, 4);
  assert.deepEqual(result.parts.map(p => [p.name, p.length, p.width, p.thickness]), [
    ['Боковина левая', 684, 450, 16], ['Боковина правая', 684, 450, 16], ['Верх', 768, 450, 16], ['Дно', 768, 450, 16]
  ]);
});

test('material thickness changes derived width', () => {
  const result = calculate(project({ thickness: 18 }));
  assert.equal(result.valid, true);
  assert.equal(result.parts.find(p => p.id === 'top').length, 764);
});

test('one door uses 2 mm body and door gaps', () => {
  const result = calculate(project({ doors: 1 }));
  const door = result.parts.find(p => p.id === 'door');
  assert.equal(result.valid, true); assert.equal(door.quantity, 1); assert.equal(door.length, 764); assert.equal(door.width, 680); assert.deepEqual(door.edge, ['left','right','front','back']);
});

test('two doors include a 2 mm gap between doors', () => {
  const result = calculate(project({ doors: 2 }));
  const door = result.parts.find(p => p.id === 'door');
  assert.equal(result.valid, true); assert.equal(door.quantity, 2); assert.equal(door.length, 379); assert.equal(door.width, 680);
});

test('more than two doors is rejected', () => {
  const result = calculate(project({ doors: 3 }));
  assert.equal(result.valid, false); assert.equal(result.parts.length, 0);
});

test('fixed shelf gets edge only on open front', () => {
  const result = calculate(project({ shelf: true, shelfRemovable: false }));
  const shelf = result.parts.find(p => p.id === 'shelf');
  assert.equal(result.valid, true); assert.deepEqual(shelf.edge, ['front']); assert.equal(shelf.width, 448);
});

test('removable shelf gets four edges and side clearance', () => {
  const result = calculate(project({ shelf: true, shelfRemovable: true }));
  const shelf = result.parts.find(p => p.id === 'shelf');
  assert.equal(result.valid, true); assert.deepEqual(shelf.edge, ['left','right','front','back']); assert.equal(shelf.length, 762); assert.equal(shelf.width, 446);
});

test('invalid dimensions block calculation', () => {
  const result = calculate(project({ width: 0 })); assert.equal(result.valid, false); assert.equal(result.parts.length, 0);
});

test('invalid edge thickness is rejected', () => {
  const result = calculate(project({ edgeThickness: 6 })); assert.equal(result.valid, false); assert.equal(result.parts.length, 0);
});

test('stub templates do not crash calculation', () => {
  const result = calculate({ ...project(), template: 'doors' }); assert.equal(result.valid, false); assert.equal(result.stub, true); assert.equal(result.parts.length, 0);
});
