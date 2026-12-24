import { estimateHinges } from './hinges.js';
const SCHEMA_VERSION = 1;
const RULES_VERSION = '0.7.0';

// Правила и технологические значения шаблонов лежат в src/rules/*.json — см. README.
// Модуль src/rules.generated.js собирается из них скриптом scripts/generate-rules.mjs.
import { PRODUCT_TEMPLATES, TEMPLATE_ORDER } from './rules.generated.js';
import { calculateContour } from './contour-engine.js';

export { PRODUCT_TEMPLATES, TEMPLATE_ORDER };

// Варианты задней стенки и установки дверей вынесены в общий модуль:
// их использует и прямоугольный, и контурный расчёт.
export { BACK_PANELS, BACK_MOUNTS, DOOR_MOUNTS, backMountFor } from './panels.js';
import { BACK_PANELS, BACK_MOUNTS, DOOR_MOUNTS, backMountFor } from './panels.js';
// Глубина полки задаётся от задней плоскости корпуса вперёд. Доли берутся из правила
// shelfDepthFractions, «custom» — прямое значение в миллиметрах от оператора.
export const SHELF_DEPTH_MODES = {
  full: { id: 'full', name: 'На всю глубину' },
  half: { id: 'half', name: 'Половина глубины' },
  third: { id: 'third', name: 'Треть глубины' },
  custom: { id: 'custom', name: 'Своя, мм' }
};
export const MAX_SHELVES = PRODUCT_TEMPLATES['cabinet-base']?.rules?.maxShelves ?? 3;

export const DEFAULT_PROJECT = {
  id: crypto.randomUUID(), name: 'Новая тумба', schemaVersion: SCHEMA_VERSION,
  rulesVersion: RULES_VERSION, template: 'cabinet-base',
  parameters: {
    width: 800, height: 700, depth: 450, thickness: 16,
    floorGap: PRODUCT_TEMPLATES['cabinet-base'].rules.floorGap,
    doors: 0, doorMount: 'overlay',
    shelfCount: 0, shelfRemovable: false, shelfHeights: [],
    // Глубина каждой полки: массивы по номеру полки, скалярные значения — общий вариант по умолчанию.
    shelfDepthMode: 'full', shelfDepth: null, shelfDepthModes: [], shelfDepths: [],
    backPanel: 'none', backPanelMount: 'overlay',
    topOverhangSide: 0, topOverhangFront: 0,
    edgeThickness: PRODUCT_TEMPLATES['cabinet-base'].rules.edgeThickness
  },
  edgeOverrides: {}
};

// Старые проекты хранили полку булевым shelf — приводим к количеству.
export function normalizeShelfCount(parameters) {
  if (Number.isFinite(parameters.shelfCount)) return parameters.shelfCount;
  return parameters.shelf ? 1 : 0;
}

// Глубина задаётся для каждой полки отдельно: массивы по индексу полки, а скалярные
// shelfDepth / shelfDepthMode из старых проектов работают как значение по умолчанию.
export function shelfDepthModeAt(parameters, index = 0) {
  const modes = Array.isArray(parameters.shelfDepthModes) ? parameters.shelfDepthModes : [];
  const mode = modes[index] ?? parameters.shelfDepthMode ?? 'full';
  return SHELF_DEPTH_MODES[mode] ? mode : 'full';
}
export function shelfDepthValueAt(parameters, index = 0) {
  const depths = Array.isArray(parameters.shelfDepths) ? parameters.shelfDepths : [];
  const raw = depths[index];
  if (raw === null || raw === undefined || raw === '') return Number(parameters.shelfDepth);
  return Number(raw);
}
// R-017: полка не обязана идти на всю глубину. Отсчёт — от задней плоскости внутреннего
// пространства вперёд, доступная глубина уже учитывает стенку и вкладную дверь.
export function resolveShelfDepth(parameters, rules, availableDepth, index = 0) {
  const mode = shelfDepthModeAt(parameters, index);
  if (mode === 'custom') {
    const value = Number(shelfDepthValueAt(parameters, index));
    // Пустое поле — не ошибка: считаем, что оператор ещё не задал значение, и берём полную глубину.
    if (Number.isFinite(value) && value > 0) return Math.round(value);
    return Math.round(availableDepth);
  }
  const fraction = Number(rules?.shelfDepthFractions?.[mode]);
  return Math.round(availableDepth * (Number.isFinite(fraction) ? fraction : 1));
}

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
  const shelfCount = normalizeShelfCount(parameters);
  if (!Number.isInteger(shelfCount) || shelfCount < 0 || shelfCount > MAX_SHELVES) errors.push({ level:'error', code:'INVALID_SHELF_COUNT', parameter:'shelfCount', message:`Количество полок должно быть целым от 0 до ${MAX_SHELVES}.` });
  if (!BACK_PANELS[parameters.backPanel ?? 'none']) errors.push({ level:'error', code:'INVALID_BACK_PANEL', parameter:'backPanel', message:'Неизвестный вариант задней стенки.' });
  if (!BACK_MOUNTS[parameters.backPanelMount ?? 'overlay']) errors.push({ level:'error', code:'INVALID_BACK_MOUNT', parameter:'backPanelMount', message:'Неизвестный способ установки задней стенки.' });
  if (!DOOR_MOUNTS[parameters.doorMount ?? 'overlay']) errors.push({ level:'error', code:'INVALID_DOOR_MOUNT', parameter:'doorMount', message:'Неизвестный способ установки дверей.' });
  // Режим и своя глубина проверяются по каждой полке: у каждой свой номер и своё значение.
  // Пустое поле своей глубины — не ошибка: значение просто ещё не задано, берётся полная глубина.
  const modesIn = Array.isArray(parameters.shelfDepthModes) ? parameters.shelfDepthModes : [];
  const depthsIn = Array.isArray(parameters.shelfDepths) ? parameters.shelfDepths : [];
  // Лишние значения из массивов (например, оставшиеся от большего числа полок) расчёта не касаются.
  const rows = Number.isInteger(shelfCount) ? Math.max(shelfCount, 0) : Math.max(modesIn.length, depthsIn.length);
  for (let i = 0; i < rows; i += 1) {
    const mode = modesIn[i] ?? parameters.shelfDepthMode ?? 'full';
    if (!SHELF_DEPTH_MODES[mode]) errors.push({ level:'error', code:'INVALID_SHELF_DEPTH_MODE', parameter:'shelfDepthModes', message:`Полка ${i + 1}: неизвестный вариант глубины полки.` });
    const rawDepth = depthsIn[i] ?? parameters.shelfDepth;
    const depth = Number(rawDepth);
    if (mode === 'custom' && rawDepth !== null && rawDepth !== undefined && rawDepth !== '' && !Number.isNaN(depth) && !(depth > 0)) errors.push({ level:'error', code:'INVALID_SHELF_DEPTH', parameter:'shelfDepths', message:`Полка ${i + 1}: глубина полки должна быть больше нуля.` });
  }
  if (rows === 0) {
    if (!SHELF_DEPTH_MODES[parameters.shelfDepthMode ?? 'full']) errors.push({ level:'error', code:'INVALID_SHELF_DEPTH_MODE', parameter:'shelfDepthMode', message:'Неизвестный вариант глубины полки.' });
    const rawDepth = parameters.shelfDepth, depth = Number(rawDepth);
    if ((parameters.shelfDepthMode ?? 'full') === 'custom' && rawDepth !== null && rawDepth !== '' && !Number.isNaN(depth) && !(depth > 0)) errors.push({ level:'error', code:'INVALID_SHELF_DEPTH', parameter:'shelfDepth', message:'Глубина полки должна быть больше нуля.' });
  }
  for (const key of ['topOverhangSide', 'topOverhangFront']) {
    if (!Number.isFinite(parameters[key]) || parameters[key] < 0) errors.push({ level:'error', code:'INVALID_OVERHANG', parameter:key, message:'Свес столешницы не может быть отрицательным.' });
  }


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
  const halfW = p.width / 2, halfD = p.depth / 2, T = p.thickness, C = p.floorGap;
  const carcassTop = g.carcassTop;
  const innerHalf = g.innerWidth / 2;
  const back = g.backThickness;
  const inset = g.backMount === 'inset';
  const insetDoors = p.doors > 0 && g.doorMount === 'inset';
  // W × H × D — это внешний габарит готового изделия, а не только корпуса. Всё, что выступает
  // за корпус — задняя стенка «в нахлёст» и накладной фасад с отступом, — забирает глубину у
  // самого корпуса, а не добавляет её к габариту: изделие обязано вписаться в заданный размер.
  const zRear = -halfD, zFront = halfD;
  // Стенка «в нахлёст» стоит снаружи корпуса и забирает задние tb мм габарита; стенка «внутрь»
  // располагается в самом корпусе, поэтому его глубину не трогает.
  const zCarcassBack = !inset && back > 0 ? zRear + back : zRear;
  const zCarcassFront = p.doors > 0 && !insetDoors ? zFront - (template.rules.doorStandoff + T) : zFront;
  // Внутреннее пространство: от задней стенки (она занимает задние tb мм) до передней плоскости
  // корпуса или до вкладной двери, которая сидит в проёме и занимает его передние T мм.
  const zInteriorBack = back > 0 ? zRear + back : zRear;
  const list = [];

  // Цоколь утоплен на recess со всех сторон — получается выемка, за которую удобно браться.
  // По высоте он равен зазору от пола, а не толщине материала: изделие должно стоять на нужной высоте.
  const recess = g.plinthRecess;
  const plinthBack = zCarcassBack + recess, plinthFront = zCarcassFront - recess;
  if (C > 0 && halfW - recess > 0 && plinthFront - plinthBack > 0) {
    list.push(instance('plinth-1', 'plinth', 'Цоколь',
      [-(halfW - recess), 0, plinthBack], [halfW - recess, C, plinthFront], C, { material: 'ЛДСП' }));
  }

  list.push(instance('side-left-1', 'side-left', 'Боковина левая', [-halfW, C, zCarcassBack], [-halfW + T, carcassTop, zCarcassFront], T));
  list.push(instance('side-right-1', 'side-right', 'Боковина правая', [halfW - T, C, zCarcassBack], [halfW, carcassTop, zCarcassFront], T));
  list.push(instance('bottom-1', 'bottom', 'Дно', [-innerHalf, C, zCarcassBack], [innerHalf, C + T, zCarcassFront], T));

  // Столешница накрывает изделие целиком: от задней плоскости (вместе со стенкой «в нахлёст»)
  // до лицевой плоскости фасада. Свесы задаёт оператор, они добавляются к габариту.
  list.push(instance('top-1', 'top', 'Столешница',
    [-(halfW + g.topOverhangSide), carcassTop, zRear],
    [halfW + g.topOverhangSide, carcassTop + T, zFront + g.topOverhangFront], T));

  if (back > 0) {
    // Задние tb мм габарита занимает стенка — и при установке внутрь, и при установке в нахлёст.
    // Разница в том, внутри она или снаружи: внутри уже по ширине и между дном и столешницей.
    list.push(inset
      ? instance('back-1', 'back', g.backName, [-innerHalf, C + T, zRear], [innerHalf, carcassTop, zRear + back], back, { material: g.backMaterial, bandable: g.backBandable })
      : instance('back-1', 'back', g.backName, [-halfW, C, zRear], [halfW, carcassTop, zRear + back], back, { material: g.backMaterial, bandable: g.backBandable }));
  }

  const gap = p.shelfRemovable ? template.rules.removableShelfGap : 0;
  // Полки разной глубины — разные детали: группируем их по глубине, чтобы спецификация
  // не показывала одну позицию с чужим размером.
  const depthGroups = new Map();
  const partIdForDepth = depth => {
    const key = String(Math.round(depth));
    if (!depthGroups.has(key)) depthGroups.set(key, depthGroups.size === 0 ? 'shelf' : `shelf-g${depthGroups.size + 1}`);
    return depthGroups.get(key);
  };
  // Расстановка посчитана снизу вверх, а полки нумеруются сверху вниз: детали собираем
  // по номерам, чтобы «Полка 1» была верхней — и в спецификации, и в номерах деталей.
  const shelfRows = g.shelfCentres.map((centre, index) => ({
    centre, index, number: Number.isInteger(g.shelfOrder?.[index]) ? g.shelfOrder[index] : index
  })).sort((a, b) => a.number - b.number);
  shelfRows.forEach(({ centre, index, number }) => {
    const y0 = centre - T / 2;
    const shelfDepth = g.shelfDepths?.[index] ?? g.shelfDepth;
    const partId = partIdForDepth(shelfDepth);
    // Полка идёт от задней плоскости внутреннего пространства вперёд на заданную глубину (R-017).
    list.push(instance(`shelf-${number + 1}`, partId, p.shelfRemovable ? 'Полка съёмная' : 'Полка',
      [-innerHalf + gap, y0, zInteriorBack], [innerHalf - gap, y0 + T, zInteriorBack + shelfDepth], T,
      { shelfRemovable: p.shelfRemovable, occurrence: number + 1, shelfIndex: number, shelfDepth,
        // Съёмная полка вынимается, поэтому кромится по всем четырём торцам — даже там,
        // где примыкает к стенке: сзади дополнительного зазора нет, полка упирается в неё.
        forceBanding: Boolean(p.shelfRemovable) }));
  });

  if (p.doors > 0) {
    // Накладная дверь считается от наружной ширины и стоит перед корпусом.
    // Вкладная — от проёма между боковинами, дном и столешницей, с зазором по всему контуру.
    const doorGap = insetDoors ? template.rules.doorInsetGap : template.rules.doorGap;
    const between = template.rules.doorGapBetween;
    const doorHeight = insetDoors
      ? carcassTop - (C + T) - 2 * doorGap
      : g.bodyHeight - doorGap;
    const doorWidth = insetDoors
      ? (g.innerWidth - 2 * doorGap - (p.doors - 1) * between) / p.doors
      : (p.width - 2 * doorGap - (p.doors - 1) * between) / p.doors;
    const x0 = insetDoors ? -innerHalf + doorGap : -halfW + doorGap;
    const y0 = insetDoors ? C + T + doorGap : C;
    // Оба фасада занимают передние T мм габарита: лицевая плоскость изделия — это их плоскость.
    const z0 = zFront - T;
    for (let i = 0; i < p.doors; i++) {
      const x = x0 + i * (doorWidth + between);
      list.push(instance(`door-${i + 1}`, 'door', 'Дверь',
        [x, y0, z0], [x + doorWidth, y0 + doorHeight, z0 + T], T, { occurrence: i + 1, doorMount: g.doorMount }));
    }
  }
  return list;
}


// R-012: зона полок — между правилом «от низа» и низом столешницы минус правило «от верха».
export function shelfZone(parameters, rules) {
  const carcassTop = parameters.height - parameters.thickness;
  return {
    start: parameters.floorGap + rules.shelfBottomClearance + parameters.thickness / 2,
    end: carcassTop - rules.shelfTopClearance - parameters.thickness / 2
  };
}

export function shelfPositions(parameters, rules, count) {
  const zone = shelfZone(parameters, rules);
  const span = zone.end - zone.start;
  if (count <= 0 || !(span > 0)) return [];
  return Array.from({ length: count }, (_, i) => zone.start + span * (i + 0.5) / count);
}

// Высота полки задаётся оператором как расстояние от пола до верха полки.
// Закреплённые полки делят зону на отрезки: незаданные распределяются по свободному месту,
// поэтому соседи разъезжаются, а не упираются в закреплённую и не вызывают ложную ошибку.
export function resolveShelves(parameters, rules, count, availableDepth = 0) {
  const zone = shelfZone(parameters, rules);
  const span = zone.end - zone.start;
  const T = parameters.thickness;
  const given = Array.isArray(parameters.shelfHeights) ? parameters.shelfHeights : [];
  const errors = [];
  if (count > 0 && !(span > 0)) {
    errors.push({ level: 'error', code: 'SHELVES_DO_NOT_FIT', parameter: 'shelfCount',
      message: `Полки не помещаются: между правилом «${rules.shelfBottomClearance} мм от низа» и «${rules.shelfTopClearance} мм от верха» нет места.` });
    return { centres: [], depths: [], order: [], errors };
  }
  const bottomLimit = parameters.floorGap + rules.shelfBottomClearance;
  const topLimit = zone.end + T / 2;   // верх полки не ближе shelfTopClearance к низу столешницы
  const pinned = [];
  for (let i = 0; i < count; i++) {
    const value = given[i];
    if (!Number.isFinite(value)) continue;
    const centre = value - T / 2;
    if (centre - T / 2 < bottomLimit - EPS) {
      errors.push({ level: 'error', code: 'SHELF_TOO_LOW', parameter: 'shelfHeights',
        message: `Полка ${i + 1}: высота ${value} мм нарушает правило — от низа корпуса должно оставаться не меньше ${rules.shelfBottomClearance} мм.` });
    }
    if (value > topLimit + EPS) {
      errors.push({ level: 'error', code: 'SHELF_TOO_HIGH', parameter: 'shelfHeights',
        message: `Полка ${i + 1}: высота ${value} мм нарушает правило — до низа столешницы должно оставаться не меньше ${rules.shelfTopClearance} мм.` });
    }
    pinned.push({ index: i, centre });
  }
  pinned.sort((a, b) => a.centre - b.centre || a.index - b.index);
  const rows = [];
  if (pinned.length === 0) {
    // Ничего не задано — полки стоят равномерно по всей зоне. Полки нумеруются сверху вниз,
    // поэтому первый номер получает самую верхнюю позицию.
    for (let i = 0; i < count; i++) rows.push({ centre: Math.round(zone.start + span * (i + 0.5) / count), index: count - 1 - i });
  } else {
    const taken = new Set(pinned.map(p => p.index));
    const free = [];
    for (let i = 0; i < count; i++) if (!taken.has(i)) free.push(i);
    // Места раздаются снизу вверх, а номера — сверху вниз: младший номер достаётся
    // самой верхней из свободных полок, поэтому свободные номера берём в обратном порядке.
    const freeTopDown = [...free].reverse();
    // Отрезки: от низа зоны до первой закреплённой, между закреплёнными, от последней до верха.
    const edges = [zone.start, ...pinned.map(p => p.centre), zone.end];
    const lengths = edges.slice(1).map((edge, g) => Math.max(0, edge - edges[g]));
    // Полку ставим только в отрезок, где до обеих границ остаётся не меньше толщины материала:
    // иначе она упрётся в закреплённую соседку. Сначала по одной — начиная с самого длинного
    // отрезка, затем остаток раздаётся по кругу, тоже от длинных к коротким.
    const byLength = lengths.map((_, g) => g).sort((a, b) => lengths[b] - lengths[a]);
    const roomy = byLength.filter(g => lengths[g] >= 2 * T);
    const order = roomy.length ? roomy : byLength.slice(0, 1);
    const quota = lengths.map(() => 0);
    let left = free.length;
    for (const g of order) { if (left <= 0) break; quota[g] += 1; left -= 1; }
    while (left > 0) {
      const before = left;
      for (const g of order) { if (left <= 0) break; quota[g] += 1; left -= 1; }
      if (left === before) break;
    }
    let cursor = 0;
    lengths.forEach((length, g) => {
      for (let j = 0; j < quota[g]; j++) {
        rows.push({ centre: Math.round(edges[g] + length * (j + 0.5) / quota[g]), index: freeTopDown[cursor] });
        cursor += 1;
      }
    });
    for (const p of pinned) rows.push({ centre: Math.round(p.centre), index: p.index });
  }
  // Полки нумеруются сверху вниз, поэтому глубина каждой едет вместе со своим центром.
  rows.sort((a, b) => a.centre - b.centre || a.index - b.index);
  const sorted = rows.map(r => r.centre);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] < T - EPS) {
      errors.push({ level: 'error', code: 'SHELVES_OVERLAP', parameter: 'shelfHeights',
        message: `Полка ${rows[i - 1].index + 1} (${sorted[i - 1] + T / 2} мм) и полка ${rows[i].index + 1} (${sorted[i] + T / 2} мм) стоят ближе ${T} мм друг к другу. Раздвиньте их или уберите лишнюю.` });
      break;
    }
  }
  // Порядок: какой номер ввода оказался какой полкой снизу вверх. Он нужен, чтобы интерфейс
  // показывал рассчитанную высоту именно своей полки, а не соседней.
  const depths = rows.map(r => resolveShelfDepth(parameters, rules, availableDepth, r.index));
  return { centres: sorted, depths, order: rows.map(r => r.index), errors };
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

// «1 правка», «2 правки», «5 правок»: по-русски окончание зависит от последней цифры.
export function pluralRu(count, one, few, many) {
  const tens = Math.abs(count) % 100, last = tens % 10;
  if (tens > 10 && tens < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

// R-011: ручное переопределение накладывается на рассчитанное значение и не затирает его.
// Материал, который не кромится (оргалит), не получает кромку ни по расчёту, ни вручную.
function applyOverrides(records, partOverride, options = {}) {
  const { bandable = true, forceBanding = false } = options;
  for (const r of records) {
    // Съёмная полка кромится и там, где примыкает к соседу: она вынимается, её торец открыт.
    r.required = forceBanding && r.closed;
    r.calculated = bandable && (!r.closed || forceBanding);
    const manual = partOverride?.[r.side];
    r.overridden = bandable && typeof manual === 'boolean' && manual !== r.calculated;
    r.banded = bandable && typeof manual === 'boolean' ? manual : r.calculated;
    if (!bandable) r.reason = `${r.reason} Материал не кромится — кромка не назначается.`;
    else if (r.required) r.reason = `${r.reason} Полка съёмная: торец примыкает к соседней детали, но деталь вынимается — кромка нужна.`;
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
    const bandable = inst.bandable !== false;
    const records = applyOverrides(banding.get(inst.id), overrides[inst.partId], { bandable, forceBanding: inst.forceBanding === true });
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
      edges: ordered, lengthAxis, widthAxis, thicknessAxis: inst.thicknessAxis, bandable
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

  // Контурный режим: внешний полигон задан — корпус строится из панелей вдоль рёбер
  // (угловые тумбы). Прямоугольные проекты без contour идут старым путём.
  if (Array.isArray(project.contour?.points)) {
    // Пустая доска — стартовое состояние приложения: расчёта ещё нет, это не ошибка.
    if (project.contour.points.length === 0) return {
      valid: false, empty: true, schemaVersion: SCHEMA_VERSION, rulesVersion: RULES_VERSION,
      template: template.id, templateName: template.name,
      bounds: null, parts: [], hardware: [], assembly: emptyAssembly(),
      warnings: [], trace: [], rules: null
    };
    if (project.contour.points.length > 0) {
      return calculateContour(project, template, {
        SCHEMA_VERSION, RULES_VERSION,
        templateId: template.id, templateName: template.name,
        coordinateSystem: ASSEMBLY_COORDINATES
      });
    }
  }

  const validation = validateInput(p);
  if (validation.errors.length) return { valid:false, schemaVersion:SCHEMA_VERSION, rulesVersion:RULES_VERSION, template:template.id, templateName:template.name, parts:[], assembly:emptyAssembly(), warnings:[...validation.errors,...validation.warnings], trace:[] };

  const carcassTop = p.height - p.thickness;   // столешница лежит сверху, поэтому корпус ниже на свою толщину
  const bodyHeight = carcassTop - p.floorGap;
  const innerWidth = p.width - 2*p.thickness;
  const back = BACK_PANELS[p.backPanel ?? 'none'];
  const backThickness = back.thickness === 'body' ? p.thickness : back.thickness;
  const requestedMount = BACK_MOUNTS[p.backPanelMount ?? 'overlay'].id;
  const backMount = backMountFor(back, requestedMount);
  if (backThickness > 0 && requestedMount !== backMount) validation.warnings.push({ level:'warning', code:'BACK_MOUNT_NOT_SUPPORTED', parameter:'backPanelMount',
    message:`«${back.name}» ставят только ${BACK_MOUNTS[backMount].name.toLowerCase()}: вариант «${BACK_MOUNTS[requestedMount].name.toLowerCase()}» этому материалу недоступен.` });
  const doorMount = DOOR_MOUNTS[p.doorMount ?? 'overlay'].id;
  const shelfCount = normalizeShelfCount(p);
  const invalid = (extra = []) => ({valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...extra,...validation.warnings],trace:[]});

  if (backThickness >= p.depth && backMount === 'inset') {
    return invalid([{level:'error',code:'BACK_PANEL_TOO_THICK',parameter:'backPanel',message:`Задняя стенка ${backThickness} мм не помещается в глубину ${p.depth} мм при установке внутрь.`}]);
  }
  if (backThickness > 0 && backMount === 'inset' && carcassTop - (p.floorGap + 2*p.thickness) <= 0) {
    return invalid([{level:'error',code:'BACK_PANEL_DOES_NOT_FIT',parameter:'backPanelMount',message:'Для установки внутрь корпуса не хватает высоты между дном и столешницей.'}]);
  }
  // recess — максимум, а не жёсткое требование: в узком изделии он уменьшается сам.
  const plinthRecess = Math.max(0, Math.min(template.rules.plinthRecess, Math.min(p.width, p.depth) / 2 - p.thickness));
  // Об уменьшении утопления оператор узнаёт предупреждением, а не молчаливой правкой: README R-015.
  if (p.floorGap > 0 && plinthRecess < template.rules.plinthRecess) {
    validation.warnings.push({ level: 'warning', code: 'PLINTH_RECESS_REDUCED', parameter: 'width',
      message: `Утопление цоколя уменьшено с ${template.rules.plinthRecess} до ${plinthRecess} мм: при ширине ${p.width} и глубине ${p.depth} мм больше не помещается.` });
  }
  const insetDoors = p.doors > 0 && doorMount === 'inset';
  // Что забирает глубину у корпуса внутри заданного габарита: задняя стенка и накладной фасад.
  const depthReserved = (backMount === 'overlay' ? backThickness : 0) + (p.doors > 0 && !insetDoors ? template.rules.doorStandoff + p.thickness : 0);
  const carcassDepth = p.depth - depthReserved;
  if (!(carcassDepth > 0)) {
    return invalid([{level:'error',code:'DEPTH_TOO_SMALL',parameter:'depth',message:`Глубины ${p.depth} мм не хватает: ${backThickness ? `задняя стенка ${backThickness} мм` : ''}${backThickness && p.doors > 0 && !insetDoors ? ' и ' : ''}${p.doors > 0 && !insetDoors ? `накладной фасад ${template.rules.doorStandoff + p.thickness} мм` : ''} занимают ${depthReserved} мм из габарита, на корпус ничего не остаётся.`}]);
  }
  // Доступная глубина внутреннего пространства: от задней стенки до передней плоскости корпуса
  // или до вкладной двери. Вкладная дверь занимает передние T мм проёма, и полка останавливается
  // не вплотную к ней, а с зазором doorInsetGap — тем же, что оставлен по периметру двери: торец
  // не должен тереть по фасаду и мешать ему закрываться.
  const doorClearance = insetDoors ? template.rules.doorInsetGap : 0;
  const zInteriorBack = backThickness > 0 ? -p.depth / 2 + backThickness : -p.depth / 2;
  const zInteriorFront = (insetDoors
    ? p.depth / 2 - p.thickness - doorClearance
    : p.depth / 2 - (p.doors > 0 && !insetDoors ? template.rules.doorStandoff + p.thickness : 0));
  const availableDepth = zInteriorFront - zInteriorBack;
  const shelves = resolveShelves(p, template.rules, shelfCount, availableDepth);
  if (shelves.errors.length) return invalid(shelves.errors);
  // Глубина проверяется для каждой полки отдельно: у каждой свой номер и своё значение.
  const depthErrors = shelves.depths.map((depth, i) => {
    if (!(depth > 0)) return {level:'error',code:'SHELF_DOES_NOT_FIT',parameter:'shelfDepths',message:`Глубина полки ${shelves.order[i] + 1}: ${depth} мм не помещается — доступная глубина ${Math.round(availableDepth)} мм.`};
    if (depth > availableDepth + EPS) return {level:'error',code:'SHELF_DEPTH_TOO_BIG',parameter:'shelfDepths',message:`Глубина полки ${shelves.order[i] + 1}: ${depth} мм больше доступной — внутри корпуса остаётся только ${Math.round(availableDepth)} мм.`};
    return null;
  }).filter(Boolean);
  if (depthErrors.length) return invalid(depthErrors);
  const shelfDepths = shelves.depths;
  // Полки нумеруются сверху вниз, а расставлены снизу вверх: наружу глубины и режимы
  // отдаём по номерам полок — иначе глубина полки № 1 показала бы нижнюю.
  const depthsByNumber = [];
  shelves.order.forEach((inputIndex, row) => { depthsByNumber[inputIndex] = shelfDepths[row]; });
  const shelfDepth = shelfDepths[0] ?? Math.round(availableDepth);

  const trace = [
    {id:'R-001',target:'floorGap',formula:'из правил шаблона',inputs:{},result:p.floorGap,explanation:`Зазор снизу ${p.floorGap} мм задан правилом шаблона «${template.name}». Пользователь его не вводит.`},
    {id:'R-002',target:'bodyHeight',formula:'H − T − C',inputs:{H:p.height,T:p.thickness,C:p.floorGap},result:bodyHeight,explanation:`${bodyHeight} мм = общая высота ${p.height} мм − столешница ${p.thickness} мм − зазор от пола ${p.floorGap} мм. Это высота корпуса между полом и низом столешницы.`},
    {id:'R-003',target:'innerWidth',formula:'W − 2T',inputs:{W:p.width,T:p.thickness},result:innerWidth,explanation:`${innerWidth} мм = внешняя ширина ${p.width} мм − левая и правая боковины по ${p.thickness} мм.`},
    {id:'R-014',target:'countertop',formula:'W + 2·свес; до лицевой плоскости фасада + свес спереди',inputs:{W:p.width,D:p.depth,side:p.topOverhangSide,front:p.topOverhangFront,tb:backThickness,mount:backMount},result:`${p.width + 2*p.topOverhangSide} × ${p.depth + p.topOverhangFront}`,explanation:'Столешница: всегда лежит поверх боковин, задней стенки, фасадов и закрывает их сверху.'},
    {id:'R-015',target:'plinth',formula:`габарит − 2·${plinthRecess} мм, высота = зазору от пола`,inputs:{W:p.width,D:p.depth,C:p.floorGap},result:`${p.width - 2*plinthRecess} × ${Math.round(carcassDepth - 2*plinthRecess)} × ${p.floorGap}`,explanation:`Цоколь закрывает зазор от пола и утоплен на ${plinthRecess} мм с каждой стороны, поэтому по периметру получается выемка, за которую изделие удобно брать. По высоте он равен зазору ${p.floorGap} мм, Для примера в данном случае, он из одного элемента. Конструкция из полос будет немного легче.`},
    {id:'R-018',target:'overall',formula:'W × H × D — внешний габарит; выступающее забирает глубину у корпуса',inputs:{W:p.width,H:p.height,D:p.depth,tb:backThickness,mount:backMount,doors:p.doors,doorMount,reserved:depthReserved},result:`корпус ${carcassDepth} мм из ${p.depth} мм`,explanation:`Заданные ${p.width} × ${p.height} × ${p.depth} мм — это внешний габарит готового изделия. ${depthReserved > 0 ? `Из глубины ${p.depth} мм ${[backMount === 'overlay' && backThickness > 0 ? `задняя стенка ${backThickness} мм` : null, p.doors > 0 && !insetDoors ? `накладной фасад ${template.rules.doorStandoff + p.thickness} мм` : null].filter(Boolean).join(' и ')} забирают ${depthReserved} мм, поэтому корпус получается глубиной ${carcassDepth} мм. ` : ''}Свесы столешницы — осознанная добавка оператора, они увеличивают габарит сверх заданного.`}
  ];

  const instances = buildInstances(p, template, { bodyHeight, innerWidth, carcassTop, backThickness, backMount, backName: back.name, backMaterial: back.material, backBandable: back.bandable !== false, plinthRecess, topOverhangSide: p.topOverhangSide, topOverhangFront: p.topOverhangFront, shelfCentres: shelves.centres, shelfDepths, shelfOrder: shelves.order, shelfDepth, doorMount });
  const invalidExtent = instances.filter(i => AXES.some(a => !(i.max[a] - i.min[a] > 0)));
  if (invalidExtent.length) {
    const first = invalidExtent[0];
    const code = first.partId === 'door' ? 'DOORS_DO_NOT_FIT' : first.partId === 'shelf' ? 'SHELF_DOES_NOT_FIT' : 'PART_DOES_NOT_FIT';
    return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,{level:'error',code,parameter:first.partId,message:`«${first.name}» не помещается в изделие при заданных размерах.`},...validation.warnings],trace};
  }

  const banding = computeBanding(instances, p.edgeThickness);
  const specs = derivePartSpecs(instances, banding, p.edgeThickness, project.edgeOverrides);

  if (shelfCount > 0) {
    const span = shelfZone(p, template.rules);
    trace.push({id:'R-012',target:'shelfZone',formula:`от низа ≥ ${template.rules.shelfBottomClearance} мм, от верха ≥ ${template.rules.shelfTopClearance} мм`,inputs:{H:p.height,C:p.floorGap,T:p.thickness,N:shelfCount},result:`зона ${Math.round(span.start)}…${Math.round(span.end)} мм`,explanation:`Правило ограничивает зону установки полок: не ближе ${template.rules.shelfBottomClearance} мм к низу корпуса и ${template.rules.shelfTopClearance} мм к низу столешницы для удобства доступа с инструментом. Само правило для столов, тут просто для наглядности. Высота каждой полки задаётся отдельно; если она не указана, полки распределяются внутри зоны равномерно.`});
    const depthReason = backThickness > 0 ? ` − задняя стенка ${backThickness} мм` : '';
    const doorReason = insetDoors ? ` − вкладная дверь ${p.thickness} мм и зазор ${template.rules.doorInsetGap} мм до её задней плоскости` : '';
    const modes = depthsByNumber.map((_, i) => shelfDepthModeAt(p, i));
    const uniform = new Set(depthsByNumber).size === 1;
    trace.push({id:'R-017',target:'shelfDepth',formula:uniform && modes[0] === 'custom' ? 'по вводу оператора' : uniform ? `доступная глубина × ${template.rules.shelfDepthFractions?.[modes[0]] ?? 1}` : 'своя глубина для каждой полки',inputs:{D:p.depth,tb:backThickness,mount:backMount,doors:p.doors,doorMount,modes},result:depthsByNumber.map((d, i) => `полка ${i + 1}: ${d} мм`).join(', '),explanation:`Полка не обязана идти на всю глубину: она откладывается от задней плоскости корпуса вперёд на заданную глубину, передний торец остаётся открытым и кромится. Глубина задаётся для каждой полки отдельно —${depthsByNumber.map((d, i) => ` полка ${i + 1}: ${d} мм (${SHELF_DEPTH_MODES[modes[i]].name.toLowerCase()})`).join(';')}. Доступная глубина ${Math.round(availableDepth)} мм = глубина изделия ${p.depth} мм${depthReason}${doorReason}.`});
    if (p.shelfRemovable) {
      const gap = template.rules.removableShelfGap;
      trace.push({id:'R-008',target:'removableShelf',formula:'проём − 2G по бокам; сзади вплотную к стенке, спереди вровень с корпусом',inputs:{W:p.width,T:p.thickness,G:gap,D:p.depth,E:p.edgeThickness},result:`зазор ${gap} мм с каждой боковой стороны`,explanation:`Съёмная полка не прикасается к боковинам: технологический зазор ${gap} мм остаётся с каждой боковой стороны, поэтому боковые торцы открыты. Сзади дополнительного зазора нет — полка доходит до задней стенки вплотную, — но кромка на заднем торце всё равно нужна: полка вынимается, её торец должен быть закрыт. Спереди полка вровень с корпусом, торец открыт.`});
    } else {
      trace.push({id:'R-004',target:'fixedShelf',formula:'вплотную к боковинам, кромка по открытым торцам',inputs:{D:p.depth,E:p.edgeThickness},result:'левый и правый торцы закрыты',explanation:'Стационарная полка ставится вплотную к боковинам, поэтому её левый и правый торцы закрыты плоскостями боковин. Передний и задний торцы ни к чему не прикасаются — на них нужна кромка.'});
    }
  }

  if (p.doors > 0) {
    const gap = insetDoors ? template.rules.doorInsetGap : template.rules.doorGap;
    const between = template.rules.doorGapBetween;
    const standoff = template.rules.doorStandoff;
    const doorHeight = insetDoors ? carcassTop - (p.floorGap + p.thickness) - 2*gap : bodyHeight - gap;
    const doorWidth = insetDoors
      ? (innerWidth - 2*gap - (p.doors-1)*between) / p.doors
      : (p.width - 2*gap - (p.doors-1)*between) / p.doors;
    trace.push({id:'R-005',target:'doorGap',formula:insetDoors ? `правило: по контуру ${gap} мм, между дверями ${between} мм` : `правило: по контуру ${gap} мм, между дверями ${between} мм, отступ ${standoff} мм`,inputs:{},result:`${gap} / ${between} / ${standoff} мм`,explanation:`${insetDoors?'Зазор '+gap+' мм оставляется по всему контуру фасада':'Сверху и по бокам оставляется зазор '+gap+' мм; накладная дверь опускается до цоколя и перекрывает дно'} — сверху, снизу и по бокам, чтобы дверь при открывании не зацепляла углами корпус. Между двумя дверями зазор ${between} мм по той же причине.${insetDoors ? '' : ` Фасад отнесён от передней плоскости корпуса на ${standoff} мм, чтобы не тереть по кромкам при открывании.`}`});
    trace.push({id:'R-006',target:'doorSize',formula:insetDoors ? '(W − 2T − 2G − (N − 1)Gb) / N × (H − C − T − 2G)' : '(W − 2G − (N − 1)Gb) / N × (H − C − T − G)',inputs:{W:p.width,T:p.thickness,G:gap,Gb:between,N:p.doors,H:p.height,C:p.floorGap},result:`${doorWidth} × ${doorHeight}`,explanation:insetDoors
      ? `Фасад вкладной, поэтому размер считается от проёма между боковинами ${innerWidth} мм и между дном и низом столешницы: дверь входит внутрь и не должна выходить за наружный габарит ${p.width} мм. Из-за кругового зазора дверные торцы не прикасаются к корпусу, кромка назначается на все четыре стороны.`
      : `Фасад накладной, поэтому размер считается от наружной ширины изделия ${p.width} мм, а не от проёма между боковинами: изделие не должно выходить за свои габариты. Из-за зазоров дверные торцы не прикасаются к корпусу, кромка назначается на все четыре стороны.`});
    trace.push({id:'R-016',target:'doorMount',formula:insetDoors ? 'вкладная: проём − 2 мм по кругу' : 'накладная: на переднюю плоскость корпуса',inputs:{mount:doorMount,G:gap,T:p.thickness},result:DOOR_MOUNTS[doorMount].name,explanation:insetDoors
      ? `Дверь вкладная (утопленная): она входит в проём, поэтому от боковин, дна и столешницы со всех четырёх сторон остаётся зазор ${gap} мм по правилу, а петли — вкладные. Дверь занимает передние ${p.thickness} мм проёма, поэтому полка останавливается перед ней: доступная глубина уменьшается на толщину двери.`
      : `Дверь накладная: она лежит на передней плоскости корпуса и перекрывает её, поэтому её размер считается от наружного габарита. Фасад вписан в заданную глубину: его лицевая плоскость совпадает с передней плоскостью изделия, а корпус получается короче на отступ ${standoff} мм и толщину двери ${p.thickness} мм — общая глубина остаётся ${p.depth} мм, как задано.`});
  }

  if (backThickness > 0) {
    const bandable = back.bandable !== false;
    trace.push({id:'R-013',target:'backPanel',formula:backMount === 'inset' ? 'внутрь, между боковинами, дном и столешницей' : `задние ${backThickness} мм габарита`,inputs:{D:p.depth,tb:backThickness,mount:backMount},result:`${back.material} ${backThickness} мм, ${BACK_MOUNTS[backMount].name.toLowerCase()}`,explanation:backMount === 'inset'
      ? `Задняя стенка «${back.material}» ${backThickness} мм ставится внутрь корпуса: она зажата между боковинами, дном и столешницей, поэтому корпус сохраняет глубину ${p.depth} мм, а полка упирается в стенку и получается глубиной ${Math.round(availableDepth)} мм. Все четыре торца стенки закрыты сопрягаемыми деталями${bandable ? ' — кромка ей не нужна' : ''}.${bandable ? '' : ` Материал «${back.material}» кромкой не закрывается.`}`
      : `Задняя стенка «${back.material}» ${backThickness} мм накладывается на заднюю плоскость корпуса снаружи и занимает задние ${backThickness} мм заданного габарита: корпус и полки получают глубину ${carcassDepth} мм, а общая глубина изделия остаётся ${p.depth} мм, как задано. Стенка закрывает задние торцы боковин, дна и полок — по правилу R-007 кромка там не назначается. Сверху её закрывает столешница.${bandable ? '' : ` Материал «${back.material}» кромкой не закрывается: у неё не назначается кромка ни по одной стороне.`}`});
  }

  const partMeta = {
    'side-left': { name:'Боковина левая', trace:['R-002','R-007','R-010'], extra:{ assembly:'боковина задаёт внешний габарит по ширине' } },
    'side-right': { name:'Боковина правая', trace:['R-002','R-007','R-010'], extra:{ assembly:'боковина задаёт внешний габарит по ширине' } },
    'top': { name:'Столешница', trace:['R-014','R-007','R-010'], extra:{ assembly:'столешница лежит поверх корпуса и фасадов' } },
    'plinth': { name:'Цоколь', trace:['R-015','R-007','R-010'], extra:{ assembly:'цоколь утоплен, образует выемку по периметру' } },
    'bottom': { name:'Дно', trace:['R-003','R-007','R-010'], extra:{ assembly:'дно лежит между боковинами' } },
    'back': { name: back.name, trace:['R-013','R-007','R-010'], extra:{ assembly:'задняя стенка замыкает корпус сзади', material: back.material, backPanel: back.id } }
  };
  // Полки разной глубины — это разные позиции спецификации, поэтому их описание собирается
  // по факту: у каждой группы своя глубина, общий признак съёмности и общий набор правил.
  const shelfDepthByPart = new Map();
  for (const inst of instances) {
    if (inst.partId.startsWith('shelf') && !shelfDepthByPart.has(inst.partId)) shelfDepthByPart.set(inst.partId, inst.shelfDepth);
  }
  const shelfMeta = id => ({
    name: p.shelfRemovable ? 'Полка съёмная' : 'Полка',
    trace: ['R-003', p.shelfRemovable ? 'R-008' : 'R-004', 'R-017', 'R-007', 'R-010'],
    extra: { shelfRemovable: p.shelfRemovable, shelfGap: p.shelfRemovable ? template.rules.removableShelfGap : 0, shelfDepth: shelfDepthByPart.get(id) }
  });
  partMeta['door'] = { name:'Дверь', trace:['R-005','R-006','R-016','R-007','R-010'], extra:{ doorGap: insetDoors ? template.rules.doorInsetGap : template.rules.doorGap, doorGapBetween: template.rules.doorGapBetween, doorStandoff: insetDoors ? 0 : template.rules.doorStandoff, doorMount } };

  const parts = [];
  for (const [partId, spec] of specs) {
    if (!(spec.length > 0) || !(spec.width > 0) || !(spec.thickness > 0)) {
      validation.errors.push({level:'error',code:'PART_DOES_NOT_FIT',parameter:partId,message:`«${partMeta[partId].name}» после кромления ${p.edgeThickness} мм не имеет положительного размера. Увеличьте габарит или уменьшите толщину кромки.`});
      return {valid:false,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,parts:[],assembly:emptyAssembly(),warnings:[...validation.errors,...validation.warnings],trace};
    }
    const meta = partId.startsWith('shelf') ? shelfMeta(partId) : partMeta[partId];
    const quantity = instances.filter(i => i.partId === partId).length;
    parts.push(part(partId, meta.name, quantity, spec.length, spec.width, spec.thickness, meta.trace, { ...meta.extra, edge: spec.edge, calculatedEdge: spec.calculatedEdge, edges: spec.edges, bandable: spec.bandable, lengthAxis: spec.lengthAxis, widthAxis: spec.widthAxis, thicknessAxis: spec.thicknessAxis }));
  }

  trace.push({id:'R-007',target:'edgeRules',formula:'торец закрыт плоскостью другой детали → кромка не нужна',inputs:{E:p.edgeThickness},result:`${parts.reduce((n, x) => n + x.edge.length, 0)} сторон`,explanation:'Кромка назначается автоматически по взаимному расположению деталей в сборке: если торец полностью закрыт плоскостью другой детали, кромка не нужна; если торец открыт хотя бы частично, на него назначается кромка. Обоснование по каждой стороне сохранено в детали.'});
  const overridden = parts.flatMap(x => x.edges.filter(e => e.overridden).map(e => `${x.name}: ${e.side}`));
  trace.push({id:'R-011',target:'edgeOverrides',applied: overridden.length > 0,formula:'ручное значение поверх расчётного',inputs:{},result:overridden.length ? `${overridden.length} ${pluralRu(overridden.length, 'правка', 'правки', 'правок')}` : 'нет правок',explanation:overridden.length ? `Оператор вручную изменил кромку: ${overridden.join(', ')}. Расчётное значение по правилу R-007 сохранено и показывается как исходное.` : 'Ручных переопределений кромки нет, действуют значения правила R-007.'});
  trace.push({id:'R-010',target:'cutSize',formula:'габарит детали − E по каждому открытому торцу',inputs:{E:p.edgeThickness},result:'в раскрой',explanation:`Размер в раскрой уменьшается на толщину кромки ${p.edgeThickness} мм по каждому открытому торцу. После кромления деталь занимает ровно тот объём, который отведён ей в сборке, поэтому внешний габарит изделия сохраняется.`});

  trace.push({id:'R-009',target:'assembly',formula:'единая система координат, мм',inputs:{W:p.width,H:p.height,D:p.depth,T:p.thickness,C:p.floorGap},result:`${instances.length} экз.`,explanation:`Положение каждой детали задано в общей системе координат: X — ширина, Y — высота, Z — глубина, начало — центр основания на уровне пола. Координаты указывают центр детали. Экземпляров: ${instances.length}.`});
  // Ведомость фурнитуры: по 2 петли на каждую дверь (R-019). Сторона петель в прямоугольной
  // тумбе не задаётся — петли вешают на удобный край при сборке.
  const doorCount = Number(p.doors) || 0;
  const leaves = instances.filter(i => i.partId === 'door');
  const estimates = leaves.map(i => estimateHinges(i.size.y, i.size.x, i.size.z, Number(p.materialDensity) || 700));
  const hardware = estimates.length ? [{ id: 'hinges', name: `Петля ${doorMount === 'inset' ? 'вкладная' : 'накладная'} с демпфером`,
    quantity: estimates.reduce((sum, e) => sum + e.count, 0), estimates,
    note: `Предварительно: ${estimates.map((e,i) => `дверь ${i+1} — ${e.count} шт. (≈${e.mass} кг)`).join('; ')}. Плотность ${Number(p.materialDensity) || 700} кг/м³, без ручек. Сверить с паспортом петли.` }] : [];
  trace.push({id:'R-019',target:'hardware',applied:hardware.length>0,formula:'предварительно: max(по высоте, по массе), минимум 2',inputs:{doors:doorCount},result:hardware.length?`${hardware[0].quantity} шт`:'дверей нет',explanation:'Подбор по высоте и оценочной массе полотен. Окончательное число и модель петель проверить по каталогу производителя.'});
  return {valid:true,schemaVersion:SCHEMA_VERSION,rulesVersion:RULES_VERSION,template:template.id,templateName:template.name,bounds:{width:p.width,height:p.height,depth:p.depth},bodyHeight,parts,hardware,warnings:validation.warnings,trace,overall:{width:Math.max(...instances.map(i=>i.max.x))-Math.min(...instances.map(i=>i.min.x)),height:Math.max(...instances.map(i=>i.max.y))-Math.min(...instances.map(i=>i.min.y)),depth:Math.max(...instances.map(i=>i.max.z))-Math.min(...instances.map(i=>i.min.z))},rules:{floorGap:p.floorGap,floorGapRule:'R-001',doorGap:template.rules.doorGap,doorGapBetween:template.rules.doorGapBetween,doorStandoff:template.rules.doorStandoff,doorInsetGap:template.rules.doorInsetGap,doorMount,removableShelfGap:template.rules.removableShelfGap,edgeThickness:p.edgeThickness,shelfTopClearance:template.rules.shelfTopClearance,shelfBottomClearance:template.rules.shelfBottomClearance,shelfCount,shelfDepth,shelfOrder:shelves.order,shelfDepths:depthsByNumber.map(d => Math.round(d)),shelfDepthModes:depthsByNumber.map((_, i) => shelfDepthModeAt(p, i)),shelfDepthAvailable:Math.round(availableDepth),backPanel:back.id,backPanelMount:backMount,backPanelThickness:backThickness,backPanelBandable:back.bandable !== false,carcassDepth,depthReserved,plinthRecess,topOverhangSide:p.topOverhangSide,topOverhangFront:p.topOverhangFront,carcassTop},assembly:toAssembly(instances)};
}

export function exportCsv(result) {
  const header=['ID детали','Название','Количество','Длина, мм','Ширина, мм','Толщина, мм','Материал','Кромка','Комментарий','Статус'];
  const rows=result.parts.map(x=>[x.id,x.name,x.quantity,x.length,x.width,x.thickness,x.material,x.edgeSummary ?? x.edge.join(', '),x.note,result.valid?'OK':'ОШИБКА']);
  const lines=[header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(';'));
  // Приложение для полигональных деталей: габарит в основной таблице, контур — ниже.
  // Координаты — от левого нижнего угла заготовки; чистовой контур уже смещён на кромку.
  for (const part of result.parts.filter(x => x.cutContour)) {
    const c = part.cutContour;
    lines.push('');
    lines.push([`"${part.id} ${part.name} — заготовка ${c.blank.width} × ${c.blank.depth} мм"`,`"точек: ${c.points.length}"`,`"дуг: ${c.arcs.length}"`,`"${c.note}"`].join(';'));
    c.points.forEach((pt, i) => lines.push([part.id, `вершина ${i + 1}`, pt.x, pt.y].map(value => `"${value}"`).join(';')));
    c.arcs.forEach((a, i) => lines.push([part.id, `дуга ${i + 1} (вершина ${a.vertex + 1})`, `центр ${a.center.x}; ${a.center.y}`, `R ${a.radius}`, `${a.length} мм по дуге`].map(value => `"${value}"`).join(';')));
  }
  return lines.join('\r\n');
}
