const SCHEMA_VERSION = 1;
const RULES_VERSION = '0.5.0';

export const PRODUCT_TEMPLATES = {
  'cabinet-base': {
    id: 'cabinet-base', name: 'Тумбочка', status: 'ready',
    rules: { floorGap: 16, floorGapRule: 'R-001', doorGap: 2, edgeThickness: 2, removableShelfGap: 2 }
  },
  reception: { id: 'reception', name: 'Стойка ресепшен', status: 'stub' },
  doors: { id: 'doors', name: 'Двери', status: 'stub' },
  wardrobe: { id: 'wardrobe', name: 'Шкаф', status: 'stub' }
};

export const DEFAULT_PROJECT = {
  id: crypto.randomUUID(), name: 'Новая тумба', schemaVersion: SCHEMA_VERSION,
  rulesVersion: RULES_VERSION, template: 'cabinet-base',
  parameters: {
    width: 800, height: 700, depth: 450, thickness: 16,
    floorGap: PRODUCT_TEMPLATES['cabinet-base'].rules.floorGap,
    doors: 0, shelf: false, shelfRemovable: false,
    edgeThickness: PRODUCT_TEMPLATES['cabinet-base'].rules.edgeThickness
  },
  edgeOverrides: {}
};

export function getTemplate(templateId) { return PRODUCT_TEMPLATES[templateId] || PRODUCT_TEMPLATES['cabinet-base']; }

export function validateInput(parameters) {
  const errors = [], warnings = [];
  for (const key of ['width','height','depth','thickness']) {
    if (!Number.isFinite(parameters[key]) || parameters[key] <= 0) errors.push({ level:'error', code:'INVALID_VALUE', parameter:key, message:`${key}: значение должно быть больше нуля.` });
  }
  if (!Number.isInteger(parameters.doors) || parameters.doors < 0 || parameters.doors > 2) errors.push({ level:'error', code:'INVALID_DOORS', parameter:'doors', message:'Количество дверей должно быть от 0 до 2.' });
  if (!Number.isFinite(parameters.floorGap) || parameters.floorGap < 0) errors.push({ level:'error', code:'INVALID_GAP', parameter:'floorGap', message:'Зазор снизу не может быть отрицательным.' });
  if (!Number.isFinite(parameters.edgeThickness) || parameters.edgeThickness < 2 || parameters.edgeThickness > 5) errors.push({ level:'error', code:'INVALID_EDGE', parameter:'edgeThickness', message:'Толщина кромки должна быть от 2 до 5 мм.' });
  if (Number.isFinite(parameters.height) && Number.isFinite(parameters.floorGap) && parameters.height <= parameters.floorGap) errors.push({ level:'error', code:'GAP_EXCEEDS_HEIGHT', parameter:'floorGap', message:'Зазор не может быть равен или больше общей высоты.' });
  if (Number.isFinite(parameters.width) && Number.isFinite(parameters.thickness) && parameters.width - 2*parameters.thickness <= 0) errors.push({ level:'error', code:'INNER_WIDTH_NOT_POSITIVE', parameter:'width', message:`Внутренняя ширина должна быть больше нуля: при ширине ${parameters.width} мм две боковины по ${parameters.thickness} мм не оставляют места для верха и дна.` });
  if (Number.isFinite(parameters.width) && Number.isFinite(parameters.thickness) && parameters.width - 2*parameters.thickness > 0 && parameters.thickness >= parameters.width / 4) warnings.push({ level:'warning', code:'THICKNESS_LARGE', parameter:'thickness', message:'Толщина материала занимает значительную часть ширины.' });
  return { errors, warnings };
}

function part(id, name, quantity, length, width, thickness, trace, extra = {}) {
  return { id, name, quantity, length, width, thickness, material:'ЛДСП', edge:[], note:'', trace, ...extra };
}

const AXES = ['x', 'y', 'z'];
const SIDE_BY_DIRECTION = { '+x':'right', '-x':'left', '+y':'top', '-y':'bottom', '+z':'front', '-z':'back' };

// Экземпляр сборки задаётся занимаемым объёмом (min/max) в миллиметрах.
// Начало координат — центр основания изделия на уровне пола: X = ширина, Y = высота, Z = глубина.
// Ось толщины — та, вдоль которой размер равен толщине материала.
// Минимальный размер использовать нельзя: узкая дверь оказалась бы «повёрнутой».
function thicknessAxisOf(size, materialThickness) {
  const matching = AXES.filter(axis => Math.abs(size[axis] - materialThickness) < EPS);
  if (matching.length === 1) return matching[0];
  return AXES.reduce((acc, axis) => (size[axis] < size[acc] ? axis : acc), 'x');
}

function instance(id, partId, name, min, max, materialThickness, extra = {}) {
  const lo = { x:min[0], y:min[1], z:min[2] }, hi = { x:max[0], y:max[1], z:max[2] };
  const size = { x:hi.x - lo.x, y:hi.y - lo.y, z:hi.z - lo.z };
  return { id, partId, name, min: lo, max: hi, size, thicknessAxis: thicknessAxisOf(size, materialThickness), ...extra };
}

function buildInstances(p, template, g) {
  const halfW = p.width / 2, halfD = p.depth / 2, T = p.thickness, C = p.floorGap, H = p.height;
  const innerHalf = g.innerWidth / 2;
  const list = [
    instance('side-left-1', 'side-left', 'Боковина левая', [-halfW, C, -halfD], [-halfW + T, C + g.bodyHeight, halfD], T),
    instance('side-right-1', 'side-right', 'Боковина правая', [halfW - T, C, -halfD], [halfW, C + g.bodyHeight, halfD], T),
    instance('top-1', 'top', 'Верх', [-innerHalf, H - T, -halfD], [innerHalf, H, halfD], T),
    instance('bottom-1', 'bottom', 'Дно', [-innerHalf, C, -halfD], [innerHalf, C + T, halfD], T)
  ];
  if (p.shelf) {
    const gap = p.shelfRemovable ? template.rules.removableShelfGap : 0;
    const y0 = C + g.bodyHeight / 2 - T / 2;
    list.push(instance('shelf-1', 'shelf', p.shelfRemovable ? 'Полка съёмная' : 'Полка',
      [-innerHalf + gap, y0, -halfD], [innerHalf - gap, y0 + T, halfD], T, { shelfRemovable: p.shelfRemovable }));
  }
  if (p.doors > 0) {
    const gap = template.rules.doorGap;
    const doorHeight = g.bodyHeight - 2 * gap;
    const doorWidth = (g.innerWidth - 2 * gap - (p.doors - 1) * gap) / p.doors;
    for (let i = 0; i < p.doors; i++) {
      const x0 = -innerHalf + gap + i * (doorWidth + gap);
      list.push(instance(`door-${i + 1}`, 'door', 'Дверь',
        [x0, C + gap, halfD], [x0 + doorWidth, C + gap + doorHeight, halfD + T], T, { occurrence: i + 1 }));
    }
  }
  return list;
}

const ASSEMBLY_COORDINATES = {
  units: 'mm',
  axes: { x: 'width', y: 'height', z: 'depth' },
  origin: 'центр основания изделия на уровне пола',
  positionReference: 'center'
};
const emptyAssembly = () => ({ coordinateSystem: ASSEMBLY_COORDINATES, instances: [] });

function toAssembly(instances) {
  return {
    coordinateSystem: ASSEMBLY_COORDINATES,
    instances: instances.map(({ min, max, size, thicknessAxis, ...rest }) => ({
      ...rest, position: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 },
      size, rotation: { x: 0, y: 0, z: 0 }, thicknessAxis
    }))
  };
}


const EPS = 1e-9;
const EDGE_ORDER = ['left', 'right', 'top', 'bottom', 'front', 'back'];
const IN_PLANE = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] };

// Две оси в плоскости детали: первая даёт «длину» в спецификации, вторая — «ширину».
function inPlaneAxes(thicknessAxis) {
  const rest = IN_PLANE[thicknessAxis];
  const widthAxis = rest.includes('z') ? 'z' : 'y';
  return { lengthAxis: rest.find(a => a !== widthAxis), widthAxis };
}

// Доля торца target, закрытая плоскостью other (0…1).
function faceCoverage(target, other, axis, sign) {
  const plane = sign > 0 ? target.max[axis] : target.min[axis];
  const touches = sign > 0 ? other.min[axis] : other.max[axis];
  if (Math.abs(touches - plane) > EPS) return 0;
  let covered = 1, total = 1;
  for (const a of AXES) {
    if (a === axis) continue;
    const overlap = Math.min(target.max[a], other.max[a]) - Math.max(target.min[a], other.min[a]);
    if (overlap <= 0) return 0;
    covered *= overlap;
    total *= target.max[a] - target.min[a];
  }
  return total > 0 ? covered / total : 0;
}

// R-007: торец, прикасающийся к плоскости другой детали, не кромится; открытый — кромится.
function computeBanding(instances, edgeThickness) {
  const result = new Map();
  for (const target of instances) {
    const records = [];
    for (const axis of IN_PLANE[target.thicknessAxis]) {
      for (const sign of [-1, 1]) {
        const direction = `${sign > 0 ? '+' : '-'}${axis}`;
        let covered = 0;
        const closedBy = [];
        for (const other of instances) {
          if (other.id === target.id) continue;
          const share = faceCoverage(target, other, axis, sign);
          if (share > 0) { covered += share; closedBy.push(other.name); }
        }
        covered = Math.min(1, covered);
        const closed = covered >= 1 - EPS;
        const side = SIDE_BY_DIRECTION[direction];
        const percent = Math.round(covered * 100);
        records.push({
          side, direction, axis, closed, coverage: covered,
          closedBy: closed ? [...new Set(closedBy)] : [],
          reason: closed
            ? `Торец «${side}» (${direction}) полностью закрыт плоскостью: ${[...new Set(closedBy)].join(', ')}. Кромка не нужна.`
            : covered > 0
              ? `Торец «${side}» (${direction}) закрыт только на ${percent}% — открытый участок требует кромку ${edgeThickness} мм.`
              : `Торец «${side}» (${direction}) не прикасается к плоскостям других деталей — нужна кромка ${edgeThickness} мм.`
        });
      }
    }
    result.set(target.id, records);
  }
  return result;
}

// R-011: ручное переопределение накладывается на рассчитанное значение и не затирает его.
function applyOverrides(records, partOverride) {
  for (const r of records) {
    r.calculated = !r.closed;
    const manual = partOverride?.[r.side];
    r.overridden = typeof manual === 'boolean' && manual !== r.calculated;
    r.banded = typeof manual === 'boolean' ? manual : r.calculated;
    if (r.overridden) {
      r.reason = `${r.reason} Вручную ${r.banded ? 'назначена' : 'снята'} оператором.`;
    }
  }
  return records;
}

// R-010: размер в раскрой уменьшается на толщину кромки по каждому кромлющемуся торцу.
function derivePartSpecs(instances, banding, edgeThickness, overrides = {}) {
  const specs = new Map();
  for (const inst of instances) {
    if (specs.has(inst.partId)) continue;
    const records = applyOverrides(banding.get(inst.id), overrides[inst.partId]);
    const { lengthAxis, widthAxis } = inPlaneAxes(inst.thicknessAxis);
    const shrink = { x: 0, y: 0, z: 0 };
    for (const r of records) if (r.banded) shrink[r.axis] += edgeThickness;
    const cut = {
      x: inst.max.x - inst.min.x - shrink.x,
      y: inst.max.y - inst.min.y - shrink.y,
      z: inst.max.z - inst.min.z - shrink.z
    };
    const ordered = [...records].sort((a, b) => EDGE_ORDER.indexOf(a.side) - EDGE_ORDER.indexOf(b.side));
    specs.set(inst.partId, {
      length: cut[lengthAxis], width: cut[widthAxis], thickness: cut[inst.thicknessAxis],
      edge: ordered.filter(r => r.banded).map(r => r.side),
      calculatedEdge: ordered.filter(r => r.calculated).map(r => r.side),
      edges: ordered, lengthAxis, widthAxis, thicknessAxis: inst.thicknessAxis
    });
  }
  return specs;
}

export function calculate(project) {
  const template = getTemplate(project.template);
  const p = { ...project.parameters };
  if (template.status === 'ready') {
    p.floorGap = template.rules.floorGap;
    if (!Number.isFinite(p.edgeThickness)) p.edgeThickness = template.rules.edgeThickness;
  }
  if (template.status === 'stub') return {
    valid:false, stub:true, schemaVersion:SCHEMA_VERSION, rulesVersion:RULES_VERSION,
    template:template.id, templateName:template.name,
    bounds:{ width:p.width, height:p.height, depth:p.depth }, parts:[], assembly:emptyAssembly(),
    warnings:[{level:'warning',code:'TEMPLATE_STUB',message:`Шаблон «${template.name}» пока является заглушкой.`}],
    trace:[{id:'TEMPLATE-STUB',target:template.name,formula:'—',explanation:'Для этого типа изделия расчётные правила ещё не подключены.'}]
  };

  const validation = validateInput(p);
  if (validation.errors.length) return { valid:false, schemaVersion:SCHEMA_VERSION, rulesVersion:RULES_VERSION, template:template.id, templateName:template.name, parts:[], assembly:emptyAssembly(), warnings:[...validation.errors,...validation.warnings], trace:[] };

  const bodyHeight = p.height - p.floorGap;
  const innerWidth = p.width - 2*p.thickness;
  const trace = [
    {id:'R-001',target:'floorGap',formula:'из правил шаблона',inputs:{},result:p.floorGap,explanation:`Зазор снизу ${p.floorGap} мм задан правилом шаблона «${template.name}». Пользователь его не вводит.`},
    {id:'R-002',target:'bodyHeight',formula:'H − C',inputs:{H:p.height,C:p.floorGap},result:bodyHeight,explanation:`${bodyHeight} мм = общая высота ${p.height} мм − нижний зазор ${p.floorGap} мм.`},
    {id:'R-003',target:'innerWidth',formula:'W − 2T',inputs:{W:p.width,T:p.thickness},result:innerWidth,explanation:`${innerWidth} мм = внешняя ширина ${p.width} мм − левая и правая боковины по ${p.thickness} мм.`}
  ];

  const instances = buildInstances(p, template, { bodyHeight, innerWidth });
  const invalidExtent = instances.filter(i => AXES.some(a => !(i.max[a] - i.min[a] > 0)));
  if (invalidExtent.length) {
    const first = invalidExtent[0];
    const code = first.partId === 'door' ? 'DOORS_DO_NOT_FIT' : first.partId === 'shelf' ? 'SHELF_DOES_NOT_FIT' : 'PART_DOES_NOT_FIT';
    validation.errors.push({level:'error',code,parameter:first.partId,message:`«${first.name}» не помещается в изделие при заданных размерах.`});
    return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...validation.warnings],trace};
  }

  const banding = computeBanding(instances, p.edgeThickness);
  const specs = derivePartSpecs(instances, banding, p.edgeThickness, project.edgeOverrides);

  if (p.shelf) {
    if (p.shelfRemovable) {
      const gap = template.rules.removableShelfGap;
      trace.push({id:'R-008',target:'removableShelf',formula:'проём − 2G, затем − 2E по открытым торцам',inputs:{W:p.width,T:p.thickness,G:gap,D:p.depth,E:p.edgeThickness},result:`зазор ${gap} мм`,explanation:`Съёмная полка не прикасается к корпусу: технологический зазор ${gap} мм остаётся и по бокам, и спереди, и сзади, поэтому все четыре торца открыты и получают кромку.`});
    } else {
      trace.push({id:'R-004',target:'fixedShelf',formula:'вплотную к боковинам, кромка по открытым торцам',inputs:{D:p.depth,E:p.edgeThickness},result:'левый и правый торцы закрыты',explanation:'Стационарная полка ставится вплотную к боковинам, поэтому её левый и правый торцы закрыты плоскостями боковин. Передний и задний торцы ни к чему не прикасаются — на них нужна кромка.'});
    }
  }

  if (p.doors > 0) {
    const gap = template.rules.doorGap;
    const doorHeight = bodyHeight - 2*gap;
    const doorWidth = (innerWidth - 2*gap - (p.doors-1)*gap) / p.doors;
    trace.push({id:'R-005',target:'doorGap',formula:'правило = 2 мм',inputs:{},result:gap,explanation:'Между дверью и корпусом, а также между двумя дверями оставляется зазор 2 мм.'});
    trace.push({id:'R-006',target:'doorSize',formula:'(W − 2T − 2G − (N − 1)G) / N × (H − C − 2G)',inputs:{W:p.width,T:p.thickness,G:gap,N:p.doors,H:p.height,C:p.floorGap},result:`${doorWidth} × ${doorHeight}`,explanation:`Размер каждой двери рассчитывается по проёму и обязательным зазорам. Из-за зазоров дверные торцы не прикасаются к корпусу, поэтому кромка назначается на все четыре стороны.`});
  }

  const partMeta = {
    'side-left': { name:'Боковина левая', trace:['R-002','R-007','R-010'], extra:{ assembly:'боковина задаёт внешний габарит по ширине' } },
    'side-right': { name:'Боковина правая', trace:['R-002','R-007','R-010'], extra:{ assembly:'боковина задаёт внешний габарит по ширине' } },
    'top': { name:'Верх', trace:['R-003','R-007','R-010'], extra:{ assembly:'верх лежит между боковинами' } },
    'bottom': { name:'Дно', trace:['R-003','R-007','R-010'], extra:{ assembly:'дно лежит между боковинами' } },
    'shelf': { name: p.shelfRemovable ? 'Полка съёмная' : 'Полка', trace:['R-003', p.shelfRemovable ? 'R-008' : 'R-004','R-007','R-010'], extra:{ shelfRemovable: p.shelfRemovable, shelfGap: p.shelfRemovable ? template.rules.removableShelfGap : 0 } },
    'door': { name:'Дверь', trace:['R-005','R-006','R-007','R-010'], extra:{ doorGap: template.rules.doorGap } }
  };

  const parts = [];
  for (const [partId, spec] of specs) {
    if (!(spec.length > 0) || !(spec.width > 0) || !(spec.thickness > 0)) {
      validation.errors.push({level:'error',code:'PART_DOES_NOT_FIT',parameter:partId,message:`«${partMeta[partId].name}» после кромления ${p.edgeThickness} мм не имеет положительного размера. Увеличьте габарит или уменьшите толщину кромки.`});
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...validation.warnings],trace};
    }
    const meta = partMeta[partId];
    const quantity = instances.filter(i => i.partId === partId).length;
    parts.push(part(partId, meta.name, quantity, spec.length, spec.width, spec.thickness, meta.trace, { ...meta.extra, edge: spec.edge, calculatedEdge: spec.calculatedEdge, edges: spec.edges, lengthAxis: spec.lengthAxis, widthAxis: spec.widthAxis, thicknessAxis: spec.thicknessAxis }));
  }

  trace.push({id:'R-007',target:'edgeRules',formula:'торец закрыт плоскостью другой детали → кромка не нужна',inputs:{E:p.edgeThickness},result:`${parts.reduce((n, x) => n + x.edge.length, 0)} сторон`,explanation:'Кромка назначается автоматически по взаимному расположению деталей в сборке: если торец полностью закрыт плоскостью другой детали, кромка не нужна; если торец открыт хотя бы частично, на него назначается кромка. Обоснование по каждой стороне сохранено в детали.'});
  const overridden = parts.flatMap(x => x.edges.filter(e => e.overridden).map(e => `${x.name}: ${e.side}`));
  trace.push({id:'R-011',target:'edgeOverrides',formula:'ручное значение поверх расчётного',inputs:{},result:overridden.length ? `${overridden.length} правок` : 'нет правок',explanation:overridden.length ? `Оператор вручную изменил кромку: ${overridden.join(', ')}. Расчётное значение по правилу R-007 сохранено и показывается как исходное.` : 'Ручных переопределений кромки нет, действуют значения правила R-007.'});
  trace.push({id:'R-010',target:'cutSize',formula:'габарит детали − E по каждому открытому торцу',inputs:{E:p.edgeThickness},result:'в раскрой',explanation:`Размер в раскрой уменьшается на толщину кромки ${p.edgeThickness} мм по каждому открытому торцу. После кромления деталь занимает ровно тот объём, который отведён ей в сборке, поэтому внешний габарит изделия сохраняется.`});

  trace.push({id:'R-009',target:'assembly',formula:'единая система координат, мм',inputs:{W:p.width,H:p.height,D:p.depth,T:p.thickness,C:p.floorGap},result:`${instances.length} экз.`,explanation:`Положение каждой детали задано в общей системе координат: X — ширина, Y — высота, Z — глубина, начало — центр основания на уровне пола. Координаты указывают центр детали. Экземпляров: ${instances.length}.`});
  return {valid:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},bodyHeight,parts,warnings:validation.warnings,trace,rules:{floorGap:p.floorGap,floorGapRule:'R-001',doorGap:template.rules.doorGap,removableShelfGap:template.rules.removableShelfGap,edgeThickness:p.edgeThickness},assembly:toAssembly(instances)};
}

export function exportCsv(result) {
  const header=['ID детали','Название','Количество','Длина, мм','Ширина, мм','Толщина, мм','Материал','Кромка','Комментарий','Статус'];
  const rows=result.parts.map(x=>[x.id,x.name,x.quantity,x.length,x.width,x.thickness,x.material,x.edge.join(', '),x.note,result.valid?'OK':'ОШИБКА']);
  return [header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(';')).join('\r\n');
}
