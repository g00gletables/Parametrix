import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateRulesModule, OUTPUT_FILE } from './generate-rules.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(root, '..');
const dist = join(projectRoot, 'dist');

// Правила пересобираются из JSON при каждой сборке: в dist попадает актуальный модуль.
const { templates } = await generateRulesModule({ file: OUTPUT_FILE });
console.log(`Правила собраны: ${templates.map(t => t.id).join(', ')}`);

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'src', 'rules'), { recursive: true });
await mkdir(join(dist, 'vendor'), { recursive: true });

await cp(join(projectRoot, 'public', 'index.html'), join(dist, 'index.html'));
await cp(join(projectRoot, 'public', 'styles.css'), join(dist, 'styles.css'));
await cp(join(projectRoot, 'public', 'app.js'), join(dist, 'app.js'));
await cp(join(projectRoot, 'src', 'engine.js'), join(dist, 'src', 'engine.js'));
await cp(join(projectRoot, 'src', 'license.js'), join(dist, 'src', 'license.js'));
await cp(join(projectRoot, 'src', 'viewer.js'), join(dist, 'src', 'viewer.js'));
await cp(OUTPUT_FILE, join(dist, 'src', 'rules.generated.js'));
// JSON-правила кладём рядом: из собранного сайта видно, какими значениями он считает.
await cp(join(projectRoot, 'src', 'rules'), join(dist, 'src', 'rules'), { recursive: true });
// three.module.js импортирует ./three.core.js — без него модуль не загружается.
for (const file of ['three.module.js', 'three.core.js']) {
  await cp(join(projectRoot, 'node_modules', 'three', 'build', file), join(dist, 'vendor', file));
}

console.log('Parametrix build complete:', dist);
