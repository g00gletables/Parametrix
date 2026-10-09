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
      ['side-left', 1, 680, 446, 16],
      ['side-right', 1, 680, 446, 16],
      ['top', 1, 768, 446, 16],
      ['bottom', 1, 768, 446, 16]
    ]
  );
  assert.deepEqual(r.bounds, { width: 800, height: 700, depth: 450 });
  assert.equal(r.template, 'cabinet-base');
  assert.equal(r.templateName, 'Тумбочка');
  assert.equal(r.schemaVersion, 1);
  assert.ok(r.rulesVersion);
});

test('R-007: кромка назначается автоматически по смежности деталей в сборке', () => {
  const byId = Object.fromEntries(calculate(project()).parts.map(p => [p.id, p]));
  // Верх и дно лежат между боковинами: их боковые торцы закрыты, передний и задний открыты.
  assert.deepEqual(byId['top'].edge, ['front', 'back']);
  assert.deepEqual(byId['bottom'].edge, ['front', 'back']);
  // У боковины открыты все четыре торца: сверху и снизу ничего не примыкает,
  // задней стенки в изделии нет, а спереди её торец не перекрывается.
  assert.deepEqual(byId['side-left'].edge, ['top', 'bottom', 'front', 'back']);
  assert.deepEqual(byId['side-right'].edge, ['top', 'bottom', 'front', 'back']);
});

test('RG-03: толщина материала уменьшает внутреннюю ширину (R-003)', () => {
  assert.equal(partById(calculate(project({ thickness: 18 })), 'top').length, 764);
  assert.equal(partById(calculate(project({ thickness: 25 })), 'top').length, 750);
  assert.equal(partById(calculate(project({ thickness: 18 })), 'side-left').length, 680);
});

test('RG-04: глубина изделия задаёт ширину деталей с поправкой на кромку', () => {
  const r = calculate(project({ depth: 600 }));
  for (const p of r.parts) assert.equal(p.width, 596, p.id); // 600 − 2·2 мм кромки спереди и сзади
  assert.equal(r.assembly.instances[0].size.z, 600, 'в сборке деталь занимает полную глубину');
});

test('R-001: нижний зазор задаётся правилом шаблона и не переопределяется проектом', () => {
  const fromTemplate = getTemplate('cabinet-base').rules.floorGap;
  assert.equal(fromTemplate, 16);
  // Проектное значение игнорируется: зазор меняется только в правиле шаблона.
  assert.equal(partById(calculate(project({ floorGap: 0 })), 'side-left').length, 680);
  assert.equal(partById(calculate(project({ floorGap: 100 })), 'side-left').length, 680);
  // Удалённое из проекта поле не ломает расчёт.
  const noGap = project();
  delete noGap.parameters.floorGap;
  assert.equal(partById(calculate(noGap), 'side-left').length, 680);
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
  assert.equal(door.length, 792); // фасад 800 − 2·2 = 796, минус 2·2 мм кромки
  assert.equal(door.width, 676);  // 700 − 16 − 2·2 = 680, минус 2·2 мм кромки
  assert.deepEqual(door.edge, ['left', 'right', 'top', 'bottom'], 'у двери нет переднего и заднего торца');
});

test('DR-02: две двери — дополнительный зазор 2 мм между дверями', () => {
  const r = calculate(project({ doors: 2 }));
  const door = partById(r, 'door');
  assert.equal(door.quantity, 2);
  assert.equal(door.length, 393); // фасад (800 − 2·2 − 1·2) / 2 = 397, минус 2·2 мм кромки
  assert.equal(door.width, 676);
  assert.equal(door.length * 2 + 2 * 4 + 2 * 2 + 1 * 2, 800, 'две двери с кромкой, два боковых зазора и один между дверями дают наружную ширину');
});

test('DR-03: больше двух дверей отклоняется', () => {
  const r = calculate(project({ doors: 3 }));
  assert.equal(r.valid, false);
  assert.equal(r.parts.length, 0);
  assert.ok(r.warnings.some(w => w.code === 'INVALID_DOORS'));
});

test('SH-01: стационарная полка — боковые торцы закрыты боковинами, передний и задний открыты', () => {
  const r = calculate(project({ shelfCount: 1, shelfRemovable: false }));
  const shelf = partById(r, 'shelf');
  assert.equal(r.valid, true);
  assert.equal(shelf.length, 768, 'по ширине полка стоит вплотную к боковинам, кромки нет');
  assert.equal(shelf.width, 446); // 450 − 2·2 мм кромки спереди и сзади
  assert.deepEqual(shelf.edge, ['front', 'back']);
  assert.equal(shelf.shelfRemovable, false);
  const closed = shelf.edges.filter(e => e.closed);
  assert.deepEqual(closed.map(e => e.side).sort(), ['left', 'right']);
  assert.ok(closed.every(e => e.closedBy.length > 0), 'для закрытого торца указана закрывающая деталь');
});

test('SH-02: съёмная полка — кромка по четырём сторонам и боковой зазор', () => {
  const r = calculate(project({ shelfCount: 1, shelfRemovable: true }));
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
  const result = calculate(project({ doors: 2, shelfCount: 1 }));
  const lines = exportCsv(result).split('\r\n');
  assert.equal(lines.length, result.parts.length + 1);
  assert.match(lines[0], /^"ID детали";"Название"/);
  assert.match(lines[1], /^"side-left";"Боковина левая";"1";"680";"446";"16";"ЛДСП";"top, bottom, front, back";"";"OK"$/);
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
  for (const overrides of [{}, { doors: 2 }, { shelfCount: 1 }, { depth: 600, thickness: 22 }]) {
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
  assert.equal(doors[0].position.x, -199.5);
  assert.equal(doors[1].position.x, 199.5);
  for (const d of doors) {
    assert.deepEqual(d.size, { x: 397, y: 680, z: 16 });
    assert.equal(d.thicknessAxis, 'z');
    assert.equal(d.position.z, 235, 'дверь отнесена от корпуса на 2 мм и имеет толщину 16 мм');
  }
  assert.equal(instanceById(calculate(project({ doors: 1 })), 'door-1').position.x, 0);
});

test('AS-05: полка появляется в сборке только по параметру', () => {
  assert.equal(instanceById(calculate(project()), 'shelf-1'), undefined);
  const fixed = instanceById(calculate(project({ shelfCount: 1 })), 'shelf-1');
  assert.deepEqual(fixed.size, { x: 768, y: 16, z: 450 });
  const loose = instanceById(calculate(project({ shelfCount: 1, shelfRemovable: true })), 'shelf-1');
  assert.deepEqual(loose.size, { x: 764, y: 16, z: 450 }, 'съёмная полка имеет боковой зазор 2 мм');
  assert.equal(loose.shelfRemovable, true);
});

test('AS-06: каждый экземпляр ссылается на деталь спецификации', () => {
  for (const overrides of [{}, { doors: 2 }, { shelfCount: 1 }, { doors: 1, shelfCount: 1, shelfRemovable: true }]) {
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
  const r = calculate(project({ doors: 2, shelfCount: 1 }));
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

const EDGE_VARIANTS = [
  {}, { doors: 1 }, { doors: 2 }, { shelfCount: 1 },
  { shelfCount: 1, shelfRemovable: true }, { doors: 2, shelfCount: 1, shelfRemovable: true },
  { width: 1200, height: 900, depth: 600, thickness: 18, edgeThickness: 3 },
  { doors: 1, shelfCount: 1, edgeThickness: 5, thickness: 25, depth: 300 }
];

test('EB-01: у каждой кромлющейся стороны есть обоснование', () => {
  for (const overrides of EDGE_VARIANTS) {
    const r = calculate(project(overrides));
    for (const p of r.parts) {
      assert.equal(p.edges.length, 4, `${p.id}: у детали должно быть четыре торца`);
      assert.deepEqual(p.edge, p.edges.filter(e => !e.closed).map(e => e.side));
      for (const e of p.edges) {
        assert.ok(e.reason.length > 20, `${p.id}.${e.side}`);
        assert.equal(typeof e.closed, 'boolean');
        assert.equal(typeof e.coverage, 'number');
        if (e.closed) assert.ok(e.closedBy.length > 0, `${p.id}.${e.side} закрыт, но не указано чем`);
      }
    }
  }
});

test('R-010: раскрой равен объёму в сборке минус кромка по открытым торцам', () => {
  for (const overrides of EDGE_VARIANTS) {
    const r = calculate(project(overrides));
    const E = r.rules.edgeThickness;
    for (const inst of r.assembly.instances) {
      const p = partById(r, inst.partId);
      const cut = { [p.thicknessAxis]: p.thickness, [p.lengthAxis]: p.length, [p.widthAxis]: p.width };
      for (const axis of ['x', 'y', 'z']) {
        const open = p.edges.filter(e => e.axis === axis && !e.closed).length;
        assert.equal(cut[axis], inst.size[axis] - open * E, `${JSON.stringify(overrides)} ${inst.id}.${axis}`);
      }
    }
  }
});

test('R-010: после кромления внешний габарит изделия не меняется', () => {
  for (const overrides of EDGE_VARIANTS) {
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
  }
});

test('EB-02: толщина кромки меняет только раскрой, а не объём в сборке', () => {
  const thin = calculate(project({ edgeThickness: 2 }));
  const thick = calculate(project({ edgeThickness: 5 }));
  assert.deepEqual(
    thin.assembly.instances.map(i => i.size),
    thick.assembly.instances.map(i => i.size),
    'размещение деталей не зависит от толщины кромки'
  );
  assert.equal(partById(thin, 'side-left').length, 680);
  assert.equal(partById(thick, 'side-left').length, 674); // 684 − 2·5
  assert.equal(partById(thick, 'top').width, 440);        // 450 − 2·5
});

test('EB-03: закрытый торец становится открытым, когда соседняя деталь исчезает', () => {
  const withShelf = partById(calculate(project({ shelfCount: 1 })), 'top');
  const withoutShelf = partById(calculate(project()), 'top');
  assert.deepEqual(withShelf.edge, ['front', 'back']);
  assert.deepEqual(withoutShelf.edge, ['front', 'back']);
  // Верх по-прежнему закрыт боковинами, а вот боковины не закрываются ничем.
  const side = partById(calculate(project()), 'side-left');
  assert.deepEqual(side.edge, ['top', 'bottom', 'front', 'back']);
  assert.ok(side.edges.every(e => e.coverage === 0));
});

test('EB-04: дверь стоит перед корпусом и поэтому кромится по четырём сторонам', () => {
  const r = calculate(project({ doors: 1, shelfCount: 1 }));
  const door = partById(r, 'door');
  assert.deepEqual(door.edge, ['left', 'right', 'top', 'bottom']);
  // Полка за дверью всё равно открыта: двери перекрывают её торец не полностью.
  const shelf = partById(r, 'shelf');
  const front = shelf.edges.find(e => e.side === 'front');
  assert.equal(front.closed, false);
  assert.equal(front.coverage, 0, 'фасад отнесён от корпуса на 2 мм и не лежит в плоскости торца полки');
  assert.match(front.reason, /не прикасается/);
});

test('EB-05: деталь, не помещающаяся в изделие, отклоняется до раскроя', () => {
  // Внутренняя ширина 1 мм: съёмная полка с боковыми зазорами не помещается.
  const r = calculate(project({ width: 33, thickness: 16, shelfCount: 1, shelfRemovable: true }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some(w => w.code === 'SHELF_DOES_NOT_FIT'), r.warnings.map(w => w.code).join(','));
  assert.equal(r.parts.length, 0);
  assert.equal(r.assembly.instances.length, 0);
  assert.equal(calculate(project({ width: 33, thickness: 16 })).valid, true);
});

const withOverrides = (overrides, edgeOverrides) => ({ ...project(overrides), edgeOverrides });

test('OV-01: ручная кромка добавляется поверх расчётной и меняет раскрой', () => {
  const base = partById(calculate(project()), 'top');
  assert.deepEqual(base.edge, ['front', 'back']);
  assert.equal(base.length, 768);
  const r = calculate(withOverrides({}, { top: { left: true, right: true } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.edge, ['left', 'right', 'front', 'back']);
  assert.equal(top.length, 764, 'две добавленные стороны уменьшают длину на 2·2 мм');
  assert.equal(top.width, 446);
});

test('OV-02: снятая вручную кромка возвращает размер', () => {
  const r = calculate(withOverrides({}, { top: { front: false, back: false } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.edge, []);
  assert.equal(top.width, 450);
  assert.equal(partById(r, 'side-left').length, 680, 'другие детали не затрагиваются');
});

test('OV-03: расчётное значение сохраняется и помечается как переопределённое', () => {
  const r = calculate(withOverrides({}, { top: { left: true, front: false } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.calculatedEdge, ['front', 'back'], 'правило R-007 не затирается');
  const bySide = Object.fromEntries(top.edges.map(e => [e.side, e]));
  assert.equal(bySide.left.overridden, true);
  assert.equal(bySide.left.calculated, false);
  assert.equal(bySide.left.banded, true);
  assert.equal(bySide.front.overridden, true);
  assert.equal(bySide.front.banded, false);
  assert.equal(bySide.right.overridden, false);
  assert.match(bySide.left.reason, /Вручную/);
});

test('OV-04: повторный пересчёт не стирает выбор оператора', () => {
  const edgeOverrides = { 'side-left': { bottom: false } };
  const first = calculate(withOverrides({ width: 900 }, edgeOverrides));
  const second = calculate(withOverrides({ width: 900 }, edgeOverrides));
  assert.deepEqual(
    partById(first, 'side-left').edge,
    partById(second, 'side-left').edge
  );
  assert.deepEqual(partById(second, 'side-left').edge, ['top', 'front', 'back']);
  assert.deepEqual(partById(second, 'side-left').calculatedEdge, ['top', 'bottom', 'front', 'back']);
});

test('OV-05: совпавшее с расчётом значение не считается правкой', () => {
  const r = calculate(withOverrides({}, { top: { front: true, back: true } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.edge, ['front', 'back']);
  assert.ok(top.edges.every(e => !e.overridden));
  assert.equal(r.trace.find(t => t.id === 'R-011').result, 'нет правок');
});

test('OV-06: неизвестные детали и стороны игнорируются', () => {
  const r = calculate(withOverrides({}, { 'нет-такой': { left: true }, top: { 'нет-такой': true, nonsense: 'да' } }));
  assert.equal(r.valid, true);
  assert.deepEqual(partById(r, 'top').edge, ['front', 'back']);
});

test('OV-07: пустые и отсутствующие переопределения ничего не меняют', () => {
  const plain = calculate(project());
  for (const edgeOverrides of [undefined, {}, { top: {} }]) {
    assert.deepEqual(calculate(withOverrides({}, edgeOverrides)).parts, plain.parts);
  }
});

test('OV-08: ручная кромка не может съесть деталь', () => {
  // Внутренняя ширина 4 мм: без кромки по бокам верх проходит, с ручной кромкой места не остаётся.
  const fits = calculate(withOverrides({ width: 36, thickness: 16 }, {}));
  assert.equal(fits.valid, true);
  assert.equal(partById(fits, 'top').length, 4);
  const r = calculate(withOverrides({ width: 36, thickness: 16 }, { top: { left: true, right: true } }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some(w => w.code === 'PART_DOES_NOT_FIT'), r.warnings.map(w => w.code).join(','));
  assert.equal(r.parts.length, 0);
});

test('OV-09: в трассировке видно, что именно изменено вручную', () => {
  const r = calculate(withOverrides({}, { top: { left: true } }));
  const entry = r.trace.find(t => t.id === 'R-011');
  assert.equal(entry.result, '1 правок');
  assert.match(entry.explanation, /Верх: left/);
  assert.match(entry.explanation, /R-007/);
});

test('DR-04: зазор 2 мм выдержан со всех сторон двери и между дверями (R-005)', () => {
  assert.equal(getTemplate('cabinet-base').rules.doorGap, 2, 'зазор задаётся правилом шаблона, а не зашит в расчёт');
  for (const doors of [1, 2]) {
    const r = calculate(project({ doors }));
    const gap = r.rules.doorGap;
    const halfWidth = r.bounds.width / 2;
    const body = r.assembly.instances.filter(i => i.partId === 'door')
      .map(i => ({
        left: i.position.x - i.size.x / 2, right: i.position.x + i.size.x / 2,
        bottom: i.position.y - i.size.y / 2, top: i.position.y + i.size.y / 2
      }))
      .sort((a, b) => a.left - b.left);
    assert.equal(body.length, doors);
    assert.equal(body[0].left - -halfWidth, gap, 'зазор до левого наружного края');
    assert.equal(body.at(-1).right, halfWidth - gap, 'зазор до правого наружного края');
    assert.equal(body[0].bottom - r.rules.floorGap, gap, 'зазор снизу');
    assert.equal(body[0].top, r.bounds.height - gap, 'зазор сверху');
    for (let i = 1; i < body.length; i++) {
      assert.equal(body[i].left - body[i - 1].right, r.rules.doorGapBetween, `зазор между дверями ${i} и ${i + 1}`);
    }
  }
});

test('DR-05: фасады с зазорами дают ровно наружную ширину и не выходят за неё', () => {
  for (const doors of [1, 2]) {
    const r = calculate(project({ doors }));
    const { doorGap, doorGapBetween } = r.rules;
    const instances = r.assembly.instances.filter(i => i.partId === 'door');
    const widths = instances.map(i => i.size.x);
    assert.equal(
      widths.reduce((a, b) => a + b, 0) + 2 * doorGap + (doors - 1) * doorGapBetween,
      r.bounds.width,
      `${doors} двер(и): сумма ширин и всех зазоров должна дать наружную ширину`
    );
    for (const i of instances) {
      assert.ok(Math.abs(i.position.x) + i.size.x / 2 <= r.bounds.width / 2 + 1e-9, 'фасад не должен выходить за наружный габарит');
    }
  }
});

test('DR-06: фасад отнесён от корпуса, глубина корпуса при этом не меняется', () => {
  const r = calculate(project({ doors: 1 }));
  const door = r.assembly.instances.find(i => i.partId === 'door');
  const top = r.assembly.instances.find(i => i.id === 'top-1');
  const carcassFront = top.position.z + top.size.z / 2;
  assert.equal(door.position.z - door.size.z / 2 - carcassFront, r.rules.doorStandoff, 'отступ фасада от передней плоскости корпуса');
  const depth = list => {
    const z = list.map(i => [i.position.z - i.size.z / 2, i.position.z + i.size.z / 2]);
    return Math.max(...z.map(a => a[1])) - Math.min(...z.map(a => a[0]));
  };
  const carcass = r.assembly.instances.filter(i => i.partId !== 'door');
  assert.equal(depth(carcass), r.bounds.depth, 'корпус остаётся в заданной глубине');
  assert.equal(depth(r.assembly.instances), r.bounds.depth + r.rules.doorStandoff + 16, 'фасад добавляется спереди');
});

test('DR-07: зазоры и отступ берутся из правил шаблона, а не зашиты в расчёт', () => {
  const rules = getTemplate('cabinet-base').rules;
  const saved = { ...rules };
  try {
    rules.doorGap = 3; rules.doorGapBetween = 5; rules.doorStandoff = 4;
    const r = calculate(project({ doors: 2 }));
    const doors = r.assembly.instances.filter(i => i.partId === 'door').sort((a, b) => a.position.x - b.position.x);
    const half = r.bounds.width / 2;
    assert.equal(doors[0].position.x - doors[0].size.x / 2 + half, 3, 'боковой зазор');
    assert.equal(half - (doors[1].position.x + doors[1].size.x / 2), 3, 'боковой зазор');
    assert.equal(doors[1].position.x - doors[1].size.x / 2 - (doors[0].position.x + doors[0].size.x / 2), 5, 'зазор между дверями');
    assert.equal(doors[0].position.z - doors[0].size.z / 2 - r.bounds.depth / 2, 4, 'отступ');
  } finally {
    Object.assign(rules, saved);
  }
  assert.equal(calculate(project({ doors: 2 })).rules.doorGap, 2, 'правило восстановлено');
});

test('SH-04: старый проект с булевым shelf понимается как одна полка', () => {
  const legacy = project();
  delete legacy.parameters.shelfCount;
  legacy.parameters.shelf = true;
  const r = calculate(legacy);
  assert.equal(partById(r, 'shelf').quantity, 1);
  assert.equal(r.rules.shelfCount, 1);
});

test('SH-05: полки распределяются равномерно внутри разрешённой зоны', () => {
  const r = calculate(project({ shelfCount: 3 }));
  const shelves = r.assembly.instances.filter(i => i.partId === 'shelf');
  assert.equal(shelves.length, 3);
  assert.equal(partById(r, 'shelf').quantity, 3);
  const ys = shelves.map(s => s.position.y);
  const gaps = [ys[1] - ys[0], ys[2] - ys[1]];
  assert.ok(Math.abs(gaps[0] - gaps[1]) < 1e-9, 'шаг между полками одинаковый');
  // Правило R-012: не ближе 100 мм к низу и 150 мм к верху корпуса.
  assert.ok(ys[0] - 8 >= 16 + 100, `нижняя полка слишком низко: ${ys[0]}`);
  assert.ok(ys[2] + 8 <= 700 - 150, `верхняя полка слишком высоко: ${ys[2]}`);
});

test('SH-06: количество полок ограничено и проверяется', () => {
  assert.equal(calculate(project({ shelfCount: 4 })).valid, false);
  assert.ok(calculate(project({ shelfCount: 4 })).warnings.some(w => w.code === 'INVALID_SHELF_COUNT'));
  assert.equal(calculate(project({ shelfCount: 1.5 })).valid, false);
  const tight = calculate(project({ height: 250, shelfCount: 3 }));
  assert.equal(tight.valid, false);
  assert.ok(tight.warnings.some(w => w.code === 'SHELVES_DO_NOT_FIT'));
});

test('BP-01: задняя стенка из того же материала закрывает задние торцы', () => {
  const r = calculate(project({ backPanel: 'body' }));
  const back = partById(r, 'back');
  assert.equal(r.valid, true);
  assert.equal(back.material, 'ЛДСП');
  assert.deepEqual(back.edge, ['left', 'right', 'top', 'bottom']);
  assert.equal(back.length, 796); // 800 − 2·2 мм кромки
  assert.equal(back.width, 680);  // 684 − 2·2 мм кромки
  assert.equal(back.thickness, 16);
  for (const id of ['side-left', 'side-right', 'top', 'bottom']) {
    const p = partById(r, id);
    assert.ok(!p.edge.includes('back'), `${id}: задний торец должен быть закрыт стенкой`);
    assert.ok(p.calculatedEdge.includes('back') === false);
  }
});

test('BP-02: оргалит тоньше и укорачивает корпусные детали на свою толщину', () => {
  const r = calculate(project({ backPanel: 'hardboard' }));
  const back = partById(r, 'back');
  assert.equal(back.material, 'Оргалит');
  assert.equal(back.thickness, 5);
  assert.equal(partById(r, 'top').width, 443); // 450 − 5 − 2 мм кромки спереди
  assert.equal(partById(r, 'top').edge.join(','), 'front');
  assert.equal(r.assembly.instances.find(i => i.id === 'top-1').size.z, 445);
});

test('BP-03: внешние габариты сохраняются и без стенки, и с ней', () => {
  for (const backPanel of ['none', 'body', 'hardboard']) {
    const r = calculate(project({ backPanel }));
    let maxZ = -Infinity, minZ = Infinity;
    for (const i of r.assembly.instances) {
      minZ = Math.min(minZ, i.position.z - i.size.z / 2);
      maxZ = Math.max(maxZ, i.position.z + i.size.z / 2);
    }
    assert.equal(maxZ - minZ, r.bounds.depth + (r.parts.some(p => p.id === 'door') ? 16 : 0), backPanel);
  }
});

test('BP-04: неизвестный материал и слишком толстая стенка отклоняются', () => {
  assert.equal(calculate(project({ backPanel: 'стекло' })).valid, false);
  const r = calculate(project({ depth: 10, backPanel: 'body' }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some(w => w.code === 'BACK_PANEL_TOO_THICK'));
});
