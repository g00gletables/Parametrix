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
