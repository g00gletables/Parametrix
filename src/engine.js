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
  }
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
function instance(id, partId, name, min, max, extra = {}) {
  return { id, partId, name, min:{ x:min[0], y:min[1], z:min[2] }, max:{ x:max[0], y:max[1], z:max[2] }, ...extra };
}

function buildInstances(p, template, g) {
  const halfW = p.width / 2, halfD = p.depth / 2, T = p.thickness, C = p.floorGap, H = p.height;
  const innerHalf = g.innerWidth / 2;
  const list = [
    instance('side-left-1', 'side-left', 'Боковина левая', [-halfW, C, -halfD], [-halfW + T, C + g.bodyHeight, halfD]),
    instance('side-right-1', 'side-right', 'Боковина правая', [halfW - T, C, -halfD], [halfW, C + g.bodyHeight, halfD]),
    instance('top-1', 'top', 'Верх', [-innerHalf, H - T, -halfD], [innerHalf, H, halfD]),
    instance('bottom-1', 'bottom', 'Дно', [-innerHalf, C, -halfD], [innerHalf, C + T, halfD])
  ];
  if (p.shelf) {
    const gap = p.shelfRemovable ? template.rules.removableShelfGap : 0;
    const y0 = C + g.bodyHeight / 2 - T / 2;
    list.push(instance('shelf-1', 'shelf', p.shelfRemovable ? 'Полка съёмная' : 'Полка',
      [-innerHalf + gap, y0, -halfD], [innerHalf - gap, y0 + T, halfD], { shelfRemovable: p.shelfRemovable }));
  }
  if (p.doors > 0) {
    const gap = template.rules.doorGap;
    const doorHeight = g.bodyHeight - 2 * gap;
    const doorWidth = (g.innerWidth - 2 * gap - (p.doors - 1) * gap) / p.doors;
    for (let i = 0; i < p.doors; i++) {
      const x0 = -innerHalf + gap + i * (doorWidth + gap);
      list.push(instance(`door-${i + 1}`, 'door', 'Дверь',
        [x0, C + gap, halfD], [x0 + doorWidth, C + gap + doorHeight, halfD + T], { occurrence: i + 1 }));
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
    instances: instances.map(({ min, max, ...rest }) => {
      const size = { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z };
      const position = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
      const thicknessAxis = AXES.reduce((acc, axis) => (size[axis] < size[acc] ? axis : acc), 'x');
      return { ...rest, position, size, rotation: { x: 0, y: 0, z: 0 }, thicknessAxis };
    })
  };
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

  const parts = [
    part('side-left','Боковина левая',1,bodyHeight,p.depth,p.thickness,['R-002'],{edge:[],assembly:'сопрягаемые детали закрывают торцы'}),
    part('side-right','Боковина правая',1,bodyHeight,p.depth,p.thickness,['R-002'],{edge:[],assembly:'сопрягаемые детали закрывают торцы'}),
    part('top','Верх',1,innerWidth,p.depth,p.thickness,['R-003'],{edge:[],assembly:'боковины прилегают к торцам'}),
    part('bottom','Дно',1,innerWidth,p.depth,p.thickness,['R-003'],{edge:[],assembly:'боковины прилегают к торцам'})
  ];

  if (p.shelf) {
    if (p.shelfRemovable) {
      const gap = template.rules.removableShelfGap;
      const shelfLength = innerWidth - 2*gap - 2*p.edgeThickness;
      const shelfWidth = p.depth - 2*p.edgeThickness;
      if (shelfLength <= 0 || shelfWidth <= 0) {
        validation.errors.push({level:'error',code:'SHELF_DOES_NOT_FIT',parameter:'shelf',message:'Съёмная полка не помещается при заданных размерах.'});
        return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...validation.warnings],trace};
      }
      trace.push({id:'R-008',target:'removableShelf',formula:'W − 2T − 2G − 2E; D − 2E',inputs:{W:p.width,T:p.thickness,G:gap,D:p.depth,E:p.edgeThickness},result:`${shelfLength} × ${shelfWidth}`,explanation:`Съёмная полка имеет кромку со всех четырёх сторон и дополнительный боковой зазор ${gap} мм с каждой стороны. Размер уменьшается также на толщину кромки по соответствующим сторонам.`});
      parts.push(part('shelf','Полка съёмная',1,shelfLength,shelfWidth,p.thickness,['R-003','R-008'],{edge:['left','right','front','back'],shelfRemovable:true,shelfGap:gap}));
    } else {
      const shelfWidth = p.depth - p.edgeThickness;
      trace.push({id:'R-004',target:'fixedShelf',formula:'D − E',inputs:{D:p.depth,E:p.edgeThickness},result:`${innerWidth} × ${shelfWidth}`,explanation:'Стационарная полка сопрягается с корпусом с трёх сторон; кромка нужна только на открытом переднем торце.'});
      parts.push(part('shelf','Полка',1,innerWidth,shelfWidth,p.thickness,['R-003','R-004'],{edge:['front'],shelfRemovable:false}));
    }
  }

  if (p.doors > 0) {
    const gap = template.rules.doorGap;
    const doorHeight = bodyHeight - 2*gap;
    const doorWidth = (innerWidth - 2*gap - (p.doors-1)*gap) / p.doors;
    if (doorHeight <= 0 || doorWidth <= 0) {
      validation.errors.push({level:'error',code:'DOORS_DO_NOT_FIT',parameter:'doors',message:'Двери не помещаются в проём при заданных размерах.'});
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...validation.warnings],trace};
    }
    trace.push({id:'R-005',target:'doorGap',formula:'правило = 2 мм',inputs:{},result:gap,explanation:'Между дверью и корпусом, а также между двумя дверями оставляется зазор 2 мм.'});
    trace.push({id:'R-006',target:'doorSize',formula:'(W − 2T − 2G − (N − 1)G) / N × (H − C − 2G)',inputs:{W:p.width,T:p.thickness,G:gap,N:p.doors,H:p.height,C:p.floorGap},result:`${doorWidth} × ${doorHeight}`,explanation:`Размер каждой двери рассчитывается по проёму и обязательным зазорам. Кромка автоматически назначается по всем четырём торцам.`});
    parts.push(part('door','Дверь',p.doors,doorWidth,doorHeight,p.thickness,['R-005','R-006'],{edge:['left','right','front','back'],doorGap:gap}));
  }

  trace.push({id:'R-007',target:'edgeRules',formula:'по взаимному расположению деталей',inputs:{},result:'автоматически',explanation:'Кромка определяется для каждой детали отдельно: по назначению детали и по тому, закрывается ли её торец сопрягаемой плоскостью.'});
  const instances = buildInstances(p, template, { bodyHeight, innerWidth });
  trace.push({id:'R-009',target:'assembly',formula:'единая система координат, мм',inputs:{W:p.width,H:p.height,D:p.depth,T:p.thickness,C:p.floorGap},result:`${instances.length} экз.`,explanation:`Положение каждой детали задано в общей системе координат: X — ширина, Y — высота, Z — глубина, начало — центр основания на уровне пола. Координаты указывают центр детали. Экземпляров: ${instances.length}.`});
  return {valid:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},bodyHeight,parts,warnings:validation.warnings,trace,rules:{floorGap:p.floorGap,floorGapRule:'R-001',doorGap:template.rules.doorGap,removableShelfGap:template.rules.removableShelfGap,edgeThickness:p.edgeThickness},assembly:toAssembly(instances)};
}

export function exportCsv(result) {
  const header=['ID детали','Название','Количество','Длина, мм','Ширина, мм','Толщина, мм','Материал','Кромка','Комментарий','Статус'];
  const rows=result.parts.map(x=>[x.id,x.name,x.quantity,x.length,x.width,x.thickness,x.material,x.edge.join(', '),x.note,result.valid?'OK':'ОШИБКА']);
  return [header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(';')).join('\r\n');
}
