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

test('stub templates do not crash calculation', () => {
  const result = calculate({ ...project(), template: 'doors' });
  assert.equal(result.valid, false);
  assert.equal(result.stub, true);
  assert.equal(result.parts.length, 0);
});
