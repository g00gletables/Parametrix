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
  if (Number.isFinite(parameters.width) && Number.isFinite(parameters.thickness) && parameters.width <= 2 * parameters.thickness) errors.push({ level:'error', code:'INNER_WIDTH_NON_POSITIVE', parameter:'width', message:'Ширина должна быть больше двух толщин материала.' });
  if (Number.isFinite(parameters.height) && Number.isFinite(parameters.floorGap) && Number.isFinite(parameters.thickness) && parameters.height - parameters.floorGap <= parameters.thickness) errors.push({ level:'error', code:'BODY_HEIGHT_TOO_SMALL', parameter:'height', message:'Высота корпуса после вычета нижнего зазора должна превышать толщину материала.' });
  if (parameters.thickness >= parameters.width / 2) warnings.push({ level:'warning', code:'THICKNESS_LARGE', parameter:'thickness', message:'Толщина материала занимает значительную часть ширины.' });
  return { errors, warnings };
}

function part(id, name, quantity, length, width, thickness, trace, extra = {}) {
  return { id, name, quantity, length, width, thickness, material:'ЛДСП', edge:[], note:'', trace, ...extra };
}


/**
 * Assembly coordinates are in millimetres. X=width, Y=height, Z=depth.
 * position is the geometric centre of each panel; size is its physical
 * extent along X/Y/Z. Each physical occurrence has its own stable-in-result id
 * and references a specification part through partId.
 */
function buildAssembly(parts, p, template) {
  const byId = new Map(parts.map(item => [item.id, item]));
  const instances = [];
  const add = (partId, occurrence, position, size, rotation = { x: 0, y: 0, z: 0 }) => {
    const source = byId.get(partId);
    if (!source) return;
    instances.push({
      id: `${partId}-${occurrence}`,
      partId,
      name: source.name,
      position,
      size,
      rotation
    });
  };

  const bodyHeight = p.height - p.floorGap;
  const innerWidth = p.width - 2 * p.thickness;
  const T = p.thickness;
  const D = p.depth;

  add('side-left', 1,
    { x: -p.width / 2 + T / 2, y: p.floorGap + bodyHeight / 2, z: 0 },
    { x: T, y: bodyHeight, z: D });
  add('side-right', 1,
    { x: p.width / 2 - T / 2, y: p.floorGap + bodyHeight / 2, z: 0 },
    { x: T, y: bodyHeight, z: D });
  add('top', 1,
    { x: 0, y: p.height - T / 2, z: 0 },
    { x: innerWidth, y: T, z: D });
  add('bottom', 1,
    { x: 0, y: p.floorGap + T / 2, z: 0 },
    { x: innerWidth, y: T, z: D });

  const shelf = byId.get('shelf');
  if (shelf) {
    const shelfZ = shelf.shelfRemovable ? 0 : -p.edgeThickness / 2;
    add('shelf', 1,
      { x: 0, y: p.floorGap + bodyHeight / 2, z: shelfZ },
      { x: shelf.length, y: shelf.thickness, z: shelf.width });
  }

  const door = byId.get('door');
  if (door) {
    const gap = template.rules.doorGap;
    for (let i = 0; i < door.quantity; i += 1) {
      const x = -innerWidth / 2 + gap + door.length / 2
        + i * (door.length + gap);
      add('door', i + 1,
        { x, y: p.floorGap + gap + door.width / 2, z: D / 2 + T / 2 },
        { x: door.length, y: door.width, z: T });
    }
  }

  return {
    coordinateSystem: {
      units: 'mm',
      axes: { x: 'width', y: 'height', z: 'depth' },
      positionReference: 'center'
    },
    instances
  };
}

export function calculate(project) {
  const template = getTemplate(project.template);
  const p = { ...project.parameters };
  if (template.status === 'ready') {
    // Keep the project value: floorGap is a parameter (and may validly be 0).
    // Use the template default only when a legacy project omits it.
    if (!Number.isFinite(p.floorGap)) p.floorGap = template.rules.floorGap;
    if (!Number.isFinite(p.edgeThickness)) p.edgeThickness = template.rules.edgeThickness;
  }
  if (template.status === 'stub') return {
    valid:false, stub:true, schemaVersion:SCHEMA_VERSION, rulesVersion:RULES_VERSION,
    template:template.id, templateName:template.name,
    bounds:{ width:p.width, height:p.height, depth:p.depth }, parts:[],
    warnings:[{level:'warning',code:'TEMPLATE_STUB',message:`Шаблон «${template.name}» пока является заглушкой.`}],
    trace:[{id:'TEMPLATE-STUB',target:template.name,formula:'—',explanation:'Для этого типа изделия расчётные правила ещё не подключены.'}]
  };

  const validation = validateInput(p);
  if (validation.errors.length) return { valid:false, schemaVersion:SCHEMA_VERSION, rulesVersion:RULES_VERSION, template:template.id, templateName:template.name, parts:[], warnings:[...validation.errors,...validation.warnings], trace:[] };

  const bodyHeight = p.height - p.floorGap;
  const innerWidth = p.width - 2*p.thickness;
  const trace = [
    {id:'R-001',target:'floorGap',formula:'значение проекта или значение шаблона по умолчанию',inputs:{},result:p.floorGap,explanation:`Нижний зазор составляет ${p.floorGap} мм; используется значение проекта, если оно задано, иначе значение шаблона по умолчанию.`},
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
        return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
      }
      trace.push({id:'R-008',target:'removableShelf',formula:'W − 2T − 2G − 2E; D − 2E',inputs:{W:p.width,T:p.thickness,G:gap,D:p.depth,E:p.edgeThickness},result:`${shelfLength} × ${shelfWidth}`,explanation:`Съёмная полка имеет кромку со всех четырёх сторон и дополнительный боковой зазор ${gap} мм с каждой стороны. Размер уменьшается также на толщину кромки по соответствующим сторонам.`});
      parts.push(part('shelf','Полка съёмная',1,shelfLength,shelfWidth,p.thickness,['R-003','R-008'],{edge:['left','right','front','back'],shelfRemovable:true,shelfGap:gap}));
    } else {
      const shelfWidth = p.depth - p.edgeThickness;
      if (shelfWidth <= 0) {
        validation.errors.push({level:'error',code:'SHELF_DOES_NOT_FIT',parameter:'shelf',message:'Стационарная полка не помещается при заданной глубине и толщине кромки.'});
        return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
      }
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
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
    }
    trace.push({id:'R-005',target:'doorGap',formula:'правило = 2 мм',inputs:{},result:gap,explanation:'Между дверью и корпусом, а также между двумя дверями оставляется зазор 2 мм.'});
    trace.push({id:'R-006',target:'doorSize',formula:'(W − 2T − 2G − (N − 1)G) / N × (H − C − 2G)',inputs:{W:p.width,T:p.thickness,G:gap,N:p.doors,H:p.height,C:p.floorGap},result:`${doorWidth} × ${doorHeight}`,explanation:`Размер каждой двери рассчитывается по проёму и обязательным зазорам. Кромка автоматически назначается по всем четырём торцам.`});
    parts.push(part('door','Дверь',p.doors,doorWidth,doorHeight,p.thickness,['R-005','R-006'],{edge:['left','right','front','back'],doorGap:gap}));
  }

  // Keep calculated defaults separate from explicit user overrides. Overrides are
  // keyed by part id and edge name (left/right/front/back); false removes an
  // automatically calculated edge, true adds one.
  const edgeOverrides = project.edgeOverrides && typeof project.edgeOverrides === 'object'
    ? project.edgeOverrides : {};
  for (const item of parts) {
    const calculatedEdge = [...item.edge];
    const overrides = edgeOverrides[item.id] && typeof edgeOverrides[item.id] === 'object'
      ? edgeOverrides[item.id] : {};
    const finalEdges = new Set(calculatedEdge);
    for (const [edgeName, enabled] of Object.entries(overrides)) {
      if (!['left', 'right', 'front', 'back'].includes(edgeName)) continue;
      if (enabled === true) finalEdges.add(edgeName);
      else if (enabled === false) finalEdges.delete(edgeName);
    }
    item.calculatedEdge = calculatedEdge;
    item.edgeOverrides = { ...overrides };
    item.edge = ['left', 'right', 'front', 'back'].filter(edgeName => finalEdges.has(edgeName));
  }

  trace.push({id:'R-007',target:'edgeRules',formula:'по взаимному расположению деталей',inputs:{},result:'автоматически',explanation:'Кромка определяется для каждой детали отдельно: по назначению детали и по тому, закрывается ли её торец сопрягаемой плоскостью.'});
  const assembly = buildAssembly(parts, p, template);
  return {valid:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},parts,assembly,warnings:validation.warnings,trace,rules:{doorGap:template.rules.doorGap,removableShelfGap:template.rules.removableShelfGap,edgeThickness:p.edgeThickness}};
}

export function exportCsv(result) {
  const header=['ID детали','Название','Количество','Длина, мм','Ширина, мм','Толщина, мм','Материал','Кромка','Комментарий','Статус'];
  const rows=result.parts.map(x=>[x.id,x.name,x.quantity,x.length,x.width,x.thickness,x.material,x.edge.join(', '),x.note,result.valid?'OK':'ОШИБКА']);
  return [header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(';')).join('\r\n');
}
