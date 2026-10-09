const SCHEMA_VERSION = 1;
const RULES_VERSION = '0.5.0';

export const PRODUCT_TEMPLATES = {
  'cabinet-base': {
    id: 'cabinet-base', name: 'Тумбочка', status: 'ready',
    rules: { floorGap: 16, floorGapRule: 'R-001', doorGap: 2, edgeThickness: 2, removableShelfGap: 2, shelfMinBottom: 150, shelfMinTop: 100 }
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
    doors: 0, shelf: false, shelfQuantity: 1, shelfRemovable: false, shelfPosition: 350,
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
  if (!Number.isInteger(parameters.shelfQuantity) || parameters.shelfQuantity < 1 || parameters.shelfQuantity > 3) errors.push({ level:'error', code:'INVALID_SHELF_QUANTITY', parameter:'shelfQuantity', message:'Количество полок должно быть от 1 до 3.' });
  if (!Number.isFinite(parameters.floorGap) || parameters.floorGap < 0) errors.push({ level:'error', code:'INVALID_GAP', parameter:'floorGap', message:'Зазор снизу не может быть отрицательным.' });
  if (!Number.isFinite(parameters.edgeThickness) || parameters.edgeThickness < 2 || parameters.edgeThickness > 5) errors.push({ level:'error', code:'INVALID_EDGE', parameter:'edgeThickness', message:'Толщина кромки должна быть от 2 до 5 мм.' });
  if (Number.isFinite(parameters.height) && Number.isFinite(parameters.floorGap) && parameters.height <= parameters.floorGap) errors.push({ level:'error', code:'GAP_EXCEEDS_HEIGHT', parameter:'floorGap', message:'Зазор не может быть равен или больше общей высоты.' });
  if (Number.isFinite(parameters.width) && Number.isFinite(parameters.thickness) && parameters.width <= 2 * parameters.thickness) errors.push({ level:'error', code:'INNER_WIDTH_NON_POSITIVE', parameter:'width', message:'Ширина должна быть больше двух толщин материала.' });
  if (Number.isFinite(parameters.height) && Number.isFinite(parameters.floorGap) && Number.isFinite(parameters.thickness) && parameters.height - parameters.floorGap <= parameters.thickness) errors.push({ level:'error', code:'BODY_HEIGHT_TOO_SMALL', parameter:'height', message:'Высота корпуса после вычета нижнего зазора должна превышать толщину материала.' });
  if (parameters.thickness >= parameters.width / 2) warnings.push({ level:'warning', code:'THICKNESS_LARGE', parameter:'thickness', message:'Толщина материала занимает значительную часть ширины.' });
  return { errors, warnings };
}

function part(id, name, quantity, length, width, thickness, trace, extra = {}) {
  return { id, name, quantity, length, width, thickness, material:'ЛДСП', edge:[], calculatedEdge:[], edgeOverrides:{}, note:'', trace, ...extra };
}

function applyEdgeOverrides(parts, overrides = {}) {
  const allowed = new Set(['left','right','front','back']);
  return parts.map(item => {
    const calculatedEdge = [...(item.edge || [])];
    const changes = overrides[item.id] || {};
    const effective = new Set(calculatedEdge);
    for (const [edge, value] of Object.entries(changes)) {
      if (!allowed.has(edge) || typeof value !== 'boolean') continue;
      if (value) effective.add(edge); else effective.delete(edge);
    }
    return { ...item, calculatedEdge, edgeOverrides:{...changes}, edge:[...effective] };
  });
}

function buildAssembly(parts, p, template) {
  const byId = new Map(parts.map(item => [item.id, item]));
  const instances = [];
  const add = (partId, occurrence, position, size, rotation = { x: 0, y: 0, z: 0 }) => {
    const source = byId.get(partId);
    if (!source) return;
    instances.push({ id:`${partId}-${occurrence}`, partId, name:source.name, position, size, rotation });
  };
  const bodyHeight=p.height-p.floorGap;
  const innerWidth=p.width-2*p.thickness;
  const T=p.thickness;
  const D=p.depth;
  add('side-left',1,{x:-p.width/2+T/2,y:p.floorGap+bodyHeight/2,z:0},{x:T,y:bodyHeight,z:D});
  add('side-right',1,{x:p.width/2-T/2,y:p.floorGap+bodyHeight/2,z:0},{x:T,y:bodyHeight,z:D});
  add('top',1,{x:0,y:p.height-T/2,z:0},{x:innerWidth,y:T,z:D});
  add('bottom',1,{x:0,y:p.floorGap+T/2,z:0},{x:innerWidth,y:T,z:D});
  const shelf=byId.get('shelf');
  if(shelf){
    const shelfZ=shelf.shelfRemovable?0:-p.edgeThickness/2;
    const count=shelf.quantity;
    const minY=p.floorGap+template.rules.shelfMinBottom+shelf.thickness/2;
    const maxY=p.floorGap+bodyHeight-template.rules.shelfMinTop-shelf.thickness/2;
    const positions=count===1?[p.floorGap+p.shelfPosition+shelf.thickness/2]:Array.from({length:count},(_,i)=>minY+(maxY-minY)*(i/(count-1)));
    positions.forEach((y,i)=>add('shelf',i+1,{x:0,y,z:shelfZ},{x:shelf.length,y:shelf.thickness,z:shelf.width}));
  }
  const door=byId.get('door');
  if(door){
    const gap=template.rules.doorGap;
    for(let i=0;i<door.quantity;i+=1){
      const x=-innerWidth/2+gap+door.length/2+i*(door.length+gap);
      add('door',i+1,{x,y:p.floorGap+gap+door.width/2,z:D/2+door.thickness/2},{x:door.length,y:door.width,z:door.thickness});
    }
  }
  return {coordinateSystem:{units:'mm',axes:{x:'width',y:'height',z:'depth'},positionReference:'center'},instances};
}

export function calculate(project){
  const template=getTemplate(project.template);
  const p={...project.parameters};
  if(template.status==='ready'){
    if(!Number.isFinite(p.floorGap)) p.floorGap=template.rules.floorGap;
    if(!Number.isFinite(p.edgeThickness)) p.edgeThickness=template.rules.edgeThickness;
    if(!Number.isInteger(p.shelfQuantity)) p.shelfQuantity=1;
    if(!Number.isFinite(p.shelfPosition)) p.shelfPosition=350;
  }
  if(template.status==='stub') return {valid:false,stub:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},parts:[],warnings:[{level:'warning',code:'TEMPLATE_STUB',message:`Шаблон «${template.name}» пока является заглушкой.`}],trace:[{id:'TEMPLATE-STUB',target:template.name,formula:'—',explanation:'Для этого типа изделия расчётные правила ещё не подключены.'}]};
  const validation=validateInput(p);
  if(validation.errors.length) return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace:[]};
  const bodyHeight=p.height-p.floorGap;
  const innerWidth=p.width-2*p.thickness;
  const trace=[
    {id:'R-001',target:'floorGap',formula:'значение проекта или значение шаблона по умолчанию',inputs:{},result:p.floorGap,explanation:`Нижний зазор составляет ${p.floorGap} мм; используется значение проекта, если оно задано, иначе значение шаблона по умолчанию.`},
    {id:'R-002',target:'bodyHeight',formula:'H − C',inputs:{H:p.height,C:p.floorGap},result:bodyHeight,explanation:`${bodyHeight} мм = общая высота ${p.height} мм − нижний зазор ${p.floorGap} мм.`},
    {id:'R-003',target:'innerWidth',formula:'W − 2T',inputs:{W:p.width,T:p.thickness},result:innerWidth,explanation:`${innerWidth} мм = внешняя ширина ${p.width} мм − левая и правая боковины по ${p.thickness} мм.`}
  ];
  const parts=[
    part('side-left','Боковина левая',1,bodyHeight,p.depth,p.thickness,['R-002'],{edge:[],assembly:'сопрягаемые детали закрывают торцы'}),
    part('side-right','Боковина правая',1,bodyHeight,p.depth,p.thickness,['R-002'],{edge:[],assembly:'сопрягаемые детали закрывают торцы'}),
    part('top','Верх',1,innerWidth,p.depth,p.thickness,['R-003'],{edge:[],assembly:'боковины прилегают к торцам'}),
    part('bottom','Дно',1,innerWidth,p.depth,p.thickness,['R-003'],{edge:[],assembly:'боковины прилегают к торцам'})
  ];
  if(p.shelf){
    const minPosition=template.rules.shelfMinBottom;
    const maxPosition=bodyHeight-template.rules.shelfMinTop-p.thickness;
    if(p.shelfQuantity===1 && (!Number.isFinite(p.shelfPosition)||p.shelfPosition<minPosition||p.shelfPosition>maxPosition)){
      validation.errors.push({level:'error',code:'SHELF_POSITION_OUT_OF_RANGE',parameter:'shelfPosition',message:`Высота установки полки должна быть от ${minPosition} до ${maxPosition} мм от внутреннего низа корпуса. Правило: не менее ${minPosition} мм снизу и ${template.rules.shelfMinTop} мм сверху.`});
      trace.push({id:'R-009',target:'shelfPosition',formula:'minBottom ≤ P ≤ H − C − T − minTop',inputs:{minBottom:minPosition,P:p.shelfPosition,H:p.height,C:p.floorGap,T:p.thickness,minTop:template.rules.shelfMinTop},result:'ошибка',explanation:`Полка должна оставлять минимум ${minPosition} мм свободного пространства снизу и ${template.rules.shelfMinTop} мм сверху.`});
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
    }
    trace.push({id:'R-009',target:'shelfPosition',formula:p.shelfQuantity===1?'P = высота установки; ограничения 150 мм снизу / 100 мм сверху':'равномерное распределение между ограничениями 150 мм снизу / 100 мм сверху',inputs:{P:p.shelfPosition,count:p.shelfQuantity,H:p.height,C:p.floorGap,T:p.thickness},result:p.shelfQuantity===1?p.shelfPosition:'автоматически',explanation:p.shelfQuantity===1?`Нижний свободный участок не менее ${minPosition} мм, верхний — не менее ${template.rules.shelfMinTop} мм. Значение P задаётся оператором.`:`При количестве полок больше одной они равномерно распределяются между минимально допустимыми нижней и верхней границами.`});
    let shelfLength, shelfWidth;
    if(p.shelfRemovable){
      const gap=template.rules.removableShelfGap;
      shelfLength=innerWidth-2*gap-2*p.edgeThickness;
      shelfWidth=p.depth-2*p.edgeThickness;
      if(shelfLength<=0||shelfWidth<=0){
        validation.errors.push({level:'error',code:'SHELF_DOES_NOT_FIT',parameter:'shelf',message:'Съёмная полка не помещается при заданных размерах.'});
        return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
      }
      trace.push({id:'R-008',target:'removableShelf',formula:'W − 2T − 2G − 2E; D − 2E',inputs:{W:p.width,T:p.thickness,G:gap,D:p.depth,E:p.edgeThickness},result:`${shelfLength} × ${shelfWidth}`,explanation:`Съёмная полка имеет кромку со всех четырёх сторон и дополнительный боковой зазор ${gap} мм с каждой стороны.`});
      parts.push(part('shelf','Полка съёмная',p.shelfQuantity,shelfLength,shelfWidth,p.thickness,['R-003','R-008'],{edge:['left','right','front','back'],shelfRemovable:true,shelfGap:gap}));
    } else {
      shelfLength=innerWidth; shelfWidth=p.depth-p.edgeThickness;
      trace.push({id:'R-004',target:'fixedShelf',formula:'D − E',inputs:{D:p.depth,E:p.edgeThickness},result:`${innerWidth} × ${shelfWidth}`,explanation:'Стационарная полка сопрягается с корпусом с трёх сторон; кромка нужна только на открытом переднем торце.'});
      parts.push(part('shelf','Полка',p.shelfQuantity,innerWidth,shelfWidth,p.thickness,['R-003','R-004'],{edge:['front'],shelfRemovable:false}));
    }
  }
  if(p.doors>0){
    const gap=template.rules.doorGap, doorHeight=bodyHeight-2*gap, doorWidth=(innerWidth-2*gap-(p.doors-1)*gap)/p.doors;
    if(doorHeight<=0||doorWidth<=0){
      validation.errors.push({level:'error',code:'DOORS_DO_NOT_FIT',parameter:'doors',message:'Двери не помещаются в проём при заданных размерах.'});
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],warnings:[...validation.errors,...validation.warnings],trace};
    }
    trace.push({id:'R-005',target:'doorGap',formula:'правило = 2 мм',inputs:{},result:gap,explanation:'Между дверью и корпусом, а также между двумя дверями оставляется зазор 2 мм.'});
    trace.push({id:'R-006',target:'doorSize',formula:'(W − 2T − 2G − (N − 1)G) / N × (H − C − 2G)',inputs:{W:p.width,T:p.thickness,G:gap,N:p.doors,H:p.height,C:p.floorGap},result:`${doorWidth} × ${doorHeight}`,explanation:`Размер каждой двери рассчитывается по проёму и обязательным зазорам. Кромка автоматически назначается по всем четырём торцам.`});
    parts.push(part('door','Дверь',p.doors,doorWidth,doorHeight,p.thickness,['R-005','R-006'],{edge:['left','right','front','back'],doorGap:gap}));
  }
  const effectiveParts=applyEdgeOverrides(parts,project.edgeOverrides);
  trace.push({id:'R-007',target:'edgeRules',formula:'расчёт + ручные переопределения',inputs:{},result:'автоматически с возможностью изменения',explanation:'Кромка рассчитывается правилом. Оператор может явно включить или выключить отдельную сторону детали; изменение сохраняется в проекте.'});
  const assembly=buildAssembly(effectiveParts,p,template);
  return {valid:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},parts:effectiveParts,assembly,warnings:validation.warnings,trace,rules:{doorGap:template.rules.doorGap,removableShelfGap:template.rules.removableShelfGap,edgeThickness:p.edgeThickness,shelfMinBottom:template.rules.shelfMinBottom,shelfMinTop:template.rules.shelfMinTop}};
}

export function exportCsv(result){
  const header=['ID детали','Название','Количество','Длина, мм','Ширина, мм','Толщина, мм','Материал','Кромка','Комментарий','Статус'];
  const rows=result.parts.map(x=>[x.id,x.name,x.quantity,x.length,x.width,x.thickness,x.material,x.edge.join(', '),x.note,result.valid?'OK':'ОШИБКА']);
  return [header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(';')).join('\r\n');
}
