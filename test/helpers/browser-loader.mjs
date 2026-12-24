// Позволяет импортировать public/app.js в Node без изменений в самом файле:
// абсолютные пути приложения мапятся на реальные файлы, Three.js заменяется заглушкой.
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function resolve(specifier, context, next) {
  if (specifier === '/vendor/three.module.js') {
    return { url: pathToFileURL(path.join(ROOT, 'test', 'helpers', 'three-stub.js')).href, shortCircuit: true, format: 'module' };
  }
  if (specifier.startsWith('/contourEditor')) {
    return { url: pathToFileURL(path.join(ROOT, 'public', 'contourEditor.js')).href, shortCircuit: true, format: 'module' };
  }
  if (specifier.startsWith('/src/') || specifier.startsWith('/app.js')) {
    return { url: pathToFileURL(path.join(ROOT, specifier.slice(1))).href, shortCircuit: true, format: 'module' };
  }
  return next(specifier, context);
}
