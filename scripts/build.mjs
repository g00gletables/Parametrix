import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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
// Все модули контурного конструктора должны попадать в статическую сборку.
await cp(join(projectRoot, 'public', 'contourEditor.js'), join(dist, 'contourEditor.js'));
for (const file of ['contour.js', 'contour-editor.js', 'contour-engine.js', 'panels.js', 'hinges.js', 'joinery.js', 'front-anchors.js', 'partition-layout.js', 'edge-exposure.js', 'shelf-compartments.js', 'header-notices.js', 'shelf-items.js', 'inner-horizontal.js', 'front-contact.js', 'countertop-overhang.js']) {
  await cp(join(projectRoot, 'src', file), join(dist, 'src', file));
}
// JSON-правила кладём рядом: из собранного сайта видно, какими значениями он считает.
await cp(join(projectRoot, 'src', 'rules'), join(dist, 'src', 'rules'), { recursive: true });
// three.module.js импортирует ./three.core.js — без него модуль не загружается.
// Источник — копия в public/vendor (едет в репозитории/архиве); если её нет — установленный пакет.
for (const file of ['three.module.js', 'three.core.js']) {
  const shipped = join(projectRoot, 'public', 'vendor', file);
  const fromPackage = join(projectRoot, 'node_modules', 'three', 'build', file);
  await cp(existsSync(shipped) ? shipped : fromPackage, join(dist, 'vendor', file));
}


await cp(join(projectRoot,'src','lib'),join(dist,'src','lib'),{recursive:true});

console.log('Parametrix build complete:',dist);
