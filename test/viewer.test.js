import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

test('VT-01: все переключатели вида находятся в шапке визуализации', () => {
  const header = html.match(/<div class="viewer-head">([\s\S]*?)<\/div>\s*<div class="viewer-stage">/);
  assert.ok(header, 'viewer-head должен находиться непосредственно перед viewer-stage');
  const controls = header[1];
  for (const value of ['2d', '3d']) assert.match(controls, new RegExp(`data-detail-view="${value}"`));
  for (const value of ['iso', 'front', 'side', 'top']) assert.match(controls, new RegExp(`data-view="${value}"`));
  for (const label of ['2D-чертёж', '3D-деталь', 'Изометрия', 'Спереди', 'Сбоку', 'Сверху']) assert.match(controls, new RegExp(label));
});

test('VT-02: внутри экрана просмотра нет отдельной панели переключателей', () => {
  const stage = html.match(/<div class="viewer-stage">([\s\S]*?)<\/div>\s*<div class="drawing-head">/);
  assert.ok(stage, 'viewer-stage должен существовать');
  assert.doesNotMatch(stage[1], /data-detail-view=/);
  assert.doesNotMatch(stage[1], /data-view=/);
});

test('VT-03: изометрия является начальным видом и имеет отдельную ветку камеры', () => {
  assert.match(app, /let currentView = 'iso';/);
  assert.match(app, /setView\('iso'\);/);
  assert.match(app, /else camera\.position\.set\(s\*1\.55,cy\+s\*1\.1,s\*1\.65\);/);
});

test('VT-04: доступны все четыре ортографически заданных направления камеры', () => {
  assert.match(app, /if\(kind==='front'\)/);
  assert.match(app, /else if\(kind==='side'\)/);
  assert.match(app, /else if\(kind==='top'\)/);
  assert.match(app, /else camera\.position\.set\(s\*1\.55,cy\+s\*1\.1,s\*1\.65\)/);
});

test('VT-05: переключатели синхронизируют активное состояние с текущим видом', () => {
  assert.match(app, /function updateViewerControls\(\)/);
  assert.match(app, /b\.dataset\.view===currentView/);
  assert.match(app, /b\.dataset\.detailView===detailProjection/);
});
