import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROJECT, PRODUCT_TEMPLATES, BACK_PANELS, backMountFor, getTemplate, validateInput, calculate, exportCsv } from '../src/engine.js';

const project = (overrides = {}, template = DEFAULT_PROJECT.template) => ({
  ...structuredClone(DEFAULT_PROJECT),
  template,
  parameters: { ...structuredClone(DEFAULT_PROJECT.parameters), ...overrides }
});
const partById = (result, id) => result.parts.find(p => p.id === id);

test('RG-01: базовая тумба 800×700×450 при T=16', () => {
  const r = calculate(project());
  assert.equal(r.valid, true);
  assert.equal(r.parts.length, 5);
  assert.deepEqual(
    r.parts.map(p => [p.id, p.quantity, p.length, p.width, p.thickness]),
    [
      ['plinth', 1, 696, 346, 16],      // 800−2·50 и 450−2·50, минус 2·2 мм кромки
      ['side-left', 1, 666, 446, 16],   // 668 − 2 мм кромки снизу; верх закрыт столешницей
      ['side-right', 1, 666, 446, 16],
      ['bottom', 1, 768, 446, 16],
      ['top', 1, 796, 446, 16]          // столешница во весь габарит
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
  // Столешница лежит поверх всего изделия, поэтому кромка ей нужна по всем четырём торцам.
  assert.deepEqual(byId['top'].edge, ['left', 'right', 'front', 'back']);
  // Дно зажато между боковинами: боковые торцы закрыты, передний и задний открыты.
  assert.deepEqual(byId['bottom'].edge, ['front', 'back']);
  // У боковины верх закрыт столешницей, низ открыт (там зазор до цоколя),
  // задней стенки в изделии нет, а спереди её торец не перекрывается.
  assert.deepEqual(byId['side-left'].edge, ['bottom', 'front', 'back']);
  assert.deepEqual(byId['side-right'].edge, ['bottom', 'front', 'back']);
  // Цоколь утоплен, поэтому видны все его торцы.
  assert.deepEqual(byId['plinth'].edge, ['left', 'right', 'front', 'back']);
});

test('RG-03: толщина материала уменьшает внутреннюю ширину (R-003)', () => {
  // Столешница идёт по наружному габариту и от толщины не зависит, а дно лежит между боковинами.
  assert.equal(partById(calculate(project({ thickness: 18 })), 'bottom').length, 764);
  assert.equal(partById(calculate(project({ thickness: 25 })), 'bottom').length, 750);
  // Боковина укорачивается на ту же толщину: высота корпуса = H − столешница − зазор.
  assert.equal(partById(calculate(project({ thickness: 18 })), 'side-left').length, 664);
  assert.equal(partById(calculate(project({ thickness: 25 })), 'side-left').length, 657);
});

test('RG-04: глубина изделия задаёт ширину деталей с поправкой на кромку', () => {
  const r = calculate(project({ depth: 600 }));
  for (const p of r.parts) if (p.id !== 'plinth') assert.equal(p.width, 596, p.id); // 600 − 2·2 мм кромки спереди и сзади
  assert.equal(partById(r, 'plinth').width, 496, 'цоколь утоплен на 50 мм с каждой стороны');
  assert.equal(instanceById(r, 'side-left-1').size.z, 600, 'в сборке деталь занимает полную глубину');
});

test('R-001: нижний зазор задаётся правилом шаблона и не переопределяется проектом', () => {
  const fromTemplate = getTemplate('cabinet-base').rules.floorGap;
  assert.equal(fromTemplate, 16);
  // Проектное значение игнорируется: зазор меняется только в правиле шаблона.
  assert.equal(partById(calculate(project({ floorGap: 0 })), 'side-left').length, 666);
  assert.equal(partById(calculate(project({ floorGap: 100 })), 'side-left').length, 666);
  // Удалённое из проекта поле не ломает расчёт.
  const noGap = project();
  delete noGap.parameters.floorGap;
  assert.equal(partById(calculate(noGap), 'side-left').length, 666);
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
  assert.equal(r.bodyHeight, 668);
  assert.equal(r.rules.carcassTop, 684, 'низ столешницы');
  // Проектное значение не подменяет правило и в отдаваемом наружу значении.
  assert.equal(calculate(project({ floorGap: 0 })).rules.floorGap, 16);
});

test('TR-01: трассировка описывает каждый производный размер', () => {
  const ids = calculate(project()).trace.map(t => t.id);
  for (const expected of ['R-001', 'R-002', 'R-003', 'R-007', 'R-014', 'R-015']) assert.ok(ids.includes(expected), `нет ${expected}`);
  const r2 = calculate(project()).trace.find(x => x.id === 'R-002');
  assert.deepEqual(r2.inputs, { H: 700, T: 16, C: 16 });
  assert.equal(r2.result, 668, 'высота корпуса = H − столешница − зазор от пола');
});

test('DR-01: одна дверь — зазор 2 мм по контуру проёма', () => {
  const r = calculate(project({ doors: 1 }));
  const door = partById(r, 'door');
  assert.equal(r.valid, true);
  assert.equal(door.quantity, 1);
  assert.equal(door.length, 792); // фасад 800 − 2·2 = 796, минус 2·2 мм кромки
  assert.equal(door.width, 662);  // корпус 668 − 2·2 зазор = 664, минус 2·2 мм кромки
  assert.deepEqual(door.edge, ['left', 'right', 'top', 'bottom'], 'у двери нет переднего и заднего торца');
});

test('DR-02: две двери — дополнительный зазор 2 мм между дверями', () => {
  const r = calculate(project({ doors: 2 }));
  const door = partById(r, 'door');
  assert.equal(door.quantity, 2);
  assert.equal(door.length, 393); // фасад (800 − 2·2 − 1·2) / 2 = 397, минус 2·2 мм кромки
  assert.equal(door.width, 662);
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

test('VL-07: уменьшенное утопление цоколя предупреждает, а не правит молча (R-015)', () => {
  // 60 мм ширины: половина минус толщина = 14 мм — меньше правила 50 мм.
  const narrow = calculate(project({ width: 60 }));
  assert.equal(narrow.valid, true);
  const warning = narrow.warnings.find(w => w.code === 'PLINTH_RECESS_REDUCED');
  assert.ok(warning, 'предупреждения нет');
  assert.match(warning.message, /50/);
  assert.equal(narrow.rules.plinthRecess, 14);
  // В нормальном изделии предупреждения нет.
  const normal = calculate(project());
  assert.ok(!normal.warnings.some(w => w.code === 'PLINTH_RECESS_REDUCED'));
});

test('CT-01: столешница лежит поверх всего изделия и накрывает его по габариту', () => {
  const r = calculate(project());
  const top = r.assembly.instances.find(i => i.id === 'top-1');
  assert.deepEqual(top.size, { x: 800, y: 16, z: 450 });
  assert.equal(top.position.y - top.size.y / 2, r.rules.carcassTop, 'низ столешницы = H − T');
  // Ничто, кроме самой столешницы, не поднимается выше её низа.
  for (const i of r.assembly.instances.filter(x => x.id !== 'top-1')) {
    assert.ok(i.position.y + i.size.y / 2 <= r.rules.carcassTop + 1e-9, `${i.id} торчит над корпусом`);
  }
  // По ширине и глубине она ровно по наружному габариту, свесов по умолчанию нет.
  assert.equal(top.position.x - top.size.x / 2, -r.bounds.width / 2);
  assert.equal(top.position.z + top.size.z / 2, r.bounds.depth / 2);
});

test('CT-02: при дверях столешница доходит до лицевой плоскости фасада', () => {
  for (const doors of [1, 2]) {
    const r = calculate(project({ doors }));
    const top = r.assembly.instances.find(i => i.id === 'top-1');
    const topFront = top.position.z + top.size.z / 2;
    const doorFront = Math.max(...r.assembly.instances.filter(i => i.partId === 'door').map(i => i.position.z + i.size.z / 2));
    assert.equal(topFront, doorFront, `столешница накрывает фасад, doors=${doors}`);
    // Фасад вписан в габарит: его лицевая плоскость — это передняя плоскость изделия.
    assert.equal(topFront, r.bounds.depth / 2, 'лицевая плоскость изделия');
    assert.equal(r.overall.depth, r.bounds.depth, 'глубина изделия остаётся заданной');
    // Дверь не упирается в столешницу: между ними остаётся зазор R-005.
    const doorTop = Math.max(...r.assembly.instances.filter(i => i.partId === 'door').map(i => i.position.y + i.size.y / 2));
    assert.equal(r.rules.carcassTop - doorTop, r.rules.doorGap);
  }
});

test('CT-03: свесы отсчитываются от фасада и увеличивают общий габарит', () => {
  const r = calculate(project({ doors: 2, topOverhangSide: 20, topOverhangFront: 30 }));
  const top = r.assembly.instances.find(i => i.id === 'top-1');
  assert.deepEqual(top.size, { x: 840, y: 16, z: 450 + 30 });
  assert.equal(r.overall.width, 840);
  assert.equal(r.overall.depth, 450 + 30, 'глубина + свес спереди');
  // Без дверей свес спереди отсчитывается от той же передней плоскости.
  const plain = calculate(project({ topOverhangFront: 30 }));
  assert.equal(plain.overall.depth, 480);
});

test('CT-04: задняя стенка остаётся под столешницей при любом способе установки', () => {
  for (const backPanelMount of ['overlay', 'inset']) {
    const r = calculate(project({ backPanel: 'body', backPanelMount }));
    const back = r.assembly.instances.find(i => i.id === 'back-1');
    const top = r.assembly.instances.find(i => i.id === 'top-1');
    assert.equal(back.position.y + back.size.y / 2, top.position.y - top.size.y / 2,
      `стенка упирается в низ столешницы, ${backPanelMount}`);
  }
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
  // Цоколь утоплен на 50 мм с каждой стороны корпуса: 450 − 18 (фасад) − 2·50 − 2·2 кромки.
  assert.match(lines[1], /^"plinth";"Цоколь";"1";"696";"328";"16";"ЛДСП";"left, right, front, back";"";"OK"$/);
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
  assert.equal(r.assembly.instances.length, 5);
  assert.deepEqual(instanceById(r, 'plinth-1').position, { x: 0, y: 8, z: 0 });
  assert.deepEqual(instanceById(r, 'plinth-1').size, { x: 700, y: 16, z: 350 });
  assert.deepEqual(instanceById(r, 'side-left-1').position, { x: -392, y: 350, z: 0 });
  assert.deepEqual(instanceById(r, 'side-left-1').size, { x: 16, y: 668, z: 450 });
  assert.deepEqual(instanceById(r, 'side-right-1').position, { x: 392, y: 350, z: 0 });
  // Столешница во весь наружный габарит и лежит поверх боковин.
  assert.deepEqual(instanceById(r, 'top-1').position, { x: 0, y: 692, z: 0 });
  assert.deepEqual(instanceById(r, 'top-1').size, { x: 800, y: 16, z: 450 });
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
    assert.equal(box.maxX - box.minX, r.overall.width, JSON.stringify(overrides));
    assert.equal(box.maxY, r.bounds.height, JSON.stringify(overrides));
    assert.equal(box.minY, 0, 'цоколь стоит на полу: ' + JSON.stringify(overrides));
    // Сам корпус поднят на зазор: между полом и дном остаётся только цоколь.
    const carcass = r.assembly.instances.filter(i => i.partId !== 'plinth' && i.partId !== 'door');
    assert.equal(Math.min(...carcass.map(i => i.position.y - i.size.y / 2)), r.rules.floorGap, JSON.stringify(overrides));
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
    assert.deepEqual(d.size, { x: 397, y: 666, z: 16 });
    assert.equal(d.thicknessAxis, 'z');
    assert.equal(d.position.z, 217, 'дверь занимает передние 16 мм габарита: 225 − 8');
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
  assert.equal(partById(thin, 'side-left').length, 666);
  assert.equal(partById(thick, 'side-left').length, 663); // 668 − 5, кромка только снизу
  assert.equal(partById(thick, 'top').width, 440);        // 450 − 2·5
});

test('EB-03: закрытый торец становится открытым, когда соседняя деталь исчезает', () => {
  const withBack = partById(calculate(project({ backPanel: 'body' })), 'side-left');
  const withoutBack = partById(calculate(project()), 'side-left');
  assert.ok(!withBack.edge.includes('back'), 'задняя стенка закрывает задний торец боковины');
  assert.ok(withoutBack.edge.includes('back'), 'без стенки тот же торец открыт');
  // Верхний торец боковины закрыт столешницей — покрытие полное.
  const topSide = withoutBack.edges.find(e => e.side === 'top');
  assert.equal(topSide.coverage, 1);
  assert.deepEqual(topSide.closedBy, ['Столешница']);
  // Передний торец ничем не перекрыт.
  const frontSide = withoutBack.edges.find(e => e.side === 'front');
  assert.equal(frontSide.coverage, 0);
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
  const base = partById(calculate(project()), 'bottom');
  assert.deepEqual(base.edge, ['front', 'back']);
  assert.equal(base.length, 768);
  const r = calculate(withOverrides({}, { bottom: { left: true, right: true } }));
  const bottom = partById(r, 'bottom');
  assert.deepEqual(bottom.edge, ['left', 'right', 'front', 'back']);
  assert.equal(bottom.length, 764, 'две добавленные стороны уменьшают длину на 2·2 мм');
  assert.equal(bottom.width, 446);
});

test('OV-02: снятая вручную кромка возвращает размер', () => {
  const r = calculate(withOverrides({}, { top: { front: false, back: false } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.edge, ['left', 'right']);
  assert.equal(top.width, 450);
  assert.equal(partById(r, 'side-left').length, 666, 'другие детали не затрагиваются');
});

test('OV-03: расчётное значение сохраняется и помечается как переопределённое', () => {
  const r = calculate(withOverrides({}, { bottom: { left: true, front: false } }));
  const bottom = partById(r, 'bottom');
  assert.deepEqual(bottom.calculatedEdge, ['front', 'back'], 'правило R-007 не затирается');
  const bySide = Object.fromEntries(bottom.edges.map(e => [e.side, e]));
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
  assert.deepEqual(partById(second, 'side-left').edge, ['front', 'back']);
  assert.deepEqual(partById(second, 'side-left').calculatedEdge, ['bottom', 'front', 'back']);
});

test('OV-05: совпавшее с расчётом значение не считается правкой', () => {
  const r = calculate(withOverrides({}, { top: { front: true, back: true } }));
  const top = partById(r, 'top');
  assert.deepEqual(top.edge, ['left', 'right', 'front', 'back']);
  assert.ok(top.edges.every(e => !e.overridden));
  assert.equal(r.trace.find(t => t.id === 'R-011').result, 'нет правок');
});

test('OV-06: неизвестные детали и стороны игнорируются', () => {
  const r = calculate(withOverrides({}, { 'нет-такой': { left: true }, top: { 'нет-такой': true, nonsense: 'да' } }));
  assert.equal(r.valid, true);
  assert.deepEqual(partById(r, 'top').edge, ['left', 'right', 'front', 'back']);
});

test('OV-07: пустые и отсутствующие переопределения ничего не меняют', () => {
  const plain = calculate(project());
  for (const edgeOverrides of [undefined, {}, { top: {} }]) {
    assert.deepEqual(calculate(withOverrides({}, edgeOverrides)).parts, plain.parts);
  }
});

test('OV-08: ручная кромка не может съесть деталь', () => {
  // Внутренняя ширина 4 мм: без кромки по бокам дно проходит, с ручной кромкой места не остаётся.
  const fits = calculate(withOverrides({ width: 36, thickness: 16 }, {}));
  assert.equal(fits.valid, true);
  assert.equal(partById(fits, 'bottom').length, 4);
  const r = calculate(withOverrides({ width: 36, thickness: 16 }, { bottom: { left: true, right: true } }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some(w => w.code === 'PART_DOES_NOT_FIT'), r.warnings.map(w => w.code).join(','));
  assert.equal(r.parts.length, 0);
});

test('OV-09: в трассировке видно, что именно изменено вручную', () => {
  const r = calculate(withOverrides({}, { top: { front: false } }));
  const entry = r.trace.find(t => t.id === 'R-011');
  assert.equal(entry.result, '1 правка', 'в счётчике русское склонение');
  assert.equal(calculate(withOverrides({}, { top: { front: false, back: false } })).trace
    .find(t => t.id === 'R-011').result, '2 правки');
  assert.match(entry.explanation, /Столешница: front/);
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
    assert.equal(body[0].bottom, r.rules.floorGap, 'накладная дверь до цоколя, без нижнего просвета до дна');
    assert.equal(body[0].top, r.rules.carcassTop - gap, 'сверху дверь упирается в низ столешницы');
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

test('DR-06: фасад вписан в заданную глубину, корпус уступает ему место', () => {
  const r = calculate(project({ doors: 1 }));
  const door = r.assembly.instances.find(i => i.partId === 'door');
  // Передняя плоскость корпуса — это боковина: столешница с прошлого изменения выходит за неё,
  // поэтому мерить по ней больше нельзя.
  const carcass = r.assembly.instances.filter(i => ['side-left', 'side-right', 'bottom'].includes(i.partId));
  const carcassFront = Math.max(...carcass.map(i => i.position.z + i.size.z / 2));
  assert.equal(door.position.z - door.size.z / 2 - carcassFront, r.rules.doorStandoff, 'отступ фасада от передней плоскости корпуса');
  const depth = list => {
    const z = list.map(i => [i.position.z - i.size.z / 2, i.position.z + i.size.z / 2]);
    return Math.max(...z.map(a => a[1])) - Math.min(...z.map(a => a[0]));
  };
  // Корпус короче ровно на отступ и толщину двери — габарит изделия не меняется.
  assert.equal(depth(carcass), r.bounds.depth - r.rules.doorStandoff - 16, 'корпус уступает место фасаду');
  assert.equal(r.rules.carcassDepth, 432);
  assert.equal(depth(r.assembly.instances), r.bounds.depth, 'изделие остаётся в заданной глубине');
  assert.equal(door.position.z + door.size.z / 2, r.bounds.depth / 2, 'лицевая плоскость фасада — передняя плоскость изделия');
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
    // Фасад стоит в передних T мм габарита: отступ остаётся между ним и передней плоскостью корпуса.
    const carcassFront = Math.max(...r.assembly.instances
      .filter(i => ['side-left', 'side-right', 'bottom'].includes(i.partId))
      .map(i => i.position.z + i.size.z / 2));
    assert.equal(doors[0].position.z - doors[0].size.z / 2 - carcassFront, 4, 'отступ');
    assert.equal(doors[0].position.z + doors[0].size.z / 2, r.bounds.depth / 2, 'фасад вписан в габарит');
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

test('BP-01: стенка «в нахлёст» закрывает задние торцы корпуса', () => {
  const r = calculate(project({ backPanel: 'body' }));
  const back = partById(r, 'back');
  assert.equal(r.valid, true);
  assert.equal(r.rules.backPanelMount, 'overlay');
  assert.equal(back.material, 'ЛДСП');
  // Сверху стенку закрывает столешница: она доходит до задней плоскости изделия.
  assert.deepEqual(back.edge, ['left', 'right', 'bottom'], 'верхний торец закрыт столешницей');
  assert.equal(back.length, 796); // 800 − 2·2 мм кромки
  assert.equal(back.width, 666);  // корпус 668 − 2 мм кромки снизу, сверху кромка не нужна
  assert.equal(back.thickness, 16);
  // Корпус уступает стенке задние 16 мм габарита, но задний торец у него закрыт.
  assert.equal(r.rules.carcassDepth, 434);
  for (const id of ['side-left', 'side-right', 'bottom']) {
    const part = partById(r, id);
    assert.ok(!part.edge.includes('back'), `${id}: задний торец должен быть закрыт стенкой`);
    assert.equal(part.calculatedEdge.includes('back'), false);
    assert.equal(part.width, 432, `${id}: 434 − 2 мм кромки спереди`);
  }
  // Столешница лежит выше стенки, поэтому её задний торец остаётся видимым.
  assert.ok(partById(r, 'top').edge.includes('back'));
  // Стенка занимает задние 16 мм внутри габарита: общая глубина остаётся заданной.
  assert.equal(r.overall.depth, 450);
  assert.equal(partById(r, 'top').width, 446, 'столешница перекрывает весь габарит по глубине');
});

test('BP-02: оргалит тоньше корпуса и работает по тем же правилам', () => {
  const r = calculate(project({ backPanel: 'hardboard' }));
  const back = partById(r, 'back');
  assert.equal(back.material, 'Оргалит');
  assert.equal(back.thickness, 5);
  assert.equal(r.rules.backPanelThickness, 5);
  // Оргалит кромкой не закрывают: в раскрой идёт полный размер детали.
  assert.deepEqual(back.edge, [], 'оргалиту кромка не назначается');
  assert.equal(back.bandable, false);
  assert.equal(back.length, 800, 'без вычета кромки');
  assert.equal(back.width, 668, 'без вычета кромки: корпус 668 мм по высоте');
  assert.equal(partById(r, 'top').width, 446, 'столешница перекрывает весь габарит');
  assert.equal(r.overall.depth, 450, 'изделие остаётся в заданной глубине');
  assert.equal(r.rules.carcassDepth, 445, 'корпус уступает стенке 5 мм');
  assert.equal(partById(r, 'side-left').width, 443, '445 − 2 мм кромки спереди');
});

test('BP-03: изделие остаётся в заданной глубине при любом способе установки', () => {
  for (const material of ['body', 'hardboard']) {
    const overlay = calculate(project({ backPanel: material, backPanelMount: 'overlay' }));
    const inset = calculate(project({ backPanel: material, backPanelMount: 'inset' }));
    const none = calculate(project({ backPanel: 'none' }));
    const tb = overlay.rules.backPanelThickness;
    // Оргалит внутрь корпуса не ставят: установка приводится к единственно возможной.
    const allowsInset = BACK_PANELS[material].mounts.includes('inset');
    assert.equal(inset.rules.backPanelMount, allowsInset ? 'inset' : 'overlay', `${material}: установка по материалу`);
    assert.equal(backMountFor(BACK_PANELS[material], 'inset'), allowsInset ? 'inset' : 'overlay');
    // Толщину берём из результата: у варианта «тот же материал» она равна толщине корпуса.
    assert.equal(overlay.overall.depth, 450, `нахлёст ${material}: габарит не меняется`);
    assert.equal(inset.overall.depth, 450, `внутрь ${material}: габарит не меняется`);
    assert.equal(none.overall.depth, 450);
    // Меняется только корпус: в нахлёст стенка забирает задние tb мм, внутри — нет.
    assert.equal(overlay.rules.carcassDepth, 450 - tb, `нахлёст ${material}`);
    assert.equal(inset.rules.carcassDepth, allowsInset ? 450 : 450 - tb, `внутрь ${material}`);
    assert.equal(none.rules.carcassDepth, 450);
  }
  assert.equal(calculate(project({ backPanel: 'body' })).rules.backPanelThickness, 16);
  assert.equal(calculate(project({ backPanel: 'hardboard' })).rules.backPanelThickness, 5);
  // Недоступный материалу вариант не молчит: расчёт идёт в нахлёст и говорит об этом.
  const forced = calculate(project({ backPanel: 'hardboard', backPanelMount: 'inset' }));
  assert.equal(forced.valid, true);
  assert.ok(forced.warnings.some(w => w.code === 'BACK_MOUNT_NOT_SUPPORTED'), forced.warnings.map(w => w.code).join(','));
  assert.match(forced.warnings.find(w => w.code === 'BACK_MOUNT_NOT_SUPPORTED').message, /нахлёст/);
});

test('BP-04: неизвестный материал отклоняется, слишком толстая стенка — только для установки внутрь', () => {
  assert.equal(calculate(project({ backPanel: 'стекло' })).valid, false);
  const tooThick = calculate(project({ depth: 10, backPanel: 'body', backPanelMount: 'inset' }));
  assert.equal(tooThick.valid, false);
  assert.ok(tooThick.warnings.some(w => w.code === 'BACK_PANEL_TOO_THICK'), tooThick.warnings.map(w => w.code).join(','));
  // В нахлёсте стенка снаружи, но она всё равно забирает глубину из заданного габарита.
  const narrow = calculate(project({ depth: 10, backPanel: 'body', backPanelMount: 'overlay' }));
  assert.equal(narrow.valid, false);
  assert.ok(narrow.warnings.some(w => w.code === 'DEPTH_TOO_SMALL'), narrow.warnings.map(w => w.code).join(','));
  const badMount = calculate(project({ backPanel: 'body', backPanelMount: 'внахлёст' }));
  assert.equal(badMount.valid, false);
  assert.ok(badMount.warnings.some(w => w.code === 'INVALID_BACK_MOUNT'));
});

test('BP-05: установка внутрь прячет стенку и укорачивает полку на её толщину', () => {
  const overlay = calculate(project({ backPanel: 'body', shelfCount: 1, backPanelMount: 'overlay' }));
  const inset = calculate(project({ backPanel: 'body', shelfCount: 1, backPanelMount: 'inset' }));
  const back = partById(inset, 'back');
  assert.deepEqual(back.edge, [], 'стенка со всех сторон закрыта соседями — кромка не нужна');
  assert.equal(back.length, 768, 'между боковинами');
  assert.ok(partById(inset, 'side-left').edge.includes('back'), 'задний торец боковины снова открыт');
  // Стенка занимает задние 5 мм и в нахлёсте, и внутри, поэтому полка короче в обоих случаях.
  const none = calculate(project({ shelfCount: 1 }));
  const shelfNone = partById(none, 'shelf').width;
  const shelfOverlay = partById(overlay, 'shelf').width;
  const shelfInset = partById(inset, 'shelf').width;
  assert.equal(none.rules.shelfDepthAvailable, 450, 'без стенки полка идёт на всю глубину');
  assert.equal(overlay.rules.shelfDepthAvailable, 434, 'полка упирается в стенку');
  assert.equal(inset.rules.shelfDepthAvailable, 434, 'при установке внутрь — то же самое');
  assert.equal(shelfNone, 446, '450 − 2·2 мм кромки спереди и сзади');
  assert.equal(shelfOverlay, 432, '434 − 2 мм кромки спереди, сзади закрыто стенкой');
  assert.equal(shelfInset, 432);
  // Оргалит внутри корпуса не ставят: полка упирается в него только при установке в нахлёст.
  const hardboard = calculate(project({ backPanel: 'hardboard', shelfCount: 1 }));
  assert.equal(hardboard.rules.backPanelMount, 'overlay');
  assert.equal(hardboard.rules.shelfDepthAvailable, 445, '450 − 5 мм оргалита');
  assert.equal(partById(hardboard, 'shelf').width, 443);
});

test('CT-05: столешница накрывает заднюю стенку «в нахлёст» и закрывает её верхний торец', () => {
  for (const backPanel of ['body', 'hardboard']) {
    const r = calculate(project({ backPanel, backPanelMount: 'overlay' }));
    const tb = r.rules.backPanelThickness;
    const top = instanceById(r, 'top-1');
    const back = instanceById(r, 'back-1');
    // Задний край столешницы совпадает с задней плоскостью стенки — она вся под столешницей.
    assert.equal(top.position.z - top.size.z / 2, back.position.z - back.size.z / 2, `${backPanel}: задняя плоскость`);
    assert.equal(top.size.z, r.bounds.depth, `${backPanel}: столешница перекрывает весь габарит по глубине`);
    assert.equal(r.overall.depth, r.bounds.depth, `${backPanel}: изделие остаётся в заданной глубине`);
    assert.equal(top.position.y - top.size.y / 2, back.position.y + back.size.y / 2, `${backPanel}: стенка упирается в низ столешницы`);
    // Верхний торец стенки закрыт столешницей — кромка там не нужна.
    const topEdge = partById(r, 'back').edges.find(e => e.side === 'top');
    assert.equal(topEdge.closed, true, `${backPanel}: верх стенки закрыт`);
    assert.deepEqual(topEdge.closedBy, ['Столешница']);
    assert.ok(!partById(r, 'back').edge.includes('top'));
    // Снизу и с боков стенка по-прежнему открыта.
    // Снизу стенка открыта: кромка по ней нужна, если материал кромится (у оргалита — нет).
    assert.equal(partById(r, 'back').edges.find(e => e.side === 'bottom').closed, false);
    if (r.rules.backPanelBandable) assert.ok(partById(r, 'back').edge.includes('bottom'));
    else assert.deepEqual(partById(r, 'back').edge, [], 'оргалит не кромится');
  }
  // Без стенки столешница остаётся по глубине корпуса.
  const plain = calculate(project());
  assert.equal(instanceById(plain, 'top-1').size.z, 450);
});

test('CT-06: при установке стенки внутрь столешница не выходит за габарит', () => {
  const r = calculate(project({ backPanel: 'body', backPanelMount: 'inset' }));
  const top = instanceById(r, 'top-1');
  assert.equal(top.size.z, 450, 'стенка внутри, столешница по глубине корпуса');
  assert.equal(top.position.z - top.size.z / 2, -225);
  assert.equal(r.overall.depth, 450);
  const back = partById(r, 'back');
  assert.deepEqual(back.edge, [], 'стенка закрыта со всех четырёх сторон');
});

test('SD-01: глубина полки задаётся от задней стенки вперёд', () => {
  const full = calculate(project({ shelfCount: 1 }));
  const half = calculate(project({ shelfCount: 1, shelfDepthMode: 'half' }));
  const third = calculate(project({ shelfCount: 1, shelfDepthMode: 'third' }));
  assert.equal(instanceById(full, 'shelf-1').size.z, 450);
  assert.equal(instanceById(half, 'shelf-1').size.z, 225);
  assert.equal(instanceById(third, 'shelf-1').size.z, 150);
  // Полка всегда начинается от задней плоскости корпуса: задний край не двигается.
  for (const r of [full, half, third]) {
    assert.equal(instanceById(r, 'shelf-1').position.z - instanceById(r, 'shelf-1').size.z / 2, -225);
  }
  // Передний торец остаётся открытым и кромится, задний закрыт только стенкой.
  assert.deepEqual(partById(half, 'shelf').edge, ['front', 'back']);
  assert.equal(partById(half, 'shelf').width, 221, '225 − 2·2 мм кромки спереди и сзади');
  assert.equal(half.rules.shelfDepth, 225);
  assert.equal(half.rules.shelfDepthModes[0], 'half');
});

test('SD-02: своя глубина полки берётся из параметров и проверяется', () => {
  const custom = calculate(project({ shelfCount: 1, shelfDepthMode: 'custom', shelfDepth: 300 }));
  assert.equal(instanceById(custom, 'shelf-1').size.z, 300);
  assert.equal(custom.rules.shelfDepth, 300);
  // Глубже доступного нельзя: полка упёрлась бы в переднюю плоскость корпуса.
  const tooDeep = calculate(project({ shelfCount: 1, shelfDepthMode: 'custom', shelfDepth: 500 }));
  assert.equal(tooDeep.valid, false);
  assert.ok(tooDeep.warnings.some(w => w.code === 'SHELF_DEPTH_TOO_BIG'), tooDeep.warnings.map(w => w.code).join(','));
  const negative = calculate(project({ shelfCount: 1, shelfDepthMode: 'custom', shelfDepth: -10 }));
  assert.equal(negative.valid, false);
  assert.ok(negative.warnings.some(w => w.code === 'INVALID_SHELF_DEPTH'));
  // Пустое значение не ломает расчёт: считаем, что глубина ещё не задана.
  assert.equal(calculate(project({ shelfCount: 1, shelfDepthMode: 'custom', shelfDepth: null })).rules.shelfDepth, 450);
  assert.equal(calculate(project({ shelfCount: 1, shelfDepthMode: 'половинка' })).valid, false);
});

test('SD-03: доступная глубина учитывает заднюю стенку и вкладную дверь', () => {
  const insetBack = calculate(project({ shelfCount: 1, backPanel: 'body', backPanelMount: 'inset' }));
  assert.equal(insetBack.rules.shelfDepthAvailable, 434, '450 − 16 мм стенки');
  assert.equal(instanceById(insetBack, 'shelf-1').size.z, 434);
  const insetDoor = calculate(project({ shelfCount: 1, doors: 1, doorMount: 'inset' }));
  assert.equal(insetDoor.rules.shelfDepthAvailable, 432, '450 − 16 мм двери − 2 мм зазора');
  assert.equal(instanceById(insetDoor, 'shelf-1').size.z, 432);
  // Полка останавливается перед дверью с тем же зазором, что оставлен по периметру фасада.
  const gap = getTemplate('cabinet-base').rules.doorInsetGap;
  assert.equal(gap, 2, 'зазор до двери задаётся правилом шаблона');
  const shelfFront = instanceById(insetDoor, 'shelf-1').position.z + instanceById(insetDoor, 'shelf-1').size.z / 2;
  const doorBack = instanceById(insetDoor, 'door-1').position.z - instanceById(insetDoor, 'door-1').size.z / 2;
  assert.equal(doorBack - shelfFront, gap, 'передний торец не трёт по фасаду');
  // Накладная дверь стоит снаружи с отступом, поэтому до полки остаётся тот же зазор.
  const overlayDoor = calculate(project({ shelfCount: 1, doors: 1 }));
  const overlayShelfFront = instanceById(overlayDoor, 'shelf-1').position.z + instanceById(overlayDoor, 'shelf-1').size.z / 2;
  const overlayDoorBack = instanceById(overlayDoor, 'door-1').position.z - instanceById(overlayDoor, 'door-1').size.z / 2;
  assert.equal(overlayDoorBack - overlayShelfFront, gap, 'накладной фасад стоит с отступом от корпуса');
  const both = calculate(project({ shelfCount: 1, doors: 1, doorMount: 'inset', backPanel: 'body', backPanelMount: 'inset', shelfDepthMode: 'half' }));
  assert.equal(both.rules.shelfDepthAvailable, 416, '450 − 16 − 16 − 2');
  assert.equal(instanceById(both, 'shelf-1').size.z, 208, 'половина от 416, округлённая');
  // Дверей две или одна — полку это не меняет: занимаемая толщина одна и та же.
  assert.equal(calculate(project({ shelfCount: 1, doors: 2, doorMount: 'inset' })).rules.shelfDepthAvailable, 432);
});

test('SD-04: глубина полки не меняет высоты и не ломает кромку', () => {
  for (const mode of ['full', 'half', 'third', 'custom']) {
    const r = calculate(project({ shelfCount: 2, shelfDepthMode: mode, shelfDepth: 200 }));
    assert.equal(r.valid, true, mode);
    const shelves = r.assembly.instances.filter(i => i.partId === 'shelf');
    assert.equal(shelves.length, 2, mode);
    assert.equal(r.parts.length, 6, mode);
    for (const s of shelves) assert.ok(s.size.z > 0, mode);
  }
  assert.equal(calculate(project({ shelfCount: 0, shelfDepthMode: 'half' })).parts.some(p => p.id === 'shelf'), false);
});

test('SH-01: закреплённая полка раздвигает соседей, а не ломает расчёт', () => {
  const T = 16;
  // Верх полки: в расчёте полка задана центром, поэтому к центру добавляем половину толщины.
  const tops = r => r.assembly.instances.filter(i => i.partId.startsWith('shelf'))
    .map(i => Math.round(i.position.y + i.size.y / 2)).sort((a, b) => a - b);
  const auto = calculate(project({ shelfCount: 3 }));
  assert.deepEqual(tops(auto), [199, 333, 467], 'без ввода полки стоят равномерно по зоне');
  // Полку передвинули в середину: соседи разъезжаются по свободному месту, а не упираются в неё.
  const moved = calculate(project({ shelfCount: 3, shelfHeights: [null, 350] }));
  assert.equal(moved.valid, true, moved.warnings.map(w => w.code).join(','));
  assert.deepEqual(tops(moved), [241, 350, 442], 'закреплённая стоит там, где сказано');
  assert.ok(tops(moved)[0] < 350 - T && tops(moved)[2] > 350 + T, 'соседи отошли от закреплённой');
  // Две закреплённые полки делят зону на три отрезка, свободная уходит в самый длинный.
  const both = calculate(project({ shelfCount: 3, shelfHeights: [200, null, 500] }));
  assert.equal(both.valid, true, both.warnings.map(w => w.code).join(','));
  assert.deepEqual(tops(both), [200, 350, 500]);
  // Нижняя полка у самого низа: соседи поднимаются выше.
  const low = calculate(project({ shelfCount: 3, shelfHeights: [140] }));
  assert.equal(low.valid, true, low.warnings.map(w => w.code).join(','));
  assert.equal(tops(low)[0], 140);
  // Границы зоны по-прежнему проверяются.
  assert.equal(calculate(project({ shelfCount: 3, shelfHeights: [130] })).valid, false);
  assert.equal(calculate(project({ shelfCount: 3, shelfHeights: [540] })).valid, false);
  // Настоящее пересечение остаётся ошибкой и называет обе полки.
  const tight = calculate(project({ shelfCount: 3, shelfHeights: [300, 310, 320] }));
  assert.equal(tight.valid, false);
  const overlap = tight.warnings.find(w => w.code === 'SHELVES_OVERLAP');
  assert.ok(overlap, tight.warnings.map(w => w.code).join(','));
  assert.match(overlap.message, /Полка 1 \(\d+ мм\) и полка 2/);
});

test('SH-02: полки нумеруются сверху вниз', () => {
  // Высоты полок по номерам: № 1 — верхняя, дальше вниз.
  const byNumber = r => r.assembly.instances.filter(i => i.partId.startsWith('shelf'))
    .map(i => ({ number: i.shelfIndex + 1, top: Math.round(i.position.y + i.size.y / 2) }))
    .sort((a, b) => a.number - b.number);
  const auto = calculate(project({ shelfCount: 3 }));
  assert.deepEqual(byNumber(auto).map(s => s.top), [467, 333, 199], 'без ввода № 1 — самая верхняя');
  assert.deepEqual(auto.rules.shelfOrder, [2, 1, 0], 'снизу вверх стоят № 3, № 2, № 1');
  // Номер — это имя полки, а не место: закреплённая высота остаётся за своим номером.
  const pinned = calculate(project({ shelfCount: 3, shelfHeights: [450, null, 200] }));
  assert.equal(pinned.valid, true, pinned.warnings.map(w => w.code).join(','));
  assert.deepEqual(byNumber(pinned).map(s => s.top), [450, 325, 200], '№ 1 закрепили сверху, № 3 снизу');
  // Глубина и номер детали едут за номером полки: shelf-1 — верхняя деталь.
  const depths = calculate(project({ shelfCount: 3, shelfDepthModes: ['full', 'custom', 'half'], shelfDepths: [null, 300, null] }));
  assert.deepEqual(depths.rules.shelfDepths, [450, 300, 225], 'глубины выданы по номерам полок');
  const top = instanceById(depths, 'shelf-1'), bottom = instanceById(depths, 'shelf-3');
  assert.ok(top.position.y > bottom.position.y, 'shelf-1 стоит выше shelf-3');
  assert.equal(top.size.z, 450, 'у верхней полки глубина её номера');
});

test('SD-05: глубина задаётся для каждой полки отдельно', () => {
  const r = calculate(project({ shelfCount: 3, shelfDepthModes: ['full', 'custom', 'half'], shelfDepths: [null, 300, null] }));
  assert.equal(r.valid, true, r.warnings.map(w => w.message).join(' | '));
  assert.deepEqual(r.rules.shelfDepths, [450, 300, 225], 'у каждой полки своя глубина');
  assert.deepEqual(r.rules.shelfDepthModes, ['full', 'custom', 'half']);
  assert.equal(instanceById(r, 'shelf-1').size.z, 450);
  assert.equal(instanceById(r, 'shelf-2').size.z, 300);
  assert.equal(instanceById(r, 'shelf-3').size.z, 225);
  // Отсчёт у всех один — от задней плоскости внутреннего пространства.
  for (const i of [1, 2, 3]) {
    const shelf = instanceById(r, `shelf-${i}`);
    assert.equal(shelf.position.z - shelf.size.z / 2, -225, `полка ${i} начинается сзади`);
  }
  // Полки разной глубины — разные позиции спецификации, а не одна усреднённая.
  const rows = r.parts.filter(p => p.id.startsWith('shelf'));
  assert.equal(rows.length, 3, 'три разные глубины — три позиции');
  assert.deepEqual(rows.map(p => p.width), [446, 296, 221], '450 − 4, 300 − 4, 225 − 4 мм кромки');
  assert.deepEqual(rows.map(p => p.quantity), [1, 1, 1]);
  // Одинаковая глубина по-прежнему сворачивается в одну позицию.
  const same = calculate(project({ shelfCount: 2, shelfDepthModes: ['half', 'half'] }));
  const sameRows = same.parts.filter(p => p.id.startsWith('shelf'));
  assert.equal(sameRows.length, 1, 'две одинаковые полки — одна позиция');
  assert.equal(sameRows[0].quantity, 2);
  // Общее значение действует на все полки, пока своему номеру не задано своё.
  assert.deepEqual(calculate(project({ shelfCount: 2, shelfDepthMode: 'third' })).rules.shelfDepths, [150, 150]);
  assert.deepEqual(calculate(project({ shelfCount: 2, shelfDepthMode: 'third', shelfDepthModes: ['full'] })).rules.shelfDepths, [450, 150]);
  // Значения полок, которых больше нет, расчёт не портят.
  const trimmed = calculate(project({ shelfCount: 1, shelfDepthModes: ['full', 'custom'], shelfDepths: [null, 900] }));
  assert.equal(trimmed.valid, true, 'лишние значения игнорируются');
  // Ошибка называет номер полки, к которой относится.
  const bad = calculate(project({ shelfCount: 2, shelfDepthModes: ['full', 'custom'], shelfDepths: [null, 900] }));
  assert.equal(bad.valid, false);
  assert.match(bad.warnings.find(w => w.code === 'SHELF_DEPTH_TOO_BIG').message, /полки 2/);
});

test('SD-06: съёмная полка упирается в заднюю стенку, но кромится и сзади', () => {
  // Установку внутрь проверяем на ЛДСП: оргалит ставят только в нахлёст.
  const back = { backPanel: 'body', backPanelMount: 'inset' };
  const removable = calculate(project({ shelfCount: 1, shelfRemovable: true, ...back }));
  const fixed = calculate(project({ shelfCount: 1, ...back }));
  const shelfRear = r => { const s = instanceById(r, 'shelf-1'); return s.position.z - s.size.z / 2; };
  const backFront = r => { const b = instanceById(r, 'back-1'); return b.position.z + b.size.z / 2; };
  // Дополнительного зазора сзади нет: полка доходит до стенки вплотную.
  assert.equal(shelfRear(removable), backFront(removable), 'съёмная полка упирается в стенку');
  assert.equal(shelfRear(fixed), backFront(fixed), 'стационарная тоже');
  // Зато кромка на заднем торце есть: полка вынимается, торец должен быть закрыт.
  assert.deepEqual(partById(removable, 'shelf').edge, ['left', 'right', 'front', 'back'], 'съёмную кромят по кругу');
  assert.deepEqual(partById(fixed, 'shelf').edge, ['front'], 'стационарную сзади закрывает стенка');
  // Боковой зазор у съёмной полки остаётся: она вынимается вперёд, а не вбок.
  const gap = removable.rules.removableShelfGap;
  assert.equal(instanceById(removable, 'shelf-1').size.x, instanceById(fixed, 'shelf-1').size.x - 2 * gap);
  // Без стенки задний торец у стационарной полки открыт и кромится обеими правилами.
  const openBack = calculate(project({ shelfCount: 1, backPanel: 'none' }));
  assert.deepEqual(partById(openBack, 'shelf').edge, ['front', 'back']);
});

test('DM-01: вкладная дверь считается от проёма с зазором 2 мм по кругу', () => {
  const gap = getTemplate('cabinet-base').rules.doorInsetGap;
  assert.equal(gap, 2, 'зазор задаётся правилом шаблона');
  for (const doors of [1, 2]) {
    const r = calculate(project({ doors, doorMount: 'inset' }));
    assert.equal(r.valid, true);
    const list = r.assembly.instances.filter(i => i.partId === 'door')
      .map(i => ({
        left: i.position.x - i.size.x / 2, right: i.position.x + i.size.x / 2,
        bottom: i.position.y - i.size.y / 2, top: i.position.y + i.size.y / 2,
        front: i.position.z + i.size.z / 2, back: i.position.z - i.size.z / 2
      }))
      .sort((a, b) => a.left - b.left);
    // Проём: между внутренними плоскостями боковин (T = 16 мм), между верхом дна и низом столешницы.
    assert.equal(list[0].left, -(r.bounds.width / 2 - 16) + gap, 'зазор до левой боковины');
    assert.equal(list.at(-1).right, r.bounds.width / 2 - 16 - gap, 'зазор до правой боковины');
    assert.equal(list[0].bottom, r.rules.floorGap + 16 + gap, 'зазор от верха дна');
    assert.equal(list[0].top, r.rules.carcassTop - gap, 'зазор до низа столешницы');
    for (let i = 1; i < list.length; i++) {
      assert.equal(list[i].left - list[i - 1].right, r.rules.doorGapBetween, `зазор между дверями ${i} и ${i + 1}`);
    }
    // Дверь утоплена: её лицевая плоскость вровень с передней плоскостью корпуса.
    assert.equal(list[0].front, r.bounds.depth / 2, 'лицевая плоскость вровень с корпусом');
    assert.equal(list[0].back, r.bounds.depth / 2 - 16, 'дверь занимает передние T мм проёма');
    assert.equal(r.overall.depth, r.bounds.depth, 'наружная глубина не меняется');
  }
});

test('DM-02: вкладная дверь меньше накладной ровно на то, что видно в раскрое', () => {
  const overlay = calculate(project({ doors: 1 }));
  const inset = calculate(project({ doors: 1, doorMount: 'inset' }));
  const overlayDoor = partById(overlay, 'door');
  const insetDoor = partById(inset, 'door');
  // По ширине разница — две толщины боковин, по высоте — толщина дна.
  assert.equal(overlayDoor.length - insetDoor.length, 2 * 16, 'накладная считается от наружной ширины');
  assert.equal(overlayDoor.width - insetDoor.width, 18, 'накладная до цоколя; вкладная выше дна на2мм');
  assert.equal(insetDoor.length, 764 - 4, 'проём 768 − 2·2 зазора − 2·2 кромки');
  assert.equal(insetDoor.width, 648 - 4, 'проём (684 − 16 − 16) − 2·2 зазора − 2·2 кромки');
  assert.deepEqual(insetDoor.edge, ['left', 'right', 'top', 'bottom'], 'круговой зазор оставляет все торцы открытыми');
  assert.equal(insetDoor.doorMount, 'inset');
  assert.equal(inset.rules.doorMount, 'inset');
  assert.equal(overlay.rules.doorMount, 'overlay');
});

test('DM-03: столешница накрывает и вкладной фасад', () => {
  const r = calculate(project({ doors: 2, doorMount: 'inset', topOverhangFront: 30 }));
  const top = instanceById(r, 'top-1');
  const doorFront = Math.max(...r.assembly.instances.filter(i => i.partId === 'door').map(i => i.position.z + i.size.z / 2));
  assert.equal(top.position.z + top.size.z / 2, doorFront + 30, 'свес спереди отсчитывается от лицевой плоскости');
  assert.equal(doorFront, r.bounds.depth / 2);
  assert.equal(r.overall.depth, r.bounds.depth + 30);
});

test('DM-04: неизвестный способ установки дверей отклоняется', () => {
  const bad = calculate(project({ doors: 1, doorMount: 'утопленная' }));
  assert.equal(bad.valid, false);
  assert.ok(bad.warnings.some(w => w.code === 'INVALID_DOOR_MOUNT'));
  // Без дверей способ установки на расчёт не влияет.
  assert.equal(calculate(project({ doorMount: 'inset' })).valid, true);
  assert.equal(calculate(project({ doorMount: 'inset' })).parts.some(p => p.id === 'door'), false);
});

test('DM-05: дверь, не помещающаяся в проём, отклоняется', () => {
  // Проём 4 мм на две двери с зазорами: ни одна не помещается.
  const narrow = calculate(project({ width: 36, doors: 2, doorMount: 'inset' }));
  assert.equal(narrow.valid, false);
  assert.ok(narrow.warnings.some(w => w.code === 'DOORS_DO_NOT_FIT'), narrow.warnings.map(w => w.code).join(','));
  // По высоте: между дном и столешницей меньше двух зазоров.
  const tight = calculate(project({ height: 50, doors: 1, doorMount: 'inset' }));
  assert.equal(tight.valid, false);
  assert.ok(tight.warnings.some(w => w.code === 'DOORS_DO_NOT_FIT'), tight.warnings.map(w => w.code).join(','));
  // Накладная дверь при тех же габаритах помещается: она считается от наружной ширины.
  assert.equal(calculate(project({ height: 50, doors: 1, doorMount: 'overlay' })).valid, true);
});

test('DM-06: трассировка объясняет установку фасада', () => {
  const inset = calculate(project({ doors: 1, doorMount: 'inset' }));
  const entry = inset.trace.find(t => t.id === 'R-016');
  assert.equal(entry.target, 'doorMount');
  assert.match(entry.explanation, /проём/);
  assert.match(entry.explanation, /2 мм/);
  assert.match(inset.trace.find(t => t.id === 'R-006').formula, /W − 2T/);
  const overlay = calculate(project({ doors: 1 }));
  assert.match(overlay.trace.find(t => t.id === 'R-016').explanation, /накладная/i);
  assert.equal(overlay.trace.find(t => t.id === 'R-016').result, 'Накладная — на корпус');
});

test('OB-01: изделие остаётся в заданном габарите при любой комплектации', () => {
  const combos = [{}, { backPanel: 'hardboard' }, { backPanel: 'body' }, { backPanel: 'body', backPanelMount: 'inset' },
    { doors: 1 }, { doors: 2 }, { doors: 2, doorMount: 'inset' },
    { backPanel: 'hardboard', doors: 2, shelfCount: 2 }, { topOverhangFront: 30, doors: 1 }];
  for (const overrides of combos) {
    const r = calculate(project(overrides));
    assert.equal(r.valid, true, JSON.stringify(overrides));
    const front = r.bounds.depth / 2 + (overrides.topOverhangFront ?? 0);
    assert.equal(r.overall.depth, r.bounds.depth + (overrides.topOverhangFront ?? 0), JSON.stringify(overrides));
    assert.equal(r.overall.width, r.bounds.width, JSON.stringify(overrides));
    assert.equal(r.overall.height, r.bounds.height, JSON.stringify(overrides));
    // Ни одна деталь не выходит за заднюю и переднюю плоскости изделия.
    for (const i of r.assembly.instances) {
      assert.ok(i.position.z - i.size.z / 2 >= -r.bounds.depth / 2 - 1e-9, `${JSON.stringify(overrides)}: ${i.id} вылез назад`);
      assert.ok(i.position.z + i.size.z / 2 <= front + 1e-9, `${JSON.stringify(overrides)}: ${i.id} вылез вперёд`);
    }
  }
});

test('OB-02: корпус уступает место тому, что выступает за него', () => {
  assert.equal(calculate(project()).rules.carcassDepth, 450, 'пустой корпус во всю глубину');
  assert.equal(calculate(project({ backPanel: 'hardboard' })).rules.carcassDepth, 445, 'стенка в нахлёст забирает 5 мм');
  assert.equal(calculate(project({ backPanel: 'hardboard', backPanelMount: 'inset' })).rules.carcassDepth, 445, 'оргалит ставят только в нахлёст');
  assert.equal(calculate(project({ backPanel: 'body', backPanelMount: 'inset' })).rules.carcassDepth, 450, 'стенка внутри корпуса');
  assert.equal(calculate(project({ doors: 1 })).rules.carcassDepth, 432, 'накладной фасад: 450 − 2 − 16');
  assert.equal(calculate(project({ doors: 1, doorMount: 'inset' })).rules.carcassDepth, 450, 'вкладной фасад сидит в проёме');
  assert.equal(calculate(project({ backPanel: 'hardboard', doors: 2 })).rules.carcassDepth, 427, 'стенка 5 + фасад 18');
  assert.equal(calculate(project({ backPanel: 'hardboard', backPanelMount: 'inset', doors: 2 })).rules.carcassDepth, 427, 'оргалит и в нахлёст забирает свои 5 мм');
  assert.equal(calculate(project({ backPanel: 'body', backPanelMount: 'inset', doors: 2 })).rules.carcassDepth, 432, 'стенка внутри, фасад снаружи');
});

test('OB-03: глубина меньше суммы выступающих элементов отклоняется', () => {
  const r = calculate(project({ depth: 20, backPanel: 'body', doors: 1 }));
  assert.equal(r.valid, false);
  const error = r.warnings.find(w => w.code === 'DEPTH_TOO_SMALL');
  assert.ok(error, r.warnings.map(w => w.code).join(','));
  assert.match(error.message, /задняя стенка 16 мм/);
  assert.match(error.message, /накладной фасад 18 мм/);
  // Корпусу остаётся слишком мало: кромка по обоим торцам съедает остаток.
  const thin = calculate(project({ depth: 35, backPanel: 'body', doors: 1 }));
  assert.equal(thin.valid, false);
  assert.ok(thin.warnings.some(w => w.code === 'PART_DOES_NOT_FIT'), thin.warnings.map(w => w.code).join(','));
  assert.equal(calculate(project({ depth: 40, backPanel: 'body', doors: 1 })).valid, true);
});

test('BP-06: оргалит не кромится, ЛДСП кромится', () => {
  const hardboard = calculate(project({ backPanel: 'hardboard' }));
  const body = calculate(project({ backPanel: 'body' }));
  assert.equal(hardboard.rules.backPanelBandable, false);
  assert.equal(body.rules.backPanelBandable, true);
  assert.equal(partById(hardboard, 'back').bandable, false);
  assert.deepEqual(partById(hardboard, 'back').edge, [], 'оргалиту кромка не назначается');
  assert.deepEqual(partById(body, 'back').edge, ['left', 'right', 'bottom'], 'ЛДСП кромится по открытым торцам');
  // Размер в раскрой у оргалита не уменьшается на кромку.
  assert.equal(partById(hardboard, 'back').length - partById(body, 'back').length, 4, '800 против 796');
  assert.equal(partById(hardboard, 'back').width - partById(body, 'back').width, 2, '668 против 666');
  // Ручная правка не включает кромку на материал, который её не держит.
  const forced = calculate({ ...project({ backPanel: 'hardboard' }), edgeOverrides: { back: { left: true, right: true } } });
  assert.deepEqual(partById(forced, 'back').edge, [], 'правило материала сильнее ручной правки');
  assert.ok(partById(forced, 'back').edges.every(e => e.overridden === false));
  assert.ok(partById(forced, 'back').edges.every(e => /не кромится/.test(e.reason)));
});

test('OB-04: в трассировке видно, что габарит выдержан', () => {
  const r = calculate(project({ backPanel: 'hardboard', doors: 1 }));
  const entry = r.trace.find(t => t.id === 'R-018');
  assert.equal(entry.target, 'overall');
  assert.equal(entry.result, 'корпус 427 мм из 450 мм');
  assert.match(entry.explanation, /задняя стенка 5 мм/);
  assert.match(entry.explanation, /накладной фасад 18 мм/);
  assert.match(entry.explanation, /внешний габарит/);
  const empty = calculate(project()).trace.find(t => t.id === 'R-018');
  assert.equal(empty.result, 'корпус 450 мм из 450 мм');
});

test('VL-08: ведомость фурнитуры — по 2 петли на дверь (R-019)', () => {
  const withDoors = calculate(project({ doors: 2 }));
  assert.equal(withDoors.hardware.length, 1);
  assert.equal(withDoors.hardware[0].quantity, 4, '2 двери × 2 петли');
  assert.match(withDoors.hardware[0].name, /Петля/);
  const entry = withDoors.trace.find(t => t.id === 'R-019');
  assert.equal(entry.applied, true);
  assert.equal(entry.result, '4 шт');
  assert.deepEqual(calculate(project({ doors: 0 })).hardware, [], 'без дверей фурнитуры нет');
});
