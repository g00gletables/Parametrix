import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, calculate } from '../src/engine.js';

function project(overrides = {}) {
  return {
    ...structuredClone(DEFAULT_PROJECT),
    parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides }
  };
}

test('base cabinet calculates expected parts', () => {
  const result = calculate(project());
  assert.equal(result.valid, true);
  assert.equal(result.parts.length, 4);
  assert.deepEqual(result.parts.map(p => [p.name, p.length, p.width, p.thickness]), [
    ['Боковина левая', 684, 450, 16],
    ['Боковина правая', 684, 450, 16],
    ['Верх', 768, 450, 16],
    ['Дно', 768, 450, 16]
  ]);
});

test('material thickness changes derived width', () => {
  const result = calculate(project({ thickness: 18 }));
  assert.equal(result.valid, true);
  assert.equal(result.parts.find(p => p.id === 'top').length, 764);
});

test('one door uses 2 mm body and door gaps', () => {
  const result = calculate(project({ doors: 1 }));
  assert.equal(result.valid, true);
  const door = result.parts.find(p => p.id === 'door');
  assert.equal(door.quantity, 1);
  assert.equal(door.length, 764);
  assert.equal(door.width, 680);
  assert.equal(door.doorGap, 2);
});

test('two doors include a 2 mm gap between doors', () => {
  const result = calculate(project({ doors: 2 }));
  assert.equal(result.valid, true);
  const door = result.parts.find(p => p.id === 'door');
  assert.equal(door.quantity, 2);
  assert.equal(door.length, 379);
  assert.equal(door.width, 680);
});

test('shelf adds one part', () => {
  const result = calculate(project({ shelf: true }));
  assert.equal(result.valid, true);
  assert.equal(result.parts.length, 5);
});

test('invalid dimensions block calculation', () => {
  const result = calculate(project({ width: 0 }));
  assert.equal(result.valid, false);
  assert.equal(result.parts.length, 0);
});

test('invalid edge thickness is rejected', () => {
  const result = calculate(project({ edgeThickness: 6 }));
  assert.equal(result.valid, false);
  assert.equal(result.parts.length, 0);
});

test('stub templates do not crash calculation', () => {
  const result = calculate({ ...project(), template: 'doors' });
  assert.equal(result.valid, false);
  assert.equal(result.stub, true);
  assert.equal(result.parts.length, 0);
});
