// Правила шаблонов хранятся в src/rules/*.json, а движок и браузер получают
// обычный ES-модуль: JSON-импорты в браузере требуют import attributes, которых
// может не быть у части пользователей. Модуль пересоздаётся автоматически
// (npm run rules, pretest, prebuild) и на лету — dev-сервером, поэтому в Git
// он не хранится и рассинхронизироваться с JSON не может.

import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const RULES_DIR = join(root, 'src', 'rules');
export const OUTPUT_FILE = join(root, 'src', 'rules.generated.js');

// Один файл — один шаблон изделия. Добавить новое изделие = добавить JSON в каталог.
export async function loadRuleFiles(dir = RULES_DIR) {
  const names = (await readdir(dir)).filter(name => name.endsWith('.json')).sort();
  const templates = [];
  for (const name of names) {
    const raw = await readFile(join(dir, name), 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`${name}: некорректный JSON — ${error.message}`);
    }
    if (!parsed?.id || typeof parsed.id !== 'string') throw new Error(`${name}: нет поля id`);
    if (parsed.id === 'rules.generated') throw new Error(`${name}: зарезервированное имя`);
    templates.push(parsed);
  }
  templates.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.id.localeCompare(b.id));
  if (!templates.length) throw new Error(`в ${dir} нет ни одного файла правил`);
  return templates;
}

export function renderRulesModule(templates) {
  const body = JSON.stringify(
    Object.fromEntries(templates.map(t => [t.id, t])),
    null,
    2
  );
  const order = JSON.stringify(templates.map(t => t.id));
  return `// Сгенерировано scripts/generate-rules.mjs из src/rules/*.json — не редактируйте вручную.
// Источник истины по правилам и технологическим значениям — файлы src/rules/*.json.

export const PRODUCT_TEMPLATES = ${body};

export const TEMPLATE_ORDER = ${order};
`;
}

export async function generateRulesModule({ file = OUTPUT_FILE, dir = RULES_DIR } = {}) {
  const templates = await loadRuleFiles(dir);
  const source = renderRulesModule(templates);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, source, 'utf8');
  return { file, templates, source };
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  const { file, templates } = await generateRulesModule();
  console.log(`Правила собраны: ${file} (${templates.map(t => t.id).join(', ')})`);
}
