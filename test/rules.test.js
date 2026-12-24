// Правила шаблонов — это JSON в src/rules. Здесь проверяется, что движок считает
// именно по ним: значения не зашиты в код, а сгенерированный модуль не расходится с файлами.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { PRODUCT_TEMPLATES, TEMPLATE_ORDER, DEFAULT_PROJECT, calculate, getTemplate } from '../src/engine.js';
import { loadRuleFiles, renderRulesModule, RULES_DIR, OUTPUT_FILE } from '../scripts/generate-rules.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const project = (overrides = {}) => ({ ...structuredClone(DEFAULT_PROJECT), parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides } });
const partById = (result, id) => result.parts.find(p => p.id === id);

test('RL-01: шаблоны в движке — это ровно то, что лежит в src/rules/*.json', async () => {
  const templates = await loadRuleFiles(RULES_DIR);
  assert.deepEqual(PRODUCT_TEMPLATES, Object.fromEntries(templates.map(t => [t.id, t])));
  assert.deepEqual(TEMPLATE_ORDER, templates.map(t => t.id));
  assert.equal(templates.filter(t => t.status === 'ready').length >= 1, true);
  // Порядок в каталоге задаётся полем order, а не алфавитом имён файлов.
  assert.equal(TEMPLATE_ORDER[0], 'cabinet-base');
});

test('RL-02: файл правил — валидный JSON с обязательными полями', async () => {
  const names = (await readdir(RULES_DIR)).filter(n => n.endsWith('.json'));
  assert.ok(names.length >= 4, 'правила каждого изделия лежат в отдельном файле');
  for (const name of names) {
    const raw = await readFile(join(RULES_DIR, name), 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.id, name.replace(/\.json$/, ''), `${name}: id должен совпадать с именем файла`);
    assert.equal(typeof parsed.name, 'string', `${name}: нет названия`);
    assert.ok(['ready', 'stub'].includes(parsed.status), `${name}: неизвестный статус`);
    assert.equal(typeof parsed.order, 'number', `${name}: нет порядка показа`);
    if (parsed.status === 'ready') assert.ok(parsed.rules && typeof parsed.rules === 'object', `${name}: нет правил`);
  }
});

test('RL-03: технологические значения задаются правилами, а не кодом', async () => {
  const raw = JSON.parse(await readFile(join(RULES_DIR, 'cabinet-base.json'), 'utf8'));
  const expected = ['floorGap', 'floorGapRule', 'edgeThickness', 'plinthRecess', 'doorGap', 'doorGapBetween',
    'doorStandoff', 'doorInsetGap', 'minDoorWidth', 'removableShelfGap', 'shelfTopClearance', 'shelfBottomClearance',
    'maxShelves', 'shelfDepthFractions'];
  for (const key of expected) assert.ok(key in raw.rules, `в JSON нет правила ${key}`);
  assert.deepEqual(Object.keys(raw.rules).sort(), [...expected].sort(), 'в JSON нет лишних или потерянных правил');
  // Значения доходят до расчёта без искажений.
  assert.equal(getTemplate('cabinet-base').rules.doorInsetGap, raw.rules.doorInsetGap);
  assert.equal(getTemplate('cabinet-base').rules.plinthRecess, raw.rules.plinthRecess);
  assert.equal(DEFAULT_PROJECT.parameters.floorGap, raw.rules.floorGap);
});

test('RL-04: сгенерированный модуль совпадает с JSON и обновляется им', async () => {
  const current = await readFile(OUTPUT_FILE, 'utf8');
  const fresh = renderRulesModule(await loadRuleFiles(RULES_DIR));
  assert.equal(current.trim(), fresh.trim(), 'модуль устарел — выполните npm run rules');
  // Генератор пишет валидный ES-модуль: убеждаемся импортом из временного каталога.
  const dir = await mkdtemp(join(tmpdir(), 'parametrix-rules-'));
  try {
    const file = join(dir, 'rules.generated.js');
    await writeFile(file, fresh, 'utf8');
    const module = await import(pathToFileURL(file).href);
    assert.deepEqual(module.PRODUCT_TEMPLATES, PRODUCT_TEMPLATES);
    assert.deepEqual(module.TEMPLATE_ORDER, TEMPLATE_ORDER);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('RL-05: правка правила в JSON меняет расчёт, а не декорации', () => {
  const rules = getTemplate('cabinet-base').rules;
  const saved = { ...rules, shelfDepthFractions: { ...rules.shelfDepthFractions } };
  try {
    // Зазор вкладной двери — из правила: 6 мм вместо 2 мм уменьшают дверь на 8 мм.
    rules.doorInsetGap = 6;
    const wide = calculate(project({ doors: 1, doorMount: 'inset' }));
    assert.equal(partById(wide, 'door').length, 768 - 12 - 4, 'проём − 2·6 зазора − 2·2 кромки');
    assert.equal(wide.rules.doorInsetGap, 6);
    // Доля глубины полки тоже из правила: четверть вместо половины.
    rules.shelfDepthFractions.half = 0.25;
    const quarter = calculate(project({ shelfCount: 1, shelfDepthMode: 'half' }));
    assert.equal(quarter.rules.shelfDepth, 113, '450 × 0,25, округлённые до миллиметра');
  } finally {
    Object.assign(rules, saved);
  }
  assert.equal(calculate(project({ doors: 1, doorMount: 'inset' })).rules.doorInsetGap, 2, 'правило восстановлено');
  assert.equal(calculate(project({ shelfCount: 1, shelfDepthMode: 'half' })).rules.shelfDepth, 225, 'правило восстановлено');
});

test('RL-06: новое изделие добавляется файлом правил, а не правкой движка', async () => {
  const template = JSON.parse(await readFile(join(RULES_DIR, 'reception.json'), 'utf8'));
  assert.equal(template.status, 'stub', 'заглушка остаётся заглушкой, пока нет правил');
  const stub = calculate({ ...project(), template: 'reception' });
  assert.equal(stub.valid, false);
  assert.equal(stub.stub, true);
  assert.equal(stub.parts.length, 0);
  assert.ok(stub.warnings.some(w => w.code === 'TEMPLATE_STUB'));
});
