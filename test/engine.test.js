import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, PRODUCT_TEMPLATES, getTemplate, validateInput, calculate, exportCsv } from '../src/engine.js';

const project = (overrides = {}, template = DEFAULT_PROJECT.template) => ({
  ...structuredClone(DEFAULT_PROJECT),
  template,
  parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides }
});
const partById = (result, id) => result.parts.find(p => p.id === id);

test('RG-01: базовая тумба 800×700×450 при T=16', () => {
  const r = calculate(project());
  assert.equal(r.valid, true);
  assert.equal(r.parts.length, 4);
  assert.deepEqual(
    r.parts.map(p => [p.id, p.quantity, p.length, p.width, p.thickness]),
    [
      ['side-left', 1, 684, 450, 16],
      ['side-right', 1, 684, 450, 16],
      ['top', 1, 768, 450, 16],
      ['bottom', 1, 768, 450, 16]
    ]
  );
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 });
  assert.equal(r.template, 'cabinet-base');
  assert.equal(r.templateName, 'Тумбочка');
  assert.equal(r.schemaVersion, 1);
  assert.ok(r.rulesVersion);
});

test('RG-02: корпусные детали не имеют кромки — их торцы закрыты сопряжением', () => {
  const r = calculate(project());
  for (const p of r.parts) assert.deepEqual(p.edge, [], `${p.id} не должен иметь кромки`);
});

test('RG-03: толщина материала уменьшает внутреннюю ширину (R-003)', () => {
  assert.equal(partById(calculate(project({ thickness: 18 })), 'top').length, 764);
  assert.equal(partById(calculate(project({ thickness: 25 })), 'top').length, 750);
  assert.equal(partById(calculate(project({ thickness: 18 })), 'side-left').length, 684);
});

test('RG-04: глубина передаётся в детали без изменений', () => {
  const r = calculate(project({ depth: 600 }));
  for (const p of r.parts) assert.equal(p.width, 600);
});

test('R-001: нижний зазор задаётся правилом шаблона и не переопределяется проектом', () => {
  const fromTemplate = getTemplate('cabinet-base').rules.floorGap;
  assert.equal(fromTemplate, 16);
  // Проектное значение игнорируется: зазор меняется только в правиле шаблона.
  assert.equal(partById(calculate(project({ floorGap: 0 })), 'side-left').length, 684);
  assert.equal(partById(calculate(project({ floorGap: 100 })), 'side-left').length, 684);
  // Удалённое из проекта поле не ломает расчёт.
  const noGap = project();
  delete noGap.parameters.floorGap;
  assert.equal(partById(calculate(noGap), 'side-left').length, 684);
});

test('R-001: в трассировке видно, что зазор учтён правилом шаблона', () => {
  const t = calculate(project()).trace.find(x => x.id === 'R-001');
  assert.ok(t, 'в трассировке должна быть запись R-001');
  assert.equal(t.target, 'floorGap');
  assert.equal(t.result, 16);
  assert.match(t.explanation, /правил/);
  assert.match(t.explanation, /Пользователь его не вводит/);
});

test('R-001: результат отдаёт зазор наружу, чтобы UI мог его показать', () => {
  const r = calculate(project());
  assert.equal(r.rules.floorGap, 16);
  assert.equal(r.rules.floorGapRule, 'R-001');
  assert.equal(r.bodyHeight, 684);
  // Проектное значение не подменяет правило и в отдаваемом наружу значении.
  assert.equal(calculate(project({ floorGap: 0 })).rules.floorGap, 16);
});

test('TR-01: трассировка описывает каждый производный размер', () => {
  const ids = calculate(project()).trace.map(t => t.id);
  for (const expected of ['R-001', 'R-002', 'R-003', 'R-007']) assert.ok(ids.includes(expected), `нет ${expected}`);
  const r2 = calculate(project()).trace.find(x => x.id === 'R-002');
  assert.deepEqual(r2.inputs, { H: 700, C: 16 });
  assert.equal(r2.result, 684);
});

test('DR-01: одна дверь — зазор 2 мм по контуру проёма', () => {
  const r = calculate(project({ doors: 1 }));
  const door = partById(r, 'door');
  assert.equal(r.valid, true);
  assert.equal(door.quantity, 1);
  assert.equal(door.length, 764); // 800 − 2·16 − 2·2
  assert.equal(door.width, 680);  // 700 − 16 − 2·2
  assert.deepEqual(door.edge, ['left', 'right', 'front', 'back']);
});

test('DR-02: две двери — дополнительный зазор 2 мм между дверями', () => {
  const r = calculate(project({ doors: 2 }));
  const door = partById(r, 'door');
  assert.equal(door.quantity, 2);
  assert.equal(door.length, 381); // (768 − 2·2 − 1·2) / 2
  assert.equal(door.width, 680);
  assert.equal(door.length * 2 + 3 * 2, 768, 'две двери и три зазора должны заполнить проём');
});

test('DR-03: больше двух дверей отклоняется', () => {
  const r = calculate(project({ doors: 3 }));
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
  assert.ok(r.warnings.some(w => w.code === 'INVALID_DOORS'));
});

test('SH-01: стационарная полка — кромка только на открытом переднем торце', () => {
  const r = calculate(project({ shelf: true, shelfRemovable: false }));
  const shelf = partById(r, 'shelf');
  assert.equal(r.valid, true);
  assert.equal(shelf.length, 768);
  assert.equal(shelf.width, 448); // 450 − 2
  assert.deepEqual(shelf.edge, ['front']);
  assert.equal(shelf.shelfRemovable, false);
});

test('SH-02: съёмная полка — кромка по четырём сторонам и боковой зазор', () => {
  const r = calculate(project({ shelf: true, shelfRemovable: true }));
  const shelf = partById(r, 'shelf');
  assert.equal(shelf.length, 760); // 768 − 2·2 − 2·2
  assert.equal(shelf.width, 446);  // 450 − 2·2
  assert.deepEqual(shelf.edge, ['left', 'right', 'front', 'back']);
  assert.equal(shelf.shelfRemovable, true);
  assert.equal(shelf.shelfGap, 2);
});

test('SH-03: без параметра полка не появляется', () => {
  assert.equal(partById(calculate(project()), 'shelf'), undefined);
});

test('VL-01: некорректные габариты блокируют расчёт', () => {
  for (const overrides of [{ width: 0 }, { width: -1 }, { height: 0 }, { depth: NaN }, { thickness: 0 }]) {
    const r = calculate(project(overrides));
    assert.equal(r.valid, false, JSON.stringify(overrides));
    assert.equal(r.parts.length, 0);
  }
});

test('VL-02: внутренняя ширина не может быть неположительной', () => {
  const r = calculate(project({ width: 32, thickness: 16 }));
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
  assert.ok(r.warnings.some(w => w.code === 'INNER_WIDTH_NOT_POSITIVE'));
  // Граница: внутренняя ширина ровно 1 мм допустима.
  assert.equal(calculate(project({ width: 33, thickness: 16 })).valid, true);
});

test('VL-03: толщина кромки ограничена 2…5 мм', () => {
  assert.equal(calculate(project({ edgeThickness: 1 })).valid, false);
  assert.equal(calculate(project({ edgeThickness: 6 })).valid, false);
  assert.equal(calculate(project({ edgeThickness: 2 })).valid, true);
  assert.equal(calculate(project({ edgeThickness: 5 })).valid, true);
});

test('VL-04: высота должна превышать нижний зазор', () => {
  const r = calculate(project({ height: 16 }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some(w => w.code === 'GAP_EXCEEDS_HEIGHT'));
});

test('VL-05: предупреждение о толщине не блокирует расчёт', () => {
  const r = calculate(project({ width: 600, thickness: 160 }));
  assert.equal(r.valid, true);
  assert.ok(r.warnings.some(w => w.code === 'THICKNESS_LARGE'));
});

test('VL-06: validateInput отделяет ошибки от предупреждений', () => {
  const v = validateInput(project().parameters);
  assert.equal(v.errors.length, 0);
  assert.equal(Array.isArray(v.warnings), true);
});

test('TP-01: шаблон-заглушка не падает и не выдаёт детали', () => {
  for (const id of ['reception', 'doors', 'wardrobe']) {
    const r = calculate(project({}, id));
    assert.equal(r.valid, false, id);
    assert.equal(r.stub, true, id);
    assert.equal(r.parts.length, 0, id);
    assert.ok(r.warnings.some(w => w.code === 'TEMPLATE_STUB'), id);
    assert.ok(r.trace.some(t => t.id === 'TEMPLATE-STUB'), id);
  }
});

test('TP-02: неизвестный шаблон откатывается к базовому', () => {
  assert.equal(getTemplate('не-существует').id, 'cabinet-base');
  assert.equal(Object.keys(PRODUCT_TEMPLATES).length, 4);
});

test('EX-01: CSV содержит заголовок и по строке на каждую позицию', () => {
  const result = calculate(project({ doors: 2, shelf: true }));
  const lines = exportCsv(result).split('\r\n');
  assert.equal(lines.length, result.parts.length + 1);
  assert.match(lines[0], /^"ID детали";"Название"/);
  assert.match(lines[1], /"side-left";"Боковина левая";"1";"684";"450";"16";"ЛДСП";"";"";"OK"$/);
});

test('EX-02: кавычки в значениях экранируются', () => {
  const result = calculate(project());
  result.parts[0].name = 'Боковина "левая"';
  assert.match(exportCsv(result).split('\r\n')[1], /"Боковина ""левая"""/);
});

const instanceById = (result, id) => result.assembly.instances.find(i => i.id === id);
const totalQuantity = result => result.parts.reduce((sum, p) => sum + p.quantity, 0);

test('AS-01: контракт системы координат сборки', () => {
  const cs = calculate(project()).assembly.coordinateSystem;
  assert.equal(cs.units, 'mm');
  assert.deepEqual(cs.axes, { x: 'width', y: 'height', z: 'depth' });
  assert.equal(cs.positionReference, 'center');
});

test('AS-02: позиции и размеры корпуса тумбы 800×700×450 при T=16', () => {
  const r = calculate(project());
  assert.equal(r.assembly.instances.length, 4);
  assert.deepEqual(instanceById(r, 'side-left-1').position, { x: -392, y: 358, z: 0 });
  assert.deepEqual(instanceById(r, 'side-left-1').size, { x: 16, y: 684, z: 450 });
  assert.deepEqual(instanceById(r, 'side-right-1').position, { x: 392, y: 358, z: 0 });
  assert.deepEqual(instanceById(r, 'top-1').position, { x: 0, y: 692, z: 0 });
  assert.deepEqual(instanceById(r, 'top-1').size, { x: 768, y: 16, z: 450 });
  assert.deepEqual(instanceById(r, 'bottom-1').position, { x: 0, y: 24, z: 0 });
  for (const i of r.assembly.instances) assert.deepEqual(i.rotation, { x: 0, y: 0, z: 0 });
});

test('AS-03: сборка не выходит за внешний габарит и стоит на зазоре от пола', () => {
  for (const overrides of [{}, { doors: 2 }, { shelf: true }, { depth: 600, thickness: 22 }]) {
    const r = calculate(project(overrides));
    const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    for (const i of r.assembly.instances) {
      box.minX = Math.min(box.minX, i.position.x - i.size.x / 2);
      box.maxX = Math.max(box.maxX, i.position.x + i.size.x / 2);
      box.minY = Math.min(box.minY, i.position.y - i.size.y / 2);
      box.maxY = Math.max(box.maxY, i.position.y + i.size.y / 2);
    }
    assert.equal(box.maxX - box.minX, r.bounds.width, JSON.stringify(overrides));
    assert.equal(box.maxY, r.bounds.height, JSON.stringify(overrides));
    assert.equal(box.minY, r.rules.floorGap, JSON.stringify(overrides));
  }
});

test('AS-04: две двери дают два отдельных экземпляра одной детали', () => {
  const r = calculate(project({ doors: 2 }));
  const doors = r.assembly.instances.filter(i => i.partId === 'door');
  assert.equal(doors.length, 2);
  assert.notEqual(doors[0].id, doors[1].id);
  assert.equal(doors[0].position.x, -191.5);
  assert.equal(doors[1].position.x, 191.5);
  for (const d of doors) {
    assert.deepEqual(d.size, { x: 381, y: 680, z: 16 });
    assert.equal(d.thicknessAxis, 'z');
    assert.equal(d.position.z, 233, 'дверь навешивается перед корпусом');
  }
  assert.equal(instanceById(calculate(project({ doors: 1 })), 'door-1').position.x, 0);
});

test('AS-05: полка появляется в сборке только по параметру', () => {
  assert.equal(instanceById(calculate(project()), 'shelf-1'), undefined);
  const fixed = instanceById(calculate(project({ shelf: true })), 'shelf-1');
  assert.deepEqual(fixed.size, { x: 768, y: 16, z: 450 });
  const loose = instanceById(calculate(project({ shelf: true, shelfRemovable: true })), 'shelf-1');
  assert.deepEqual(loose.size, { x: 764, y: 16, z: 450 }, 'съёмная полка имеет боковой зазор 2 мм');
  assert.equal(loose.shelfRemovable, true);
});

test('AS-06: каждый экземпляр ссылается на деталь спецификации', () => {
  for (const overrides of [{}, { doors: 2 }, { shelf: true }, { doors: 1, shelf: true, shelfRemovable: true }]) {
    const r = calculate(project(overrides));
    const partIds = new Set(r.parts.map(p => p.id));
    for (const i of r.assembly.instances) assert.ok(partIds.has(i.partId), `${i.id} → ${i.partId}`);
    assert.equal(r.assembly.instances.length, totalQuantity(r), JSON.stringify(overrides));
    for (const i of r.assembly.instances) {
      for (const axis of ['x', 'y', 'z']) assert.ok(i.size[axis] > 0, `${i.id}.${axis}`);
    }
  }
});

test('AS-07: ось толщины определяется по ориентации детали', () => {
  const r = calculate(project({ doors: 2, shelf: true }));
  assert.equal(instanceById(r, 'side-left-1').thicknessAxis, 'x');
  assert.equal(instanceById(r, 'top-1').thicknessAxis, 'y');
  assert.equal(instanceById(r, 'shelf-1').thicknessAxis, 'y');
  assert.equal(instanceById(r, 'door-1').thicknessAxis, 'z');
});

test('AS-08: ошибочный расчёт и заглушка отдают пустую сборку, а не undefined', () => {
  for (const r of [calculate(project({ width: 0 })), calculate(project({}, 'wardrobe'))]) {
    assert.equal(r.assembly.instances.length, 0);
    assert.equal(r.assembly.coordinateSystem.units, 'mm');
  }
});

test('AS-09: нулевой напольный зазор всё равно задаётся правилом и виден в сборке', () => {
  const r = calculate(project({ floorGap: 0 }));
  assert.equal(instanceById(r, 'bottom-1').position.y, 24);
  assert.equal(calculate(project()).assembly.instances.length, r.assembly.instances.length);
});
