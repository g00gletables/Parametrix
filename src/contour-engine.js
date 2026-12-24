import {edgeOverhangsOf} from './countertop-overhang.js';
import {fitDoorContacts} from './front-contact.js';
import {squareInnerCorners} from './inner-horizontal.js';
import {shelfItems} from './shelf-items.js';
import polygonBoolean from './lib/polygon-clipping.js';
import {shelfCompartments,nearestCompartment} from './shelf-compartments.js';
import {verticalFootprint,verticalEndClosed} from './edge-exposure.js';
import {resolveFronts,matchingFrontAnchor} from './front-anchors.js';
import {partitionLayout} from './partition-layout.js';
import { joinVerticalStrips, stripFootprint } from './joinery.js';
import { estimateHinges } from './hinges.js';
// Контурный расчёт: внешний полигон (вид сверху) → корпус из панелей вдоль рёбер
// с поворотами вокруг вертикальной оси, полигональные дно и столешница (со скруглениями
// и автоскосами), полки по секциям, перегородки и двери.
// Прямоугольная тумба считается старым путём calculate(); контурные проекты приходят сюда.
import {
  EPS, edgesOf, ensureCCW, signedArea, innerAngle, isConvexVertex, offsetPolygon,
  offsetPolygonPerEdge, raycastBoundary, selfIntersects, polygonBBox, chamferVertex,
  chamferVertexLegs, roundVertexGroup, applyRounding, chamferLegFor, arcLength, pairRadiusOf, sub, dot, norm, lineIntersect, clipPolygonHalfPlane
} from './contour.js';
// Варианты задней стенки и установки дверей — общие с прямоугольным расчётом.
import { BACK_PANELS, DOOR_MOUNTS, backMountFor } from './panels.js';

// Локальная система детали: x — длина вдоль ребра, y — вторая размерность,
// z — третья. Ось толщины задаётся явно (thicknessAxis), потому что у повёрнутой
// панели её нельзя угадать по совпадению размера с толщиной материала.
const AXIS_OF_SIDE = { left: 'x', right: 'x', top: 'y', bottom: 'y', front: 'z', back: 'z' };
// Торцы, по которым назначается кромка: большие грани детали в списке не участвуют.
const END_SIDES = { z: ['left', 'right', 'top', 'bottom'], y: ['left', 'right', 'front', 'back'] };
const WIDTH_AXIS_OF = { z: 'y', y: 'z', x: 'z' };

// R-007 для контурного корпуса: закрытость каждого торца известна из схемы стыковки,
// поэтому кромка назначается явно, без проекций faceCoverage (они не работают для
// повёрнутых панелей). Открытый торец кромится, закрытый — нет.
// cutAngle — угол запила торца в градусах от прямого реза: на стыке со скосом «2 по 45»
// торец смежной панели пилится под (180° − β)/2, чтобы лечь заподлицо с квадратным
// торцом диагональной панели (ТЗ 4.2). 0 — обычный прямой рез, поле не пишется.
function endRecord(side, closed, E, closedBy = [], cutAngle = 0, bandable = true) {
  const bevel = Number.isFinite(cutAngle) && cutAngle > EPS ? Math.round(cutAngle * 10) / 10 : 0;
  const open = !closed;
  return {
    side, direction: side, axis: AXIS_OF_SIDE[side], closed,
    coverage: closed ? 1 : 0, closedBy: closed ? closedBy : [],
    ...(bevel ? { cutAngle: bevel } : {}),
    reason: !bandable
      ? `Материал кромкой не закрывают: торец «${side}» ${closed ? `закрыт: ${closedBy.join(', ')}` : 'открыт'}, кромка не нужна.`
      : closed
        ? (bevel
          ? `Торец «${side}» закрыт: ${closedBy.join(', ')}. Запил торца ${bevel}° — стык со скосом «2 по 45». Кромка не нужна.`
          : `Торец «${side}» закрыт: ${closedBy.join(', ')}. Кромка не нужна.`)
        : `Торец «${side}» открыт — нужна кромка ${E} мм.`,
    calculated: open && bandable, banded: open && bandable, overridden: false
  };
}

// Радиус дуги «как один», жёстко определяемый скосом: центр на перпендикулярах к смежным
// рёбрам, восставленных в самих вершинах пары (касания строго в концах скоса).
// Для выпуклого скоса другого радиуса не существует — любой иной оставит угол под дугой.
function pinnedPairRadius(poly, first, last) {
  const n = poly.length;
  const prev = poly[(first - 1 + n) % n], A = poly[first], B = poly[last], next = poly[(last + 1) % n];
  const d1 = norm(sub(A, prev)), d2 = norm(sub(next, B));
  // Перпендикуляры внутрь полигона (лево для CCW): точка A + t·n1, B + s·n2.
  const n1 = { x: -d1.y, y: d1.x }, n2 = { x: -d2.y, y: d2.x };
  const hit = lineIntersect(A, n1, B, n2);
  if (!hit) return NaN; // смежные рёбра параллельны — закреплённого радиуса нет
  return Math.hypot(hit.point.x - A.x, hit.point.y - A.y);
}

function perimeterEdges(pl, E, arcs = [], closedIndices = new Set()) {
  const arcLen = arcs.reduce((s, a) => s + a.length, 0);
  const segments = edgesOf(pl).map((e,i) => ({ index: i, banded: !closedIndices.has(i), length: e.length }));
  const total = segments.filter(e => e.banded).reduce((s,e) => s + e.length,0);
  const straight = Math.round((total - arcLen) * 10) / 10;
  const arcNote = arcLen > 0 ? `, из них ${Math.round(arcLen * 10) / 10} мм по дуге (гнётся, «по дуге»)` : '';
  return [{
    side: 'perimeter', direction: 'perimeter', axis: 'x', closed: false, coverage: 0, closedBy: [],
    reason: `Периметр открыт по контуру — кромка ${E} мм${arcNote}. Прямые участки: ${straight} мм.`,
    calculated: segments.some(e => e.banded), banded: segments.some(e => e.banded), overridden: false, segments,
    straightLength: straight, arcLength: Math.round(arcLen * 10) / 10
  }];
}

// Локальный +x при повороте на angleY вокруг вертикали отображается в (cos φ, −sin φ)
// по осям (X, Z), поэтому φ = −atan2(dz, dx) кладёт локальный +x вдоль ребра.
function finishInstance(id, partId, name, center, localSize, angleY, extra = {}) {
  const c = Math.abs(Math.cos(angleY)), s = Math.abs(Math.sin(angleY));
  const hx = (localSize.x * c + localSize.z * s) / 2;
  const hz = (localSize.x * s + localSize.z * c) / 2;
  return {
    id, partId, name,
    position: { x: center.x, y: center.y, z: center.z },
    size: { x: localSize.x, y: localSize.y, z: localSize.z },
    rotation: { x: 0, y: angleY, z: 0 },
    thicknessAxis: extra.thicknessAxis ?? 'z',
    aabbMin: { x: center.x - hx, y: center.y - localSize.y / 2, z: center.z - hz },
    aabbMax: { x: center.x + hx, y: center.y + localSize.y / 2, z: center.z + hz },
    ...extra
  };
}

function invalid(meta, errors, warnings = []) {
  return {
    valid: false, schemaVersion: meta.SCHEMA_VERSION, rulesVersion: meta.RULES_VERSION,
    template: meta.templateId, templateName: meta.templateName,
    bounds: { width: 0, height: 0, depth: 0 }, parts: [],
    assembly: { coordinateSystem: meta.coordinateSystem, instances: [] },
    warnings: [...errors, ...warnings], trace: []
  };
}

export function calculateContour(project, template, meta) {
  const p = { ...project.parameters };
  const rules = template.rules;
  const contour = {...project.contour,doors:resolveFronts(project.contour,p.thickness)};
  const errors = [], warnings = [];
  const T = p.thickness, H = p.height, E = p.edgeThickness;

  // ── Общие параметры: высота, толщина, зазор, кромка ──────────────────────────
  for (const key of ['height', 'thickness']) {
    if (!Number.isFinite(p[key]) || p[key] <= 0) errors.push({ level: 'error', code: 'INVALID_VALUE', parameter: key, message: `${key}: значение должно быть больше нуля.` });
  }
  if (!Number.isFinite(E) || E < 2 || E > 5) errors.push({ level: 'error', code: 'INVALID_EDGE', parameter: 'edgeThickness', message: 'Толщина кромки должна быть от 2 до 5 мм.' });
  const C = template.status === 'ready' ? rules.floorGap : Number(p.floorGap ?? 0);
  if (!Number.isFinite(C) || C < 0) errors.push({ level: 'error', code: 'INVALID_GAP', parameter: 'floorGap', message: 'Зазор снизу не может быть отрицательным.' });
  if (errors.length) return invalid(meta, errors, warnings);

  // ── Валидация самого контура ─────────────────────────────────────────────────
  const rawPoints = contour.points ?? [];
  if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Контур должен состоять минимум из трёх точек.' }]);
  }
  if (rawPoints.some(pt => !Number.isFinite(pt?.x) || !Number.isFinite(pt?.y))) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Точки контура содержат нечисловые координаты.' }]);
  }
  let poly = ensureCCW(rawPoints.map(pt => ({ x: pt.x, y: pt.y })));
  if (Math.abs(signedArea(poly)) < EPS) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Контур вырожден: все точки лежат на одной линии.' }]);
  }
  if (selfIntersects(poly)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Контур самопересекается: линии внешнего контура не должны пересекаться.' }]);
  }
  // Нарисованные вершины (до автоскосов и центрирования) — для перевода продольных
  // координат дверей/перегородок из системы нарисованного ребра в каркасную.
  const drawnBase = poly.map(pt => ({ ...pt }));

  const overhang = Math.max(0, Number(contour.countertop?.overhang ?? 0));
  const edgeOverhangs=edgeOverhangsOf(contour);
  const n=poly.length;
  const drawnEdges=edgesOf(poly);
  for(let i=0;i<n;i++){
    const prev=(i-1+n)%n;
    if(dot(drawnEdges[prev].dir,drawnEdges[i].dir)>1-1e-9&&Math.abs(edgeOverhangs[prev]-edgeOverhangs[i])>EPS){
      errors.push({level:'error',code:'OVERHANG_COLLINEAR_CONFLICT',parameter:'contour.countertop.edgeOverhangs',message:`Рёбра ${prev+1} и ${i+1} лежат на одной прямой, но имеют разные свесы. Задайте одинаковый свес на обеих частях прямого ребра.`});
    }
  }
  if(errors.length)return invalid(meta,errors,warnings);
  const radiiRaw = contour.countertop?.radii ?? {};
  const radiusOf = i => {
    const r = Number(radiiRaw[i] ?? radiiRaw[String(i)] ?? 0);
    return Number.isFinite(r) && r > 0 ? r : 0;
  };

  // ── Собственные углы столешницы (ТЗ v9) ─────────────────────────────────
  // corners[i] — правка угла ТОЛЬКО у столешницы, корпус остаётся острым:
  // { type:'round', radius } — дуга; { type:'cut', legA, legB } — прямой срез 2×45
  // с независимыми катетами. Угол с правкой не скругляется радиусом корпуса и не
  // скашивается автоматически — правка забирает угол себе.
  const cornersRaw = contour.countertop?.corners ?? {};
  const cornerOf = i => {
    const raw = cornersRaw[i] ?? cornersRaw[String(i)];
    if (!raw || typeof raw !== 'object') return null;
    if (raw.type === 'round' && Number(raw.radius) > 0) return raw;
    if (raw.type === 'cut' && Number(raw.legA) > 0 && Number(raw.legB) > 0) return raw;
    return null;
  };

  // ── Пары вершин «как один» (ТЗ 4.3) ─────────────────────────────────────
  // Две соседние вершины (обычно концы пользовательского скоса через внутренний угол)
  // скругляются ОДНОЙ дугой, касательной к смежным линиям. Для вогнутого угла (галтель
  // над диагональю) радиус должен покрывать скос: R ≥ 1.707 × катета — иначе диагональ
  // вылезает из-под дуги; проверяется ниже по точкам диагонали.
  const pairsRaw = contour.countertop?.pairs ?? [];
  const pairs = [];
  const paired = new Set();
  for (const raw of Array.isArray(pairsRaw) ? pairsRaw : []) {
    const a = Number(Array.isArray(raw) ? raw[0] : raw?.a), b = Number(Array.isArray(raw) ? raw[1] : raw?.b);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || a >= n || b >= n) {
      errors.push({ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour.countertop.pairs', message: `Пара вершин «как один» задана неверными индексами (${JSON.stringify(raw)}): вершины 0…${n - 1}.` });
      continue;
    }
    if ((b - a + n) % n !== 1) {
      errors.push({ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour.countertop.pairs', message: `Пара вершин ${a + 1} и ${b + 1} не соседние: «как один» скругляются только две вершины, соединённые одним ребром.` });
      continue;
    }
    if (paired.has(a) || paired.has(b)) {
      errors.push({ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour.countertop.pairs', message: `Вершина ${paired.has(a) ? a + 1 : b + 1} входит в две пары «как один» — так нельзя.` });
      continue;
    }
    paired.add(a); paired.add(b);
    pairs.push({ a, b });
  }

  // ── Роли рёбер: боковина / фасад / зад / открытое ────────────────────────────
  // Явная роль (contour.edgeRoles) перевешивает всё. Иначе списки frontEdges/openEdges,
  // дальше — авто-классификация: если в контуре есть вогнутая вершина (Г-образная
  // угловая тумба), рёбра у вогнутого угла — фронт (двери идут по внутреннему вырезу),
  // рёбра у противолежащего прямого угла (вдоль стен) — задние, торцы «буквы Г»
  // (самые концы, узкие места) — боковины. Для простых контуров без вогнутостей —
  // как раньше: фронт — на юг чертежа, зад — на север, остальное — боковины.
  const explicitRole = j => {
    if((contour.bevelBackEdges??[]).includes(j))return 'back';
    const raw = contour.edgeRoles?.[j] ?? contour.edgeRoles?.[String(j)];
    if (raw === 'side' || raw === 'front' || raw === 'back' || raw === 'open') return raw;
    if ((contour.openEdges ?? []).map(Number).includes(j)) return 'open';
    if ((contour.frontEdges ?? []).map(Number).includes(j)) return 'front';
    if ((contour.backEdges ?? []).map(Number).includes(j)) return 'back';
    return null;
  };
  const concaveIdx = [];
  for (let i = 0; i < n; i++) if (!isConvexVertex(poly, i)) concaveIdx.push(i);
  const drawnRole = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const ex = explicitRole(i);
    if (ex) drawnRole[i] = ex;
  }
  if (concaveIdx.length) {
    // Угловая (Г-образная) тумба: комната — в сторону вогнутого угла.
    const nearConcave = new Set();
    for (const c of concaveIdx) {
      nearConcave.add(c);
      nearConcave.add((c - 1 + n) % n);
    }
    const outwardZdrawn = i => -edgesOf(poly)[i].inward.y;
    const outwardXdrawn = i => edgesOf(poly)[i].inward.x > 0 ? -1 : 1; // знак наружу по X
    for (let i = 0; i < n; i++) {
      if (drawnRole[i]) continue;
      if (nearConcave.has(i)) { drawnRole[i] = 'front'; continue; }
      // Рёбра, смотрящие от комнаты (нормаль «в юго-восток» чертежа) — торцы рук.
      const roomward = outwardZdrawn(i) + outwardXdrawn(i) > 0.2;
      drawnRole[i] = roomward ? 'side' : 'back';
    }
  } else {
    const edgesDrawn = edgesOf(poly);
    const FRONT_BACK_LIMIT = 0.5;
    for (let i = 0; i < n; i++) {
      if (drawnRole[i]) continue;
      const oz = -edgesDrawn[i].inward.y;
      if (oz > FRONT_BACK_LIMIT) drawnRole[i] = 'front';
      else if (oz < -FRONT_BACK_LIMIT) drawnRole[i] = 'back';
      else drawnRole[i] = 'side';
    }
  }

  for (const door of contour.doors ?? []) {
    const j = Number(door.edge);
    if (j >= 0 && j < n && drawnRole[j] !== 'open') drawnRole[j] = 'front';
  }

  // ── Подрезка корпуса под заднюю стенку и накладные двери (главное правило) ────
  // Общий габарит изделия и размер столешницы НЕ МЕНЯЮТСЯ. Если свес столешницы не
  // покрывает выступ накладной задней стенки / накладных дверей, стены (панели, дно)
  // подрезаются внутрь на разницу, а задняя стенка/двери заполняют освободившуюся
  // полосу вровень с нарисованным контуром — зад и перед не пустые, габарит тот же.
  const backPanelIdEarly = BACK_PANELS[p.backPanel ?? 'none'] ? (p.backPanel ?? 'none') : 'none';
  const backPanelEarly = BACK_PANELS[backPanelIdEarly];
  const backThicknessEarly = backPanelEarly.thickness === 'body' ? T : Number(backPanelEarly.thickness) || 0;
  const backMountEarly = backMountFor(backPanelEarly, p.backPanelMount);
  // Установка — у КАЖДОЙ панели своя (ТЗ v9): contour.backWallMounts[ребро] переопределяет
  // общий выбор из «Сборки». Оргалит внутрь не ставится — переопределение действует только
  // для ЛДСП (thickness 'body').
  const backWallMountOfDrawn = j => {
    const req = contour.backWallMounts?.[j] ?? contour.backWallMounts?.[String(j)];
    return (req === 'inset' || req === 'overlay') && backPanelEarly.thickness === 'body' ? req : backMountEarly;
  };
  const backOverlayDrawnEarly = j => backThicknessEarly > 0 && backWallMountOfDrawn(j) === 'overlay' && !p.backPanelDepthFlush;
  const doorMountEarly = DOOR_MOUNTS[p.doorMount ?? 'overlay'] ? (p.doorMount ?? 'overlay') : 'overlay';
  const insetDoorsEarly = doorMountEarly === 'inset';
  const backWallWanted = j => {
    const list = contour.backWallEdges;
    if (!Array.isArray(list)) return true;
    return list.map(Number).includes(j);
  };
  const doorStandoff = Math.max(0, Number(rules.doorStandoff) || 0);
  const frontTrim = j => {
    const front=(contour.doors??[]).filter(d=>Number(d.edge)===j);
    const moving=!insetDoorsEarly&&front.some(d=>d.kind!=='fixed');
    const fixedOverlay=front.some(d=>d.kind==='fixed'&&d.mount!=='inset')||(contour.frontPanels===true&&drawnRole[j]==='front');
    return moving?T+doorStandoff:fixedOverlay?T:0;
  };
  const trimInsets = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const role = drawnRole[i];
    if (role === 'back' && backOverlayDrawnEarly(i) && backWallWanted(i)) {
      trimInsets[i] = Math.max(0, backThicknessEarly - edgeOverhangs[i]);
    } else if (role === 'front' && frontTrim(i)>0) {
      trimInsets[i] = Math.max(0, frontTrim(i) - edgeOverhangs[i]);
    }
  }
  // Столешницу подрезка НЕ трогает: она остаётся в исходном габарите (главное правило).
  const polyBeforeTrim = poly.map(pt => ({ ...pt }));
  if (trimInsets.some(v => v > 0)) poly = offsetPolygonPerEdge(poly, trimInsets);

  // ── Автоскосы выпуклых вершин под скруглённые углы столешницы ────────────────
  // Вершина остаётся острой, только если свес покрывает её (ТЗ 4.2); иначе корпус
  // молча скашивается «2 по 45» — вершины отодвигаются так, что линия между ними не
  // видна из-под столешницы (скос по касательной к дуге, минимальный рез). Полки и
  // панели перестраиваются под новый контур. Вершины из пар «как один» не скашиваются:
  // их диагональ уже задана пользователем. Предупреждений тут не бывает — только
  // ошибка, если скос физически не помещается на сторонах угла.
  const chamferPlan = [];
  for (let i = 0; i < n; i++) {
    if (paired.has(i)) continue;
    // Угол отдан собственной правке столешницы: корпус под ним остаётся острым.
    if (cornerOf(i)) continue;
    const R = radiusOf(i);
    if (!R || !isConvexVertex(poly, i)) continue;
    const beta = innerAngle(poly, i);
    const adjacent=[edgeOverhangs[(i-1+n)%n],edgeOverhangs[i]];
    let leg = chamferLegFor(beta,R,Math.min(...adjacent));
    // Асимметричный свес способен закрыть угол даже при нуле на другой стороне.
    // Проверяем реальную дугу расширенной столешницы, не среднее двух свесов.
    if(leg&&Math.abs(adjacent[0]-adjacent[1])>EPS){
      const guide=offsetPolygonPerEdge(polyBeforeTrim,edgeOverhangs.map(v=>-v));
      const arc=roundVertexGroup(guide,i,i,R),es=edgesOf(guide);
      if(arc){
        const p=poly[i],near=dot(sub(p,arc.start),es[(i-1+n)%n].dir)>EPS&&dot(sub(p,arc.end),es[i].dir)<-EPS;
        if(!near||Math.hypot(p.x-arc.center.x,p.y-arc.center.y)<=R+EPS)leg=null;
      }
    }
    if(leg&&(contour.backWallChamfers??[]).includes(i)&&backOverlayDrawnEarly(i)&&backWallWanted(i))leg+=backThicknessEarly/Math.sin(beta/2);
    if (!leg) continue;
    const prevPt = poly[(i - 1 + n) % n];
    const room = Math.min(Math.hypot(poly[i].x - prevPt.x, poly[i].y - prevPt.y), Math.hypot(poly[i].x - poly[(i + 1) % n].x, poly[i].y - poly[(i + 1) % n].y));
    if (leg > room + EPS) {
      errors.push({ level: 'error', code: 'CHAMFER_DOES_NOT_FIT', parameter: 'contour', message: `Скос под скругление R${Math.round(R)} у вершины ${i + 1} не помещается: нужно ${Math.round(leg)} мм на смежных сторонах по ${Math.round(room)} мм. Увеличьте стороны угла или задайте свес столешницы ≥ ${Math.round(R * (1 - Math.sin(beta / 2)))} мм.` });
      continue;
    }
    chamferPlan.push({ index: i, leg });
  }
  // Исходные углы вершин (до скосов) — из них считается угол запила торцов на стыках.
  const origAngleDeg = new Map(poly.map((_, i) => [i, innerAngle(poly, i) * 180 / Math.PI]));
  // Скосы применяем с конца массива, чтобы индексы предыдущих вершин не сдвигались.
  // Контур столешницы (до подрезки стен) скашивается теми же скосами: дуга «как один»
  // накрывает их сверху, а сама столешница держит исходный габарит.
  let polyTopBase = polyBeforeTrim;
  const topOverhangs=[...edgeOverhangs];
  for (const ch of [...chamferPlan].sort((a, b) => b.index - a.index)) {
    topOverhangs.splice(ch.index,0,(edgeOverhangs[(ch.index-1+n)%n]+edgeOverhangs[ch.index])/2);
    poly = chamferVertex(poly, ch.index, ch.leg);
    polyTopBase = chamferVertex(polyTopBase, ch.index, ch.leg);
  }
  // Контур после скосов обязан остаться корректным: два скоса на соседних вершинах могут
  // съесть общее ребро (каждому хватает места по отдельности, а вместе — нет).
  if (selfIntersects(poly)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Автоскосы соседних вершин съедают общее ребро: контур после скосов самопересекается. Уменьшите радиусы скруглений или добавьте свес столешницы.' }], warnings);
  }
  if (edgesOf(poly).some(e => e.length <= EPS)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_INVALID', parameter: 'contour', message: 'Автоскосы съедают ребро контура целиком. Уменьшите радиусы скруглений или увеличьте стороны угла.' }], warnings);
  }
  // Маппинг исходной вершины → вершины каркасного контура: скос даёт пару вершин.
  const vertexMap = new Map();
  for (let i = 0; i < n; i++) {
    const shift = chamferPlan.filter(x => x.index < i).length;
    const ch = chamferPlan.find(x => x.index === i);
    vertexMap.set(i, ch ? [i + shift, i + shift + 1] : [i + shift]);
  }
  // Стыки панелей на скосах (ТЗ 4.2, RC-006). Диагональная панель стоит между смежными
  // с квадратными торцами; торцы СМЕЖНЫХ панелей пилятся под (180° − β)/2 (45° для прямого
  // угла), чтобы лечь заподлицо с торцами диагонали. Ключ — «сторона торца + номер ребра»:
  // у диагонали оба торца квадратные, запил достаётся панелям на рёбрах m0−1 (правый торец)
  // и m1 (левый торец; ребро m1 начинается в вершине m1).
  const chamferJoint = new Map();
  for (const ch of chamferPlan) {
    const bevel = (180 - origAngleDeg.get(ch.index)) / 2;
    const [m0, m1] = vertexMap.get(ch.index);
    chamferJoint.set(`r${(m0 - 1 + poly.length) % poly.length}`, bevel); // правый торец ребра перед диагональю
    chamferJoint.set(`l${m1 % poly.length}`, bevel);                     // левый торец ребра после диагонали
  }

  // Новое сопряжение: дуга строго между точками пары, в том числе у внутреннего
  // угла Г. Если диагональ корпуса торчит в вырез, автоматически подвигаем концы
  // диагонали к исходному углу до касания дуги. Столешница остаётся неизменной.
  if (contour.countertop?.roundingMode === 'tangent') {
    const topGuide = topOverhangs.some(v=>v>0) ? offsetPolygonPerEdge(polyTopBase,topOverhangs.map(v=>-v)) : polyTopBase;
    for (const { a, b } of pairs) {
      if (cornerOf(a) || cornerOf(b)) continue; // угол отдан правке столешницы
      if (isConvexVertex(polyTopBase, vertexMap.get(a)[0])) continue;
      const first = vertexMap.get(a).at(-1), last = vertexMap.get(b)[0];
      const R = pairRadiusOf(topGuide, first);
      const arc = roundVertexGroup(topGuide, first, last, R);
      if (!arc) continue;
      const A = poly[first], B = poly[last];
      const P = poly[(first - 1 + poly.length) % poly.length], Q = poly[(last + 1) % poly.length];
      const hit = lineIntersect(P, sub(A, P), B, sub(Q, B));
      if (!hit) continue;
      const corner = hit.point;
      const scaled = (pt, f) => ({ x: corner.x + (pt.x - corner.x) * f, y: corner.y + (pt.y - corner.y) * f });
      const covered = f => {
        const x = scaled(A, f), y = scaled(B, f), d = sub(y, x);
        const dd = dot(d,d);
        const u = dd > EPS ? Math.max(0, Math.min(1, dot(sub(arc.center,x),d)/dd)) : 0;
        return Math.hypot(x.x + d.x*u - arc.center.x, x.y + d.y*u - arc.center.y) >= R - 0.001;
      };
      if (covered(1)) continue;
      if (!covered(0)) continue;
      let lo = 0, hi = 1;
      for (let k = 0; k < 45; k++) { const mid = (lo+hi)/2; if (covered(mid)) lo = mid; else hi = mid; }
      poly[first] = scaled(A, lo); poly[last] = scaled(B, lo);
    }
  }

  // ── Центрирование: начало координат — центр исходного основания изделия ──────
  // Габарит считается по НАРИСОВАННОМУ контуру (до подрезки стен): подрезка под заднюю
  // стенку/накладные двери не меняет общий размер тумбы.
  const bbox = polygonBBox(polyTopBase);
  const shift = { x: -(bbox.minX + bbox.maxX) / 2, y: -(bbox.minY + bbox.maxY) / 2 };
  poly = poly.map(pt => ({ x: pt.x + shift.x, y: pt.y + shift.y }));
  polyTopBase = polyTopBase.map(pt => ({ x: pt.x + shift.x, y: pt.y + shift.y }));
  const drawn = drawnBase.map(pt => ({ x: pt.x + shift.x, y: pt.y + shift.y }));
  const boundsWidth = bbox.maxX - bbox.minX;
  const boundsDepth = bbox.maxY - bbox.minY;

  // ── Вертикальный разрез ──────────────────────────────────────────────────────
  const carcassTop = H - T;               // столешница лежит сверху
  const bodyTop = C + T;                  // верх дна = низ панелей
  const panelHeight = carcassTop - bodyTop;
  if (!(panelHeight > 0)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_HEIGHT_TOO_SMALL', parameter: 'height', message: `Высоты ${H} мм не хватает: зазор снизу ${C} мм, дно ${T} мм и столешница ${T} мм оставляют ${panelHeight} мм на панели корпуса.` }]);
  }
  const edges = edgesOf(poly);

  // ── Столешница: свес + скругления вершин («как один» для скошенных пар) ──────
  // Свес отодвигает контур столешницы НАРУЖУ от корпуса, поэтому смещение отрицательное
  // (offsetPolygon с d>0 уводит внутрь полигона).
  const baseTop = topOverhangs.some(v=>v>0) ? offsetPolygonPerEdge(polyTopBase,topOverhangs.map(v=>-v)) : polyTopBase;
  if (!(Math.abs(signedArea(baseTop)) > EPS)||selfIntersects(baseTop)||edgesOf(baseTop).some((e,i)=>e.length<=EPS||dot(e.dir,edgesOf(polyTopBase)[i].dir)<1-1e-6)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_TOO_THIN', parameter: 'contour.countertop.overhang', message: `Заданные свесы столешницы не помещаются: смещённые рёбра пересекаются или секции контура слишком узкие. Уменьшите общий или индивидуальные свесы.` }]);
  }
  // baseTop построен уже по центрированному полигону — второй сдвиг не нужен.
  let topPoly = baseTop;

  // ── Срезы углов столешницы (corners type:'cut') ─────────────────────────────
  // Прямой срез с независимыми катетами — ТОЛЬКО у столешницы: корпус остаётся острым.
  // Срезы применяются в порядке убывания индексов, затем все дуги считаются по новому
  // полигону; индексы вершин после срезов сдвигаются (topIndexShift).
  const cutPlan = [];
  for (let i = 0; i < n; i++) {
    const edit = cornerOf(i);
    if (!edit || edit.type !== 'cut') continue;
    const mapped = vertexMap.get(i);
    cutPlan.push({ index: mapped[0], source: i, legA: Math.max(1, Number(edit.legA) || 0), legB: Math.max(1, Number(edit.legB) || 0) });
  }
  cutPlan.sort((a, b) => b.index - a.index);
  const baseTopEdges = edgesOf(baseTop);
  for (const cut of cutPlan) {
    const ePrev = baseTopEdges[(cut.index - 1 + baseTopEdges.length) % baseTopEdges.length];
    const eNext = baseTopEdges[cut.index % baseTopEdges.length];
    if (cut.legA >= ePrev.length - 0.5 || cut.legB >= eNext.length - 0.5) {
      errors.push({ level: 'error', code: 'CUT_DOES_NOT_FIT', parameter: 'contour.countertop.corners', message: `Срез угла у вершины ${cut.source + 1} не помещается на столешнице: катеты ${Math.round(cut.legA)} и ${Math.round(cut.legB)} мм против сторон ${Math.round(ePrev.length)} и ${Math.round(eNext.length)} мм. Уменьшите катеты среза.` });
    }
  }
  if (errors.length) return invalid(meta, errors, warnings);
  for (const cut of cutPlan) topPoly = chamferVertexLegs(topPoly, cut.index, cut.legA, cut.legB);
  const topIndexShift = c => c + cutPlan.filter(cut => cut.index < c).length;

  const groups = [];
  // Сначала пары «как один»: группа из двух сопоставленных вершин, радиус — общий.
  for (const { a, b } of pairs) {
    const R = radiusOf(a) || radiusOf(b);
    if (!R) continue; // пара без радиуса — просто данные, дуги нет
    if (cornerOf(a) || cornerOf(b)) continue; // угол отдан собственной правке столешницы
    const ma = vertexMap.get(a), mb = vertexMap.get(b);
    groups.push({ first: topIndexShift(ma[0]), last: topIndexShift(mb[mb.length - 1]), R, source: a, pair: [a, b] });
  }
  for (let i = 0; i < n; i++) {
    if (paired.has(i)) continue;
    const mapped = vertexMap.get(i);
    const edit = cornerOf(i);
    if (edit?.type === 'round') {
      // Собственное скругление столешницы: дуга только у крышки, корпус остаётся острым.
      groups.push({ first: topIndexShift(mapped[0]), last: topIndexShift(mapped[mapped.length - 1]), R: Math.max(1, Number(edit.radius)), source: i, topCorner: true });
      continue;
    }
    if (edit) continue; // срез — прямая кромка, дуги нет
    const R = radiusOf(i);
    if (!R) continue;
    groups.push({ first: topIndexShift(mapped[0]), last: topIndexShift(mapped[mapped.length - 1]), R, source: i });
  }
  const topArcs = [];
  for (const g of groups) {
    // Пара «как один»: закругление считается ТОЛЬКО между вершинами пары — дуга
    // сопряжения касается смежных рёбер строго в вершинах пары и соседние углы не трогает.
    // Радиус выпуклой пары полностью определяется расстоянием между вершинами (сопряжение),
    // хранимое значение лишь подгоняется под геометрию — ошибок тут не бывает.
    if (g.pair && (isConvexVertex(topPoly, g.first) || contour.countertop?.roundingMode === 'tangent')) {
      const pinned = pairRadiusOf(topPoly, g.first);
      if (Number.isFinite(pinned) && pinned > EPS) g.R = pinned;
    }
    const arc = roundVertexGroup(topPoly, g.first, g.last, g.R);
  // Сообщение об ошибке для собственных углов столешницы не должно ссылаться на пару.
    if (!arc) {
      errors.push({ level: 'error', code: 'ROUNDING_DOES_NOT_FIT', parameter: 'contour.countertop.radii', message: g.pair
        ? `Дуга «как один» R${Math.round(g.R)} для пары вершин ${g.pair[0] + 1}–${g.pair[1] + 1} не помещается: касания выходят за смежные стороны. Уменьшите радиус или укоротите скос.`
        : `Скругление R${Math.round(g.R)} у вершины ${g.source + 1} не помещается: дуга шире смежных сторон столешницы. Уменьшите радиус или увеличьте стороны.` });
      continue;
    }
    if (g.pair && !isConvexVertex(topPoly, g.first) && contour.countertop?.roundingMode !== 'tangent') {
      // Вогнутая пара (галтель над диагональю): дуга обязана покрывать диагональ,
      // иначе линия между вершинами будет видна из-под столешницы.
      const A = topPoly[g.first], B = topPoly[g.last];
      const covered = R => {
        const probe = roundVertexGroup(topPoly, g.first, g.last, R);
        if (!probe) return false;
        const tol = 0.05; // мм: незаметная глазу точность стыка дуги и скоса
        const dist = pt => Math.hypot(pt.x - probe.center.x, pt.y - probe.center.y);
        const pts = [A, B, { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }];
        return pts.every(pt => dist(pt) >= probe.radius - tol);
      };
      if (!covered(g.R)) {
        let lo = g.R, hi = g.R, fit = null;
        for (let k = 0; k < 80 && !fit; k++) {
          hi *= 1.5;
          if (covered(hi)) fit = hi;
        }
        if (fit) {
          for (let k = 0; k < 40; k++) {
            const mid = (lo + hi) / 2;
            if (covered(mid)) { hi = mid; fit = mid; } else lo = mid;
          }
        }
        errors.push({ level: 'error', code: 'ROUNDING_DOES_NOT_FIT', parameter: 'contour.countertop.pairs', message: `Дуга «как один» R${Math.round(g.R)} для пары вершин ${g.pair[0] + 1}–${g.pair[1] + 1} не покрывает скос: диагональ будет видна из-под столешницы. Увеличьте радиус (минимум ≈ ${fit ? Math.round(fit) : '?'} мм) или уменьшите скос.` });
        continue;
      }
    }
    topArcs.push({ ...arc, vertex: g.source, length: Math.round(arcLength(arc) * 10) / 10 });
  }
  if (errors.length) return invalid(meta, errors, warnings);
  const rounded = applyRounding(topPoly, groups.map(g => ({ first: g.first, last: g.last, R: g.R })));
  if (!rounded) {
    return invalid(meta, [{ level: 'error', code: 'ROUNDING_DOES_NOT_FIT', parameter: 'contour.countertop.radii', message: 'Скругления столешницы не помещаются на смежных сторонах.' }]);
  }
  topPoly = rounded.poly;

  // ── Данные о дверях, открытых и фронтальных рёбрах ───────────────────────────
  // Индексы рёбер в данных (двери, перегородки, полки, фронты/открытые) отсчитываются
  // по НАРИСОВАННОМУ контуру. Автоскосы добавляют рёбра в каркасе, поэтому приводим
  // индексы к каркасным через vertexMap: нарисованное ребро j начинается в каркасной
  // вершине vertexMap.get(j).at(-1).
  const drawnToCarcass = j => {
    const raw = Math.round(Number(j));
    const i = ((raw % n) + n) % n;
    const m = Number.isFinite(raw) ? vertexMap.get(i) : null;
    return m ? m[m.length - 1] : raw;
  };
  // Сколько каркасного ребра «не хватает» до начала нарисованного: у ребра, чья
  // начальная вершина срезана автоскосом, каркасное начало уехало вперёд на катет скоса.
  const drawnEdgeShift = j => {
    const ce = edges[drawnToCarcass(j)];
    if (!ce || !drawn[j]) return 0;
    return dot(sub(ce.a, drawn[j]), ce.dir);
  };
  const mapEdgeList = list => [...new Set((list ?? []).map(Number).filter(j => Number.isFinite(j) && j >= 0 && j < n).map(drawnToCarcass))].sort((a, b) => a - b);
  const frontEdges = new Set(mapEdgeList(contour.frontEdges));
  const openEdges = new Set(mapEdgeList(contour.openEdges));
  // Рёбра с дверями — всегда фасадная зона, даже если ребро смотрит назад: двери
  // стоят там всегда. Считается до зон, чтобы дверь на «заднем» ребре не выпала из сборки.
  const doorEdgeSet = new Set((contour.doors ?? [])
    .map(d => Number(d.edge))
    .filter(j => Number.isFinite(j) && j >= 0 && j < n)
    .map(drawnToCarcass));
  for (const e of openEdges) if (frontEdges.has(e)) {
    return invalid(meta, [{ level: 'error', code: 'CONTOUR_EDGE_CONFLICT', parameter: 'contour', message: `Ребро ${e + 1} не может быть одновременно фронтальным и открытым.` }]);
  }
  // ── Зоны рёбер: фасад / зад / боковины ────────────────────────────────────────
  // Корпус всегда собирают дно, столешница и боковины. Роли посчитаны на нарисованном
  // контуре (см. выше) и переводятся в каркасные индексы; явные роли/списки перевешивают
  // авто-классификацию. Диагонали автоскосов — каркасные рёбра-исключения.
  const frontPanelsOn = contour.frontPanels === true;
  const facadeSet = new Set([...frontEdges, ...doorEdgeSet]);
  const backSet = new Set();
  const sideSet = new Set();
  for (let i = 0; i < edges.length; i++) {
    const drawnIdx = Array.from({ length: n }, (_, j) => j).find(j => drawnToCarcass(j) === i);
    const role = drawnIdx !== undefined ? drawnRole[drawnIdx] : null;
    if (facadeSet.has(i) && role !== 'open') continue; // двери/явный фасад уже заняли ребро
    if (role === 'front') facadeSet.add(i);
    else if (role === 'back') backSet.add(i);
    else if (role === 'open') openEdges.add(i);
    else if (role === 'side') sideSet.add(i);
  }
  // Диагонали автоскосов — каркасные рёбра: под дугой столешницы обязана стоять панель,
  // поэтому они всегда «боковые» и в фасадную/заднюю зоны не попадают.
  const chamferDiagonals = new Set(chamferPlan.map(ch => vertexMap.get(ch.index)[0]));
  const rearChamferEdges=new Map(chamferPlan.filter(ch=>(contour.backWallChamfers??[]).includes(ch.index)).map(ch=>[vertexMap.get(ch.index)[0],ch.index]));
  for (const dEdge of chamferDiagonals) { facadeSet.delete(dEdge); openEdges.delete(dEdge);
    if(rearChamferEdges.has(dEdge)){backSet.add(dEdge);sideSet.delete(dEdge);}else{backSet.delete(dEdge);sideSet.add(dEdge);}
  }
  // Задняя стенка: материал и способ установки из общих вариантов проекта; по рёбрам —
  // у Г-образной тумбы стены ставят по одному ребру за раз (contour.backWallEdges),
  // установка (нахлёст/внутрь) — у каждой панели своя (contour.backWallMounts).
  const backPanelId = BACK_PANELS[p.backPanel ?? 'none'] ? (p.backPanel ?? 'none') : 'none';
  const backPanel = BACK_PANELS[backPanelId];
  const backThickness = backPanel.thickness === 'body' ? T : Number(backPanel.thickness) || 0;
  const backMount = backMountFor(backPanel, p.backPanelMount);
  const backEnabled = backThickness > 0;
  // Нарисованный индекс ребра для каркасного (обратная карта vertexMap).
  const carcassToDrawn = new Map();
  for (let j = 0; j < n; j++) { const c = drawnToCarcass(j); if (!carcassToDrawn.has(c)) carcassToDrawn.set(c, j); }
  const backMountOfCarcass = i => {
    const j = carcassToDrawn.get(i);
    return j === undefined ? backMount : backWallMountOfDrawn(j);
  };
  // Какие задние рёбра реально закрыты стенкой.
  const backWallOn = new Set();
  if (backEnabled) {
    const wallList = Array.isArray(contour.backWallEdges) ? contour.backWallEdges.map(Number) : null;
    for (const i of backSet) {
      const drawnIdx = Array.from({ length: n }, (_, j) => j).find(j => drawnToCarcass(j) === i);
      if (rearChamferEdges.has(i) || wallList === null || (drawnIdx !== undefined && wallList.includes(drawnIdx))) backWallOn.add(i);
    }
  }
  // Граница секции у ребра: насколько внутренняя грань углублена (inset) и закрыта ли она
  // вообще (closed — торец полки/перегородки к ней прижат и не кромится). Нахлёстная стенка
  // стоит снаружи: врезка нулевая, но торец закрыт её внутренней гранью. Врезка зависит
  // от установки КОНКРЕТНОЙ панели ребра, а не от общего выбора.
  const faceInfoOf = i => {
    if (openEdges.has(i)) return { inset: 0, closed: false };
    if (backSet.has(i)) {
      if (!backWallOn.has(i)) return { inset: 0, closed: false };
      return backMountOfCarcass(i) === 'inset' ? { inset: backThickness, closed: true } : { inset: 0, closed: true };
    }
    if (facadeSet.has(i)) return { inset: 0, closed: false }; // Фиксированный фасад ВСЕГДА снаружи; закрытость уточняется по реальным деталям.
    return { inset: T, closed: true };
  };
  // Ребро, в которое упирается луч из секции (для открытых торцов полок и перегородок).
  const raycastEdge = (origin, dir) => {
    let best = Infinity, bestEdge = -1;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ex = b.x - a.x, ey = b.y - a.y;
      const denom = dir.x * ey - dir.y * ex;
      if (Math.abs(denom) < 1e-9) continue;
      const wx = a.x - origin.x, wy = a.y - origin.y;
      const t = (wx * ey - ex * wy) / denom;
      const u = (dir.y * wx - dir.x * wy) / denom;
      if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) { best = t; bestEdge = i; }
    }
    return { dist: Number.isFinite(best) ? best : 0, edge: bestEdge };
  };
  // Параметр t ∈ [0,1] пересечения отрезков r0r1 и q0q1 (или null).
  const crossSegT = (r0, r1, q0, q1) => {
    const rx = r1.x - r0.x, ry = r1.y - r0.y;
    const qx = q1.x - q0.x, qy = q1.y - q0.y;
    const denom = rx * qy - ry * qx;
    if (Math.abs(denom) < 1e-9) return null;
    const wx = q0.x - r0.x, wy = q0.y - r0.y;
    const t = (wx * qy - qx * wy) / denom;
    const u = (wx * ry - rx * wy) / denom;
    return (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ? t : null;
  };
  // Подпись ребра в сообщениях — по нарисованному контуру (до автоскосов).
  const edgeLabelOf = i => {
    const found = Array.from({ length: n }, (_, j) => j).find(j => drawnToCarcass(j) === i);
    return (found ?? i) + 1;
  };

  // Способ установки дверей: «накладные» лежат на передней плоскости корпуса (выступая
  // перед контуром), «вкладные» утоплены в проём. Зазор полотна — свой для каждого способа.
  const doorMount = DOOR_MOUNTS[p.doorMount ?? 'overlay'] ? (p.doorMount ?? 'overlay') : 'overlay';
  const insetDoors = doorMount === 'inset';
  const doorGap = insetDoors ? rules.doorInsetGap : rules.doorGap;
  // Минимальная ширина ПОЛОТНА двери (диапазон разметки минус зазоры с двух сторон).
  const minDoor = Math.max(0, Number(rules.minDoorWidth ?? 0));
  const doorsIn = (contour.doors ?? []).map((d, j) => {
    const sh = drawnEdgeShift(d.edge);
    const edge = edges[drawnToCarcass(d.edge)];
    return { ...d, j, drawnEdge: d.edge, edge: drawnToCarcass(d.edge), drawnStart: d.start, drawnEnd: d.end, start: Math.abs(d.start) <= EPS ? 0 : d.start - sh, end: Math.abs(d.end - (edgesOf(drawn)[d.edge]?.length ?? Infinity)) <= EPS ? edge?.length : d.end - sh };
  });
  for (const d of doorsIn) {
    const edge = edges[d.edge];
    if (!edge) { errors.push({ level: 'error', code: 'DOOR_OUT_OF_EDGE', parameter: 'contour.doors', message: `Дверь ${d.j + 1} привязана к несуществующему ребру ${d.drawnEdge + 1}.` }); continue; }
    if (openEdges.has(d.edge)) { errors.push({ level: 'error', code: 'DOOR_ON_OPEN_EDGE', parameter: 'contour.doors', message: `Дверь ${d.j + 1}: ребро ${d.drawnEdge + 1} помечено открытым — панелей и дверей там нет.` }); continue; }
    if (!(d.end > d.start)) { errors.push({ level: 'error', code: 'DOOR_OUT_OF_EDGE', parameter: 'contour.doors', message: `Дверь ${d.j + 1}: конец диапазона должен быть больше начала.` }); continue; }
    if (d.start < -EPS) { errors.push({ level: 'error', code: 'DOOR_OUT_OF_EDGE', parameter: 'contour.doors', message: `Дверь ${d.j + 1}: начало попадает в зону автоскоса ребра ${d.drawnEdge + 1} (первые ${Math.round(-d.start)} мм срезаны скосом). Сдвиньте дверь вдоль ребра.` }); continue; }
    if (d.end > edge.length + EPS) { errors.push({ level: 'error', code: 'DOOR_OUT_OF_EDGE', parameter: 'contour.doors', message: `Дверь ${d.j + 1} выходит за ребро ${d.drawnEdge + 1} длиной ${Math.round(edge.length + drawnEdgeShift(d.drawnEdge))} мм.` }); continue; }
    // Зазоры полотна у границ диапазона: у стенок/граней перегородок — reveal doorGap,
    // на границе с соседней дверью (диапазоны встык) — суммарно doorGapBetween.
    d.gapL = d.kind==='fixed'?0:doorGap; d.gapR = d.kind==='fixed'?0:doorGap;
    // Вкладная дверь у края ребра упирается торцами в панели смежных рёбер: их толщина
    // входит в размер полотна (полотно считается «между двух стенок», зазор 2 мм к каждой).
    d.insetL = d.kind!=='fixed' && d.start <= EPS && insetDoors && faceInfoOf((d.edge - 1 + edges.length) % edges.length).closed ? T : 0;
    d.insetR = d.kind!=='fixed' && d.end >= edge.length - EPS && insetDoors && faceInfoOf((d.edge + 1) % edges.length).closed ? T : 0;
    const leaf = d.end - d.start - d.gapL - d.gapR - (d.insetL ?? 0) - (d.insetR ?? 0);
    if (leaf <= 0) { errors.push({ level: 'error', code: 'DOOR_TOO_NARROW', parameter: 'contour.doors', message: `Дверь ${d.j + 1} уже ${Math.round(d.gapL + d.gapR + (d.insetL ?? 0) + (d.insetR ?? 0))} мм зазоров и стенок — полотно не помещается.` }); continue; }
    if (d.kind!=='fixed' && leaf < minDoor - EPS) { errors.push({ level: 'error', code: 'DOOR_TOO_NARROW', parameter: 'contour.doors', message: `Дверь ${d.j + 1}: полотно ${Math.round(leaf)} мм меньше минимального ${minDoor} мм (правило minDoorWidth).` }); continue; }
  }
  // Дверь не пересекает перегородку: перегородка делит ребро на самостоятельные
  // промежутки, полотно живёт в одном из них и не заходит за её грань.
  const partitionsPre = (contour.partitions ?? []).map((q, j) => ({ ...q, j, edge: drawnToCarcass(q.edge), offset: q.offset - drawnEdgeShift(q.edge) }));
  // Правило зазоров (пресет «2 двери» и разметка встык): между соседними полотнами
  // суммарно doorGapBetween, у стенок и граней перегородок — reveal doorGap с каждой
  // стороны. Нахлёстов на перегородку нет: накладная дверь ложится на переднюю плоскость
  // корпуса, но грань перегородки оставляет себе зазор, как и боковина.
  const doorGapBetween = Number(rules.doorGapBetween) > 0 ? Number(rules.doorGapBetween) : doorGap;
  for (const d of doorsIn) {
    if(d.kind==='fixed')continue;
    const left=doorsIn.find(o=>o!==d&&o.edge===d.edge&&Math.abs(o.end-d.start)<=EPS);
    const right=doorsIn.find(o=>o!==d&&o.edge===d.edge&&Math.abs(o.start-d.end)<=EPS);
    if(left)d.gapL=left.kind==='fixed'?doorGapBetween:doorGapBetween/2;
    if(right)d.gapR=right.kind==='fixed'?doorGapBetween:doorGapBetween/2;
  }
  for(const d of doorsIn) {
    if(insetDoors&&d.kind!=='fixed')continue;
    const applyAnchor=(side)=>{
      const raw=side==='start'?d.drawnStart:d.drawnEnd;
      const anchor=matchingFrontAnchor(contour,d.drawnEdge,raw,T);
      if(!anchor)return;
      const key=side==='start'?'gapL':'gapR';
      if(anchor.type==='wall'){d[key]=0;return;}
      if(anchor.type==='facade'){
        // Дверь примагнитилась к торцу неподвижной панели у общего угла: полотно
        // останавливается перед ПЛОСКОСТЬЮ панели — её выступ T (нахлёст) плюс
        // технологический зазор doorGap. Вкладная панель не выступает — только зазор.
        if(d.kind==='fixed'){d[key]=0;return;}
        const other=contour.doors?.[anchor.facade];
        d[key]=other?.mount==='inset'?doorGap:T+doorGap;
        return;
      }
      const other=doorsIn.find(o=>o!==d && o.drawnEdge===d.drawnEdge && (side==='end'
        ?Math.abs(o.drawnStart-(anchor.center+anchor.half))<0.2
        :Math.abs(o.drawnEnd-(anchor.center-anchor.half))<0.2));
      d[key]=other ? -anchor.half+(d.kind==='fixed'?0:other.kind==='fixed'?doorGapBetween:doorGapBetween/2) : -2*anchor.half;
    };
    applyAnchor('start');applyAnchor('end');
  }
  for (const q of partitionsPre) {
    for (const d of doorsIn) {
      if (d.kind!=='fixed' && d.edge === q.edge && d.end > q.offset + EPS && d.start < q.offset - EPS) {
        errors.push({ level: 'error', code: 'DOOR_CROSSES_PARTITION', parameter: 'contour.doors', message: `Дверь ${d.j + 1} пересекает перегородку ${q.j + 1} на ребре ${q.edge + 1}. Перегородка делит секцию: двери размечаются по своим промежуткам и не выходят за её грани.` });
      }
    }
  }
  for (let i = 0; i < edges.length; i++) {
    const ranges = doorsIn.filter(d => d.edge === i).sort((a, b) => a.start - b.start);
    for (let k = 1; k < ranges.length; k++) {
      if (ranges[k].start < ranges[k - 1].end - EPS) {
        errors.push({ level: 'error', code: 'DOORS_OVERLAP', parameter: 'contour.doors', message: `Двери ${ranges[k - 1].j + 1} и ${ranges[k].j + 1} пересекаются на ребре ${i + 1}.` });
      }
    }
    if (ranges.length) frontEdges.add(i);
  }
  if (errors.length) return invalid(meta, errors, warnings);

  // ── Перегородки: {edge, offset} — расстояние от начала ребра ─────────────────
  const partitionsIn = (contour.partitions ?? []).map((q, j) => {
    const sh = drawnEdgeShift(q.edge);
    return { ...q, j, drawnEdge: q.edge, drawnOffset: q.offset, edge: drawnToCarcass(q.edge), offset: q.offset - sh };
  });
  const drawnEdgeLabel = item => (item.drawnEdge ?? item.edge) + 1;
  for (const q of partitionsIn) {
    const edge = edges[q.edge];
    if (!edge) { errors.push({ level: 'error', code: 'PARTITION_OUT_OF_EDGE', parameter: 'contour.partitions', message: `Перегородка ${q.j + 1} привязана к несуществующему ребру ${drawnEdgeLabel(q)}.` }); continue; }
    if (q.offset < EPS) { errors.push({ level: 'error', code: 'PARTITION_OUT_OF_EDGE', parameter: 'contour.partitions', message: `Перегородка ${q.j + 1}: позиция ${Math.round(q.drawnOffset)} мм попадает в зону автоскоса ребра ${drawnEdgeLabel(q)} (первые ${Math.round(-q.offset)} мм срезаны). Сдвиньте перегородку вдоль ребра.` }); continue; }
    if (!(q.offset > 0 && q.offset < edge.length - EPS)) {
      errors.push({ level: 'error', code: 'PARTITION_OUT_OF_EDGE', parameter: 'contour.partitions', message: `Перегородка ${q.j + 1}: позиция ${Math.round(q.drawnOffset)} мм вне ребра ${drawnEdgeLabel(q)} (0…${Math.round(edge.length + (q.drawnOffset - q.offset))} мм).` });
    }
  }
  if (errors.length) return invalid(meta, errors, warnings);

  // ── Сборка экземпляров ───────────────────────────────────────────────────────
  const instances = [];
  const mapToAssembly = pt => ({ x: pt.x, z: pt.y }); // контур (x, y) → сборка (X, Z)

  // Одинаковые по размеру И кромке детали группируются в одну позицию спецификации.
  const groupIds = new Map();
  let groupSeq = 0;
  const groupId = (prefix, name, len, second, bandKey = '') => {
    const key = `${name}|${Math.round(len * 10)}|${Math.round(second * 10)}|${bandKey}`;
    if (!groupIds.has(key)) { groupSeq += 1; groupIds.set(key, `${prefix}-g${groupSeq}`); }
    return groupIds.get(key);
  };
  const bandKeyOf = edges => edges.filter(r => r.banded).map(r => r.side).sort().join('+');

  const pointAt = (edge, s) => ({ x: edge.a.x + edge.dir.x * s, y: edge.a.y + edge.dir.y * s });
  const angleOfEdge = edge => -Math.atan2(edge.dir.y, edge.dir.x);
  const centerOnEdge = (edge, s0, s1, inset, y) => {
    const mid = pointAt(edge, (s0 + s1) / 2);
    return { x: mid.x + edge.inward.x * inset, z: mid.y + edge.inward.y * inset, y };
  };
  const hasDoorOn = (edgeIndex, s0, s1) => doorsIn.some(d => d.edge === edgeIndex && d.end > s0 + EPS && d.start < s1 - EPS);

  // Дно опирает панели корпуса; его торцы не утапливаем независимо от стен.
  const concavePairs=pairs
    .filter(({a})=>!isConvexVertex(polyTopBase,vertexMap.get(a)[0]))
    .map(({a,b})=>({first:vertexMap.get(a).at(-1),last:vertexMap.get(b)[0]}));
  const innerHorizontalPairs=contour.countertop?.innerHorizontal==='bevel'?[]:concavePairs;
  const bottomShape=squareInnerCorners(poly,innerHorizontalPairs);
  const bottomPoly = bottomShape.poly;
  const bb0 = polygonBBox(bottomPoly);
  instances.push(finishInstance('bottom-1', 'bottom', 'Дно',
    { x: (bb0.minX + bb0.maxX) / 2, y: C + T / 2, z: (bb0.minY + bb0.maxY) / 2 },
    { x: bb0.maxX - bb0.minX, y: T, z: bb0.maxY - bb0.minY },
    0, {
      thicknessAxis: 'y',
      polygon: bottomPoly.map(pt => mapToAssembly(pt)),
      edges: perimeterEdges(bottomPoly, E, [], new Set(bottomShape.sourceEdges.flatMap((source,i)=>backMount==='overlay'&&backWallOn.has(source)?[i]:[])))
    }));

  // ── Цоколь (R-015): утопленное основание в зазоре от пола ─────────────
  // Контур цоколя — внешний контур, смещённый внутрь на глубину утопления: по
  // периметру получается выемка, за которую изделие удобно брать. Ставится,
  // только если зазор от пола и утопление помещаются в контур.
  const plinthRecess = Math.max(0, Number(rules.plinthRecess ?? 0));
  let plinthPoly = null;
  if (C > 0 && plinthRecess > 0) {
    // Цоколь никогда не повторяет внутреннюю галтель, даже при скосе дна/полок.
    const plinthBase=squareInnerCorners(poly,concavePairs).poly;
    const cand = offsetPolygon(plinthBase, plinthRecess);
    if (cand && Math.abs(signedArea(cand)) > EPS && polygonBBox(cand).maxX - polygonBBox(cand).minX > EPS) plinthPoly = cand;
    else warnings.push({ level: 'warning', code: 'PLINTH_SKIPPED', parameter: 'plinthRecess', message: `Цоколь не помещается: утопление ${plinthRecess} мм не влезает в контур изделия. Изделие остаётся без цоколя.` });
  }
  if (plinthPoly) {
    const pb = polygonBBox(plinthPoly);
    instances.push(finishInstance('plinth-1', 'plinth', 'Цоколь',
      { x: (pb.minX + pb.maxX) / 2, y: C / 2, z: (pb.minY + pb.maxY) / 2 },
      { x: pb.maxX - pb.minX, y: C, z: pb.maxY - pb.minY },
      0, {
        thicknessAxis: 'y',
        polygon: plinthPoly.map(pt => mapToAssembly(pt)),
        edges: perimeterEdges(plinthPoly, E)
      }));
  }

  // Панели вдоль рёбер: боковины корпуса, двери и фасадные панели в фасадной зоне,
  // задняя стенка в задней зоне.
  let seq = 0;
  edges.forEach((edge, i) => {
    const angle = angleOfEdge(edge);
    if (openEdges.has(i)) return; // открытый проём: панели нет, полка кромится по фронту
    if (backSet.has(i)) {
      if (!backWallOn.has(i)) return; // задняя зона без стенки: проём (см. инфо-сообщения)
      // Стеновая панель вместо панели корпуса: «наружу» — снаружи ребра во всю высоту
      // корпуса (закрывает и торец дна), «внутрь» — в плоскости корпуса между дном и
      // столешницей. Установка берётся у КОНКРЕТНОЙ панели ребра (backWallMounts).
      const tb = backThickness;
      const mount = backMountOfCarcass(i);
      const outside = mount === 'overlay';
      const insetDepth = outside ? -tb / 2 : tb / 2;
      const wallH = outside ? carcassTop - C : panelHeight;
      const wallY = outside ? (C + carcassTop) / 2 : (bodyTop + carcassTop) / 2;
      const bandable = backPanel.bandable !== false;
      const idxL = (i - 1 + edges.length) % edges.length, idxR = (i + 1) % edges.length;
      // Торцы: стык со смежной стенкой всегда закрыт; у вкладной стенки торцы прижаты
      // панелями смежных рёбер. Нахлёстная стенка стоит СНАРУЖИ корпуса — её боковые торцы
      // никто не закрывает, они видны с боков и кромятся (если материал кромится).
      // НИЖНИЙ торец нахлёстной стенки тоже открыт: под ним зазор от пола (цоколь утоплен
      // и его не закрывает) — по R-007 он кромится. У вкладной стенки низ прижат к дну.
      // На стыке со скосом торец стенки пилится под углом скоса (RC-006).
      const jointL = chamferJoint.get(`l${i}`);
      const jointR = chamferJoint.get(`r${i}`);
      const endL = backWallOn.has(idxL) || (!outside && faceInfoOf(idxL).closed);
      const endR = backWallOn.has(idxR) || (!outside && faceInfoOf(idxR).closed);
      const wallEdges = [
        endRecord('left', endL, E, endL ? [backWallOn.has(idxL) ? 'стык стеновой панели' : 'панель смежного ребра'] : ['открытый торец панели'], jointL ?? 0, bandable),
        endRecord('right', endR, E, endR ? [backWallOn.has(idxR) ? 'стык стеновой панели' : 'панель смежного ребра'] : ['открытый торец панели'], jointR ?? 0, bandable),
        endRecord('top', true, E, ['столешница'], 0, bandable),
        endRecord('bottom', !outside, E, outside ? ['открытый торец панели'] : ['дно'], 0, bandable)
      ];
      seq += 1;
      instances.push(finishInstance(`back-${seq}`, groupId('back', backPanel.name, edge.length, wallH, bandKeyOf(wallEdges)), backPanel.name,
        centerOnEdge(edge, 0, edge.length, insetDepth, wallY),
        { x: edge.length, y: wallH, z: tb }, angle, {
          thicknessAxis: 'z', joinStart:0, joinEnd:edge.length, joinKind:'back', joinCenter:insetDepth, outside, edge: i, material: backPanel.material, bandable,
          edges: wallEdges
        }));
      return;
    }
    const ranges = doorsIn.filter(d => d.edge === i).sort((a, b) => a.start - b.start);
    const isFacadeEdge = facadeSet.has(i);
    const zones = [];
    let cursor = 0;
    for (const d of ranges) {
      if (d.start - cursor > EPS) zones.push({ s0: cursor, s1: d.start, door: false });
      zones.push({ s0: d.start, s1: d.end, door: true, doorRef: d });
      cursor = d.end;
    }
    if (edge.length - cursor > EPS) zones.push({ s0: cursor, s1: edge.length, door: false });
    for (const zone of zones) {
      const zoneLen = zone.s1 - zone.s0;
      if (zoneLen <= EPS) continue;
      if (zone.door) {
        seq += 1;
        // Накладная дверь лежит на передней плоскости корпуса (выступая наружу) и выше —
        // закрывает и торец дна; вкладная утоплена в проём между дном и столешницей.
        // Вкладная дверь у края ребра упирается в панели смежных рёбер — их толщина
        // (insetL/insetR) вычтена из полотна, зазор 2 мм до каждой стенки сохранён.
        const insetL = zone.doorRef.insetL ?? 0, insetR = zone.doorRef.insetR ?? 0;
        // Правило зазоров: полотно отступает от стенок и граней перегородок на doorGap,
        // от соседнего полотна — суммарно doorGapBetween (см. расчёт gapL/gapR выше).
        const gapL = zone.doorRef.gapL ?? doorGap, gapR = zone.doorRef.gapR ?? doorGap;
        const len = zoneLen - gapL - gapR - insetL - insetR;
        // Полотно живёт в проёме корпуса с равномерным reveal: сверху зазор от столешницы,
        // снизу — от дна, с боков — от стенок и перегородок. Нахлёстов на перегородку нет.
        const fixed=zone.doorRef.kind==='fixed';
        // Установка — у каждой неподвижной панели своя (doors[i].mount), у дверей — общая.
        const fixedInset=fixed&&zone.doorRef.mount==='inset';
        const leafInset=fixed?fixedInset:insetDoors;
        const doorBottom = fixed ? (fixedInset?bodyTop:C) : (leafInset?bodyTop+doorGap:C);
        const doorH = carcassTop - doorBottom - (fixed?0:doorGap);
        const frontName=fixed?'Фасад неподвижный':'Дверь';
        const doorEdges = ['left', 'right', 'top', 'bottom'].map(s => endRecord(s, fixed&&s==='top', E,['столешница']));
        instances.push(finishInstance(`door-${seq}`, groupId(fixed?'facade':'door', frontName, len, doorH, bandKeyOf(doorEdges)), frontName,
          centerOnEdge(edge, zone.s0 + gapL + insetL, zone.s1 - gapR - insetR, leafInset ? T / 2 : -T / 2 - (fixed?0:doorStandoff),
            doorBottom + doorH / 2),
          { x: len, y: doorH, z: T }, angle, {
            thicknessAxis: 'z', joinStart:zone.s0, joinEnd:zone.s1, joinKind:fixed?'facade':'door', joinCenter:leafInset ? T/2 : -T/2-(fixed?0:doorStandoff), occurrence: seq, edge: i, doorMount:leafInset?'inset':'overlay',frontIndex:zone.doorRef.j,fixed,
            // Сторона петель — данные для спецификации (этап 4); по умолчанию слева.
            hinge: zone.doorRef.hinge === 'right' ? 'right' : 'left',
            // Полотно стоит с зазором по всему контуру — все торцы открыты.
            edges: doorEdges
          }));
      } else {
        // Неподвижные панели фасада — по решению оператора: выключены, зона фасада
        // остаётся проёмом (двери уже стоят в своих диапазонах).
        if (isFacadeEdge && !frontPanelsOn) continue;
        seq += 1;
        // Торцы зоны: у двери — зазор (открыт); на вершине — стык со смежной панелью, но
        // только если у соседнего ребра панель/стенка есть: у проёма торец виден и кромится.
        // На стыке со скосом торец пилится под углом скоса (RC-006); у диагональной панели
        // самого скоса оба торца квадратные — ключи chamferJoint стоят только на смежных рёбрах.
        const idxL = (i - 1 + edges.length) % edges.length, idxR = (i + 1) % edges.length;
        const leftOpen = (zone.s0 > EPS && hasDoorOn(i, zone.s0 - doorGap - EPS, zone.s0)) || !faceInfoOf(idxL).closed;
        const rightOpen = (zone.s1 < edge.length - EPS && hasDoorOn(i, zone.s1, zone.s1 + doorGap + EPS)) || !faceInfoOf(idxR).closed;
        const jointL = chamferJoint.get(`l${i}`);
        const jointR = chamferJoint.get(`r${i}`);
        const name = isFacadeEdge ? 'Панель фасада (неподвижная)' : 'Панель корпуса';
        const panelEdges = [
          endRecord('left', !leftOpen, E,
            jointL ? [`диагональная панель скоса (запил ${Math.round(jointL)}°)`] : ['соседняя панель корпуса'], jointL ?? 0),
          endRecord('right', !rightOpen, E,
            jointR ? [`диагональная панель скоса (запил ${Math.round(jointR)}°)`] : ['соседняя панель корпуса'], jointR ?? 0),
          endRecord('top', true, E, ['столешница / крышка']),
          endRecord('bottom', true, E, ['дно'])
        ];
        const panelInset=isFacadeEdge ? -T/2 : T/2;
        const panelBottom=isFacadeEdge ? C : bodyTop;
        const panelH=isFacadeEdge ? carcassTop-C : panelHeight;
        instances.push(finishInstance(`panel-${seq}`, groupId('panel', name, zoneLen, panelH, bandKeyOf(panelEdges)), name,
          centerOnEdge(edge, zone.s0, zone.s1, panelInset, panelBottom+panelH/2),
          { x: zoneLen, y: panelH, z: T }, angle, {
            thicknessAxis: 'z', joinStart:zone.s0, joinEnd:zone.s1, joinKind:isFacadeEdge?'facade':'panel', joinCenter:panelInset, edge: i,
            edges: panelEdges
          }));
      }
    }
  });

  // Все стыки по вершинам считаются в плоскости, с реальной толщиной панели.
  // Профиль усового реза используется и в 3D, и в размерах заготовки.
  for(const inst of instances){
    const ch=chamferPlan.find(ch=>vertexMap.get(ch.index)[0]===inst.edge);
    if(ch)inst.chamferVertex=ch.index;
  }
  const strips = instances.filter(i=>i.joinKind).map(inst=>{
    const edge=edges[inst.edge], center=inst.joinCenter;
    const mid=dot(sub({x:inst.position.x,y:inst.position.z},edge.a),edge.dir);
    const lo=mid-inst.size.x/2, hi=mid+inst.size.x/2;
    const drawnEdge=Array.from({length:n},(_,j)=>j).find(j=>drawnToCarcass(j)===inst.edge);
    return {inst, edge, center, thickness:inst.size.z, kind:inst.joinKind, outside:inst.outside,
      skipJoin:chamferDiagonals.has(inst.edge)&&!rearChamferEdges.has(inst.edge),
      drawnEdge,
      // Подрезка нарисованного ребра под панель: панель с нахлёстом на НЕподрезанном
      // ребре (свес её накрывает) стоит СНАРУЖИ контура — ус с такой соседкой не строится.
      trim:trimInsets[drawnEdge]??0,
      atStart:inst.joinStart<=EPS,atEnd:inst.joinEnd>=edge.length-EPS,
      loOuter:lo,loInner:lo,hiOuter:hi,hiInner:hi};
  });
  joinVerticalStrips(strips,edges.length,{gap:doorGapBetween,backPriority:contour.backWallOrder ?? contour.backWallEdges ?? []});
  for(const strip of strips) {
    const inst=strip.inst, footprint=stripFootprint(strip);
    const lo=Math.min(strip.loOuter,strip.loInner),hi=Math.max(strip.hiOuter,strip.hiInner);
    const oldLength=inst.size.x;
    if(!(hi>lo)) return invalid(meta,[{level:'error',code:'CORNER_JOIN_DOES_NOT_FIT',message:'Панель слишком короткая для углового стыка.'}]);
    for(const [side,closed,bevel] of [['left',strip.leftClosed,strip.leftBevel],['right',strip.rightClosed,strip.rightBevel]]) {
      if(typeof closed!=='boolean')continue;
      const k=inst.edges.findIndex(r=>r.side===side);
      inst.edges[k]=endRecord(side,closed,E,['угловой стык'],bevel??0,inst.bandable!==false);
    }
    const changed=Math.abs(oldLength-(hi-lo))>EPS || strip.leftBevel>EPS || strip.rightBevel>EPS || typeof strip.leftClosed==='boolean' || typeof strip.rightClosed==='boolean';
    if(!changed)continue;
    const center=centerOnEdge(strip.edge,lo,hi,strip.center,inst.position.y);
    const updated=finishInstance(inst.id,inst.partId,inst.name,center,{...inst.size,x:hi-lo},inst.rotation.y);
    Object.assign(inst,updated);
    inst.footprint=footprint.map(mapToAssembly);
    const bb=polygonBBox(footprint);inst.aabbMin.x=bb.minX;inst.aabbMax.x=bb.maxX;inst.aabbMin.z=bb.minY;inst.aabbMax.z=bb.maxY;
    // Профиль и кромки влияют на группировку: разные запилы — разные детали.
    inst.partId=`${inst.partId}-join-${inst.id}`;
  }

  // Диагональный задник не должен выступать торцами за исходный габарит.
  // Его реальный профиль подрезается наружным контуром, а не растит изделие.
  const bevelRearSet=new Set([...rearChamferEdges.keys(),...(contour.bevelBackEdges??[]).map(drawnToCarcass)]);
  const outerEnvelope=polyBeforeTrim.map(p=>[p.x+shift.x,p.y+shift.y]);
  for(const inst of instances.filter(i=>i.joinKind==='back'&&bevelRearSet.has(i.edge))){
    const current=verticalFootprint(inst),result=polygonBoolean.intersection([current.map(p=>[p.x,p.z])],[outerEnvelope]);
    if(!result.length)return invalid(meta,[{level:'error',code:'BACK_BEVEL_DOES_NOT_FIT',message:'Задняя стенка не помещается на скосе.'}]);
    const ring=result[0][0],foot=ring.slice(0,-1).map(([x,z])=>({x,z}));
    inst.footprint=foot;
    const e=edges[inst.edge],along=foot.map(p=>dot(sub({x:p.x,y:p.z},e.a),e.dir)),lo=Math.min(...along),hi=Math.max(...along);
    inst.size.x=hi-lo;const center=centerOnEdge(e,lo,hi,inst.joinCenter,inst.position.y);inst.position.x=center.x;inst.position.z=center.z;
    const bb=polygonBBox(foot.map(p=>({x:p.x,y:p.z})));inst.aabbMin.x=bb.minX;inst.aabbMax.x=bb.maxX;inst.aabbMin.z=bb.minY;inst.aabbMax.z=bb.maxY;
  }

  // Перегородки: перпендикулярно ребру, от внутренней грани панели ребра до
  // внутренней грани противоположной панели (панель корпуса, вкладная стенка или
  // линия ребра, если там проём). Делят секцию на две самостоятельные.
  const partitionSources=partitionsIn.map(q=>{
    const edge=edges[q.edge],start=pointAt(edge,q.offset),hit=raycastEdge(start,edge.inward);
    const nearInfo=faceInfoOf(q.edge),farInfo=hit.edge>=0?faceInfoOf(hit.edge):{inset:0,closed:false};
    return {start,dir:edge.inward,t0:nearInfo.inset,t1:hit.dist-farInfo.inset,
      nearClosed:nearInfo.closed,farClosed:farInfo.closed,mode:q.crossingMode??'stop',q};
  });
  if(partitionSources.some(s=>s.t1<=s.t0))return invalid(meta,[{level:'error',code:'PARTITION_DOES_NOT_FIT',message:'Между опорами не остаётся места для перегородки.'}]);
  const partitionPieces=partitionLayout(partitionSources,T);
  for(const piece of partitionPieces) {
    const {q,start,dir,t0,t1}=piece,len=t1-t0;
    if(!(len>0)){errors.push({level:'error',code:'PARTITION_DOES_NOT_FIT',message:'Перегородка не помещается в секцию.'});continue;}
    seq++;
    const pt={x:start.x+dir.x*(t0+t1)/2,y:start.y+dir.y*(t0+t1)/2};
    const partitionEdges=[
      endRecord('left',piece.nearClosed,E,['опора / предыдущая перегородка']),
      endRecord('right',piece.farClosed,E,['опора / предыдущая перегородка']),
      endRecord('top',true,E,['столешница']),endRecord('bottom',true,E,['дно'])
    ];
    instances.push(finishInstance(`partition-${seq}`,groupId('partition','Перегородка',len,panelHeight,bandKeyOf(partitionEdges)),'Перегородка',
      {x:pt.x,z:pt.y,y:(bodyTop+carcassTop)/2},{x:len,y:panelHeight,z:T},-Math.atan2(dir.y,dir.x),{
        thicknessAxis:'z',edge:q.edge,offset:q.offset,partitionIndex:q.j,pieceIndex:piece.piece,crossingMode:q.crossingMode??'stop',edges:partitionEdges
      }));
  }
  if (errors.length) return invalid(meta, errors, warnings);

  // После построения ВСЕХ опор, включая реальные stop/split-перегородки:
  // зазор измеряется между объёмами материала, не между разметочными рёбрами.
  const frontFit=fitDoorContacts(instances,{gap:doorGapBetween,minWidth:minDoor});
  if(frontFit.errors.length)return invalid(meta,frontFit.errors.map(e=>({...e,level:'error',parameter:'contour.doors'})),warnings);
  for(const inst of instances.filter(i=>i.contactTrim))inst.partId+=`-contact-${inst.id}`;

  // ── Полки по секциям: промежутки вдоль ребра между границами корпуса ─────────
  // Зона полок живёт в ОДНОМ промежутке (секции) ребра: между боковинами, гранями
  // перегородок и точками, куда упираются перегородки с других рёбер. У перегородки
  // полка впритык к её грани, у боковины — впритык к внутренней грани панели (и ещё
  // на shelfGap, если полка съёмная — правило отступа). Зоны без s0/s1 (старые данные)
  // занимают все промежутки ребра.
  const shelfErrors = [];
  const shelfNumbers=new Map(shelfItems(contour.shelves).map(e=>[`${e.zi}:${e.item}`,e.number]));
  const shelvesIn=(contour.shelves??[]).flatMap((zone,zi)=>{
    const heights=(zone.heights??[]).map(Number),sorted=heights.filter(Number.isFinite).sort((a,b)=>a-b);
    for(let i=1;i<sorted.length;i++)if(sorted[i]-sorted[i-1]<T-EPS)shelfErrors.push({level:'error',code:'SHELVES_OVERLAP',parameter:'contour.shelves',message:`Полки зоны ${zi+1} стоят ближе ${T} мм друг к другу.`});
    const groups=new Map();
    heights.forEach((height,index)=>{
      const removable=zone.itemSettings?.[index]?.removable??zone.removable??(zone.gap>0||Boolean(p.shelfRemovable));
      if(!groups.has(removable))groups.set(removable,{...zone,zi,drawnEdge:zone.edge,edge:drawnToCarcass(zone.edge),removable,heights:[],heightIndices:[],heightNumbers:[]});
      const g=groups.get(removable);g.heights.push(height);g.heightIndices.push(index);g.heightNumbers.push(shelfNumbers.get(`${zi}:${index}`));
    });
    return [...groups.values()];
  });

  // Границы-«стенки» на концах промежутка: смежное ребро закрыто панелью — её толщина
  // (врезка) вычитается из промежутка; проём границы не даёт.
  const sideInsetAt = (edgeIdx, side) => {
    const adj = (edgeIdx + (side < 0 ? -1 : 1) + edges.length) % edges.length;
    const info = faceInfoOf(adj);
    return info.closed ? info.inset : 0;
  };
  shelvesIn.forEach((zone) => {
    const zi = zone.zi;
    const removable = zone.removable ?? (zone.gap > 0 || Boolean(p.shelfRemovable));
    const shelfGap = removable ? (Number(rules.removableShelfGap) || 2) : 0;
    const edge = edges[zone.edge];
    if (!edge) {
      shelfErrors.push({ level: 'error', code: 'SHELF_ZONE_INVALID', parameter: 'contour.shelves', message: `Полки зоны ${zi + 1} привязаны к несуществующему ребру ${(zone.drawnEdge ?? zone.edge) + 1}.` });
      return;
    }
    // Границы промежутков: концы ребра и грани/точки касания перегородок.
    // Метки несут владельца (перегородку): промежуток ВНУТРИ перегородки (между её
    // гранями) — не секция, полок там быть не может.
    const sh = drawnEdgeShift(zone.drawnEdge ?? zone.edge);
    const marks = [];
    const pushMark = (s, kind) => { if (Number.isFinite(s) && s >= -EPS && s <= edge.length + EPS) marks.push({ s: Math.min(Math.max(s, 0), edge.length), kind }); };
    for (const q of partitionsIn) {
      if (q.edge !== zone.edge) continue;
      pushMark(q.offset - T / 2, `p${q.j}`);
      pushMark(q.offset + T / 2, `p${q.j}`);
    }
    for (const q of partitionsIn) {
      if (q.edge === zone.edge) continue;
      // Перегородка с другого ребра, упирающаяся в наше: занимает вдоль него T.
      const pe = edges[q.edge];
      if (!pe) continue;
      const start = pointAt(pe, q.offset);
      const hit = raycastEdge(start, pe.inward);
      if (hit.edge !== zone.edge || !Number.isFinite(hit.dist)) continue;
      if(!partitionPieces.some(p=>p.q.j===q.j && p.t1>=hit.dist-faceInfoOf(hit.edge).inset-0.05))continue;
      const px = start.x + pe.inward.x * hit.dist, py = start.y + pe.inward.y * hit.dist;
      const landS = (px - edge.a.x) * edge.dir.x + (py - edge.a.y) * edge.dir.y;
      pushMark(landS - T / 2, `p${q.j}`);
      pushMark(landS + T / 2, `p${q.j}`);
    }
    marks.sort((a, b) => a.s - b.s);
    const cuts = [];
    cuts.push({ s: 0, kind: 'wall' });
    for (const m of marks) cuts.push(m);
    cuts.push({ s: edge.length, kind: 'wall' });
    // Промежутки между границами; зона без s0/s1 занимает их все (старый формат данных).
    const z0 = Number.isFinite(zone.s0) ? Math.max(0, zone.s0 - sh) : null;
    const z1 = Number.isFinite(zone.s1) ? Math.min(edge.length, zone.s1 - sh) : null;
    const segments = [];
    const sectionCount=cuts.slice(0,-1).filter((a,k)=>cuts[k+1].s-a.s>1&&(a.kind!==cuts[k+1].kind||a.kind==='wall')).length;
    const selectedSection=Math.max(0,Math.min(sectionCount-1,Number(zone.sectionIndex)||0));
    let sectionIndex = -1;
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k], b = cuts[k + 1];
      if (b.s - a.s <= 1) continue;
      if (a.kind === b.kind && a.kind !== 'wall') continue; // внутри перегородки
      sectionIndex++;
      if (zone.sectionFit && sectionIndex !== selectedSection) continue;
      if (!zone.sectionFit && z0 !== null && z1 !== null && (b.s <= z0 + EPS || a.s >= z1 - EPS)) continue;
      // Зона с явными s0/s1 уже содержит отступы (редактор считает промежуток по граням
      // панелей и перегородок) — полка занимает его целиком. Старая зона без s0/s1
      // получает отступы на толщину боковин здесь (и ещё shelfGap для съёмных полок).
      const explicit = !zone.sectionFit && z0 !== null && z1 !== null;
      const s0 = explicit ? Math.max(a.s, z0) : a.s;
      const s1 = explicit ? Math.min(b.s, z1) : b.s;
      if (s1 - s0 <= 1) continue;
      segments.push({
        s0, s1,
        inset0: explicit ? 0 : (a.kind === 'wall' ? sideInsetAt(zone.edge, -1) : 0) + shelfGap,
        inset1: explicit ? 0 : (b.kind === 'wall' ? sideInsetAt(zone.edge, 1) : 0) + shelfGap,
        leftKind:a.kind,rightKind:b.kind,
        leftContact: a.kind !== 'wall' || sideInsetAt(zone.edge,-1)>0,
        rightContact: b.kind !== 'wall' || sideInsetAt(zone.edge,1)>0
      });
    }
    const heights = (zone.heights ?? []).map(Number);
    // Те же правила высот, что у прямоугольной тумбы: от низа и до столешницы.
    const bottomLimit = C + rules.shelfBottomClearance;
    const topLimit = carcassTop - rules.shelfTopClearance;
    heights.forEach((v, hi) => {
      if (!Number.isFinite(v)) return;
      if (v - T / 2 < bottomLimit - EPS) shelfErrors.push({ level: 'error', code: 'SHELF_TOO_LOW', parameter: 'contour.shelves', message: `Полка ${zone.heightNumbers[hi]}: высота ${v} мм нарушает правило — от низа корпуса должно оставаться не меньше ${rules.shelfBottomClearance} мм.` });
      if (v > topLimit + EPS) shelfErrors.push({ level: 'error', code: 'SHELF_TOO_HIGH', parameter: 'contour.shelves', message: `Полка ${zone.heightNumbers[hi]}: высота ${v} мм нарушает правило — до низа столешницы должно оставаться не меньше ${rules.shelfTopClearance} мм.` });
    });
    const cavityOffset=offsetPolygonPerEdge(poly,edges.map(e=>{
      const info=faceInfoOf(e.index);
      const door=doorsIn.some(d=>d.edge===e.index&&d.kind!=='fixed');
      const inset=door&&insetDoors?Math.max(info.inset,T+doorGap):info.inset;
      return inset+(info.closed?shelfGap:0);
    }));
    const cavity=squareInnerCorners(cavityOffset,innerHorizontalPairs).poly;
    const cells=shelfCompartments(cavity,partitionPieces,T,shelfGap);
    const supports=instances.filter(i=>i.thicknessAxis==='z'&&i.name!=='Дверь').map(verticalFootprint);
    const touching=p=>supports.some(shape=>edgesOf(shape.map(v=>({x:v.x,y:v.z}))).some(e=>{
      const u=dot(sub(p,e.a),e.dir);return u>=-0.01&&u<=e.length+0.01&&Math.abs((p.x-e.a.x)*e.inward.x+(p.y-e.a.y)*e.inward.y)<0.02;
    }));
    const chosen=new Set();
    for(const [segmentIndex,seg] of segments.entries()){
      // Старые зоны выбираются по своей секции на ребре; новый клик также хранит
      // глубину выбора, чтобы различать отсеки перед/за поперечной перегородкой.
      const near=faceInfoOf(zone.edge).inset+(doorsIn.some(d=>d.kind!=='fixed'&&d.edge===zone.edge&&d.end>seg.s0+EPS&&d.start<seg.s1-EPS)&&insetDoors?T+doorGap:0);
      let seed=pointAt(edge,(seg.s0+seg.s1)/2);
      seed={x:seed.x+edge.inward.x*(near+T+5),y:seed.y+edge.inward.y*(near+T+5)};
      if(zone.pick){
        const pick={x:zone.pick.x+shift.x,y:zone.pick.y+shift.y};
        const along=dot(sub(pick,edge.a),edge.dir);
        if(along>seg.s0&&along<seg.s1)seed=pick;
      }
      const eligible=cells.filter(c=>(zone.pickSides??[]).every(ref=>{
        const q=partitionsIn[ref.index];if(!q||q.drawnEdge!==ref.edge)return true;
        const e=edges[q.edge],a=pointAt(e,q.offset),d=e.inward;
        return c.poly.some(p=>ref.side*((p.x-a.x)*-d.y+(p.y-a.y)*d.x)>0.01);
      }));
      const cell=nearestCompartment(eligible.length?eligible:cells,seed);
      if(!cell||chosen.has(cell))continue;
      chosen.add(cell);
      if(cell.holes.length){shelfErrors.push({level:'error',code:'SHELF_INTERNAL_HOLE',message:'Отсек имеет внутренний вырез: требуется отдельная проверка конструкции полки.'});continue;}
      const shape=cell.poly;
      const sValues=shape.map(p=>dot(sub(p,edge.a),edge.dir)),nValues=shape.map(p=>dot(sub(p,edge.a),edge.inward));
      const lo=Math.min(...sValues),hi=Math.max(...sValues),front=Math.min(...nValues),back=Math.max(...nValues);
      const len=hi-lo,depth=back-front;
      const rectangular=Math.abs(Math.abs(signedArea(shape))-len*depth)<0.05;
      const at=(s,n)=>({x:edge.a.x+edge.dir.x*s+edge.inward.x*n,y:edge.a.y+edge.dir.y*s+edge.inward.y*n});
      const closed=new Set();
      edgesOf(shape).forEach(e=>{if(!removable&&touching({x:(e.a.x+e.b.x)/2,y:(e.a.y+e.b.y)/2}))closed.add(e.index);});
      for(const [heightIndex,v] of heights.entries()){
        if(!Number.isFinite(v))continue;
        seq++;
        if(rectangular){
          const records=[['left',at(lo,(front+back)/2)],['right',at(hi,(front+back)/2)],['front',at((lo+hi)/2,front)],['back',at((lo+hi)/2,back)]]
            .map(([side,p])=>({...endRecord(side,!removable&&touching(p),E,['опора отсека']),
              direction:side==='front'?'-z':side==='back'?'+z':side}));
          const center=at((lo+hi)/2,(front+back)/2);
          instances.push(finishInstance(`shelf-${seq}`,groupId('shelf','Полка',len,depth,bandKeyOf(records)),'Полка',
            {x:center.x,z:center.y,y:v-T/2},{x:len,y:T,z:depth},angleOfEdge(edge),{
              thicknessAxis:'y',zone:zi,shelfItem:zone.heightIndices[heightIndex],shelfNumber:zone.heightNumbers[heightIndex],occurrence:seq,shelfRemovable:removable,edges:records
            }));
        }else{
          const bb=polygonBBox(shape);
          instances.push(finishInstance(`shelf-${seq}`,`shelf-poly-zone-${zi}-cell-${segmentIndex}-fit-${removable}`,'Полка',
            {x:(bb.minX+bb.maxX)/2,z:(bb.minY+bb.maxY)/2,y:v-T/2},
            {x:bb.maxX-bb.minX,y:T,z:bb.maxY-bb.minY},0,{
              thicknessAxis:'y',zone:zi,shelfItem:zone.heightIndices[heightIndex],shelfNumber:zone.heightNumbers[heightIndex],occurrence:seq,shelfRemovable:removable,
              polygon:shape.map(mapToAssembly),edges:perimeterEdges(shape,E,[],closed)
            }));
        }
      }
    }
  });
  if (shelfErrors.length) return invalid(meta, [...errors, ...shelfErrors], warnings);

  // Открытые секции — не ошибка, но оператор должен их видеть (нумерация — по контуру).
  for (const i of openEdges) {
    warnings.push({ level: 'info', code: 'OPEN_SECTION', parameter: 'contour.openEdges', message: `Ребро ${edgeLabelOf(i)} оставлено открытым: полки этой секции видны снаружи, видимые торцы кромятся. Это не ошибка.` });
  }
  // Задняя зона без стенки и фасадная зона без дверей/панелей — осознанные проёмы.
  // Стартовый скелет (дно, столешница, боковины, цоколь) предупреждений не даёт —
  // эти состояния нормальны для начальной заготовки и показываются только в отчёте.
  for (const i of backSet) {
    if (!backWallOn.has(i)) warnings.push({ level: 'info', code: 'BACK_OPEN', parameter: 'backPanel', message: `Ребро ${edgeLabelOf(i)} обращено назад, а стеновая панель не стоит — корпус сзади открыт. Включите панель в блоке «Сборка» или добавьте её инструментом «Стеновая панель».` });
  }
  for (const i of facadeSet) {
    if (!frontPanelsOn && !doorsIn.some(d => d.edge === i)) {
      warnings.push({ level: 'info', code: 'FACADE_OPEN', parameter: 'contour', message: `Фасадная зона ребра ${edgeLabelOf(i)} открыта: двери не размечены, панели не добавлены. Разметьте двери или добавьте фасад инструментом «Фасад».` });
    }
  }
  if (doorsIn.length && !insetDoors && trimInsets.every(v => v <= 0) && overhang < T) {
    warnings.push({ level: 'info', code: 'DOOR_OVERLAY_PROTRUDES', parameter: 'doorMount', message: `Накладные двери стоят на передней плоскости корпуса; при свесе столешницы меньше толщины полотна стены подрезаются под них автоматически (габарит не меняется).` });
  }

  // Предварительный подбор по высоте и оценочной массе каждого реального полотна.
  const hardware = [];
  const doorInstances = instances.filter(i => i.name === 'Дверь');
  if (doorInstances.length) {
    const estimates = doorInstances.map(i => ({ instanceId: i.id, hinge: i.hinge,
      ...estimateHinges(i.size.y, i.size.x, i.size.z, Number(p.materialDensity) || 700) }));
    const sides = ['left', 'right'].map(side => `${side === 'left' ? 'слева' : 'справа'} — ${estimates.filter(e => e.hinge === side).length}`).join(', ');
    hardware.push({ id: 'hinges', name: `Петля ${insetDoors ? 'вкладная' : 'накладная'} с демпфером`,
      quantity: estimates.reduce((sum, e) => sum + e.count, 0), estimates,
      note: `Предварительно по высоте и массе: ${estimates.map((e, i) => `дверь ${i + 1} — ${e.count} шт. (≈${e.mass} кг)`).join('; ')}. Плотность ${Number(p.materialDensity) || 700} кг/м³; без ручек. Петли ${sides}. Сверить с паспортом выбранной петли.` });
    if (estimates.some(e => e.checkRequired)) warnings.push({ level: 'warning', code: 'HINGE_CHECK_REQUIRED', parameter: 'contour.doors',
      message: 'Фасад шире 600 мм, выше 2400 мм или тяжелее 22 кг: число и модель петель требуют проверки по каталогу производителя.' });
  }

  // ── Столешница (или плоская крышка без свеса) ────────────────────────────────
  const topBBox = polygonBBox(topPoly);
  const topName = contour.countertop ? 'Столешница' : 'Крышка';
  instances.push(finishInstance('countertop-1', 'countertop', topName,
    { x: (topBBox.minX + topBBox.maxX) / 2, y: carcassTop + T / 2, z: (topBBox.minY + topBBox.maxY) / 2 },
    { x: topBBox.maxX - topBBox.minX, y: T, z: topBBox.maxY - topBBox.minY },
    0, {
      thicknessAxis: 'y',
      polygon: topPoly.map(pt => mapToAssembly(pt)),
      arcs: topArcs.map(a => ({ center: mapToAssembly(a.center), radius: a.radius, vertex: a.vertex, length: a.length })),
      edges: perimeterEdges(topPoly, E, topArcs)
    }));

  // Последний проход: открытый торец обязан получить кромку независимо от
  // ошибочно унаследованной роли ребра. Например, утопленный задник НЕ накрывает
  // задние вертикальные торцы боковин — он находится между их пластями.
  for(const inst of instances.filter(i=>i.thicknessAxis==='z' && i.joinKind!=='door')) {
    let changed=false;
    for(const side of ['left','right']) {
      const k=inst.edges.findIndex(e=>e.side===side);if(k<0)continue;
      const closed=verticalEndClosed(inst,side,instances);
      if(inst.edges[k].closed!==closed){
        inst.edges[k]=endRecord(side,closed,E,['фактически прилегающая деталь'],inst.edges[k].cutAngle??0,inst.bandable!==false);changed=true;
      }
    }
    if(changed)inst.partId+=`-ends-${inst.id}`;
  }

  // Ручные переопределения кромки применяются ДО компенсации раскроя.
  for (const inst of instances) {
    const overrides = project.edgeOverrides?.[inst.partId] ?? {};
    for (const rec of inst.edges ?? []) {
      const value = overrides[rec.side];
      if (typeof value !== 'boolean' || inst.bandable === false) continue;
      rec.overridden = value !== rec.calculated;
      rec.banded = value;
      if (rec.segments) for (const seg of rec.segments) seg.banded = value;
    }
  }

  // ── Контур заготовки полигональных деталей (приложение к CSV, этап 4) ────────
  // Чистовой контур смещается внутрь на толщину кромки E: после наклейки кромки деталь
  // выходит ровно в чистовой размер (п.22: кромка обрезает элемент на свою толщину).
  // Выпуклые дуги при этом уменьшаются на E, галтели — растут. Координаты — от левого
  // нижнего угла заготовки.
  const designOf = new Map([['bottom', { poly: bottomPoly, arcs: [] }], ['countertop', { poly: topPoly, arcs: topArcs }]]);
  if (plinthPoly) designOf.set('plinth', { poly: plinthPoly, arcs: [] });
  for(const inst of instances)if(inst.polygon && inst.partId.startsWith('shelf-poly'))designOf.set(inst.partId,{poly:inst.polygon.map(p=>({x:p.x,y:p.z})),arcs:[]});
  const cutContourOf = (design, arcs, record) => {
    const banded = record ? record.banded !== false : true;
    const insets = design.map((_,i) => (banded && (record?.segments?.[i]?.banded ?? true)) ? E : 0);
    const inner = offsetPolygonPerEdge(design, insets);
    const source = inner && Math.abs(signedArea(inner)) > EPS ? inner : design;
    const bb = polygonBBox(source);
    const rel = pt => ({ x: Math.round((pt.x - bb.minX) * 100) / 100, y: Math.round((pt.y - bb.minY) * 100) / 100 });
    return {
      points: source.map(rel),
      arcs: arcs.map(a => {
        const r = a.ccw ? (banded ? a.radius - E : a.radius) : (banded ? a.radius + E : a.radius); // выпуклая дуга меньше, галтель больше на кромку
        return { center: rel(a.center), radius: Math.round(r * 100) / 100, vertex: a.vertex, length: Math.round(a.length * r / a.radius * 10) / 10 };
      }),
      blank: { width: Math.round((bb.maxX - bb.minX) * 10) / 10, depth: Math.round((bb.maxY - bb.minY) * 10) / 10 },
      clean: source === inner,
      note: !banded
        ? 'Контур в чистовых размерах: кромка по периметру снята оператором — компенсацию задаёт оператор ЧПУ.'
        : source === inner
          ? 'Контур заготовки: чистовой контур смещён внутрь на кромку E мм; после наклейки деталь выходит в чистовой размер. Координаты от левого нижнего угла заготовки.'
          : 'Контур в чистовых размерах: сместить на кромку не удалось (тонкие места контура) — компенсацию на кромку задаёт оператор ЧПУ.'
    };
  };

  // ── Размеры в раскрой (R-010): минус кромка по каждому открытому торцу ───────
  const specs = new Map();
  for (const inst of instances) {
    if (specs.has(inst.partId)) continue;
    const cut = { ...inst.size };
    if (inst.polygon) {
      // Полигональная деталь: заготовка — контур, смещённый внутрь на кромку только по
      // окромлённым участкам периметра (сейчас периметр кромится весь, если не снят).
      const design = designOf.get(inst.partId);
      const perRec = (inst.edges ?? []).find(r => r.side === 'perimeter');
      const banded = perRec ? perRec.banded !== false : true;
      const blank = design ? offsetPolygonPerEdge(design.poly, design.poly.map((_,i) => banded && (perRec?.segments?.[i]?.banded ?? true) ? E : 0)) : null;
      if (blank && Math.abs(signedArea(blank)) > EPS) {
        const bb = polygonBBox(blank);
        cut.x = bb.maxX - bb.minX;
        cut.z = bb.maxY - bb.minY;
      } else {
        cut.x -= 2 * E; cut.z -= 2 * E;
      }
    } else {
      for (const r of inst.edges) if (r.banded) cut[r.axis] -= r.axis==='x' && r.cutAngle ? E/Math.cos(r.cutAngle*Math.PI/180) : E;
    }
    const widthAxis = WIDTH_AXIS_OF[inst.thicknessAxis];
    specs.set(inst.partId, {
      length: Math.round(cut.x * 1000) / 1000,
      width: Math.round(cut[widthAxis] * 1000) / 1000,
      thickness: Math.round(cut[inst.thicknessAxis] * 1000) / 1000,
      edges: inst.edges ?? []
    });
  }

  // ── Спецификация ─────────────────────────────────────────────────────────────
  const partMeta = {
    bottom: { name: 'Дно', trace: ['RC-001', 'R-007', 'R-010'] },
    countertop: { name: topName, trace: ['RC-003', 'R-007', 'R-010'] },
    plinth: { name: 'Цоколь', trace: ['R-015', 'R-007', 'R-010'] }
  };
  const parts = [];
  for (const [partId, spec] of specs) {
    if (!(spec.length > 0) || !(spec.width > 0) || !(spec.thickness > 0)) {
      errors.push({ level: 'error', code: 'PART_DOES_NOT_FIT', parameter: partId, message: `«${partId}» после кромления ${E} мм не имеет положительного размера. Увеличьте габарит или уменьшите толщину кромки.` });
      continue;
    }
    const inst = instances.find(x => x.partId === partId);
    const meta0 = partMeta[partId] ?? (inst?.joinKind === 'back'
      ? { name: inst.name, trace: ['RC-008', 'R-007', 'R-010'] }
      : { name: inst?.name ?? partId, trace: ['RC-001', 'R-007', 'R-010'] });
    const isPoly = Boolean(inst?.polygon);
    const per = isPoly ? spec.edges.find(r => r.side === 'perimeter') : null;
    const design = isPoly ? designOf.get(partId) : null;
    const partBandable = inst?.bandable !== false;
    parts.push({
      id: partId, name: meta0.name,
      quantity: instances.filter(x => x.partId === partId).length,
      length: spec.length, width: spec.width, thickness: spec.thickness,
      material: inst?.material ?? 'ЛДСП',
      edge: spec.edges.filter(r => r.banded).map(r => r.side),
      note: isPoly ? 'полигональная деталь: раскрой по габариту заготовки, контур — в приложении CSV' : inst?.footprint ? `Угловой профиль; запилы: ${(inst.edges??[]).filter(e=>e.cutAngle).map(e=>`${e.side} ${e.cutAngle}°`).join(', ') || 'прямой рез'}. Размер по длинной стороне.` : '',
      trace: meta0.trace,
      polygon: inst?.polygon ?? null,
      footprint: inst?.footprint ?? null,
      arcs: inst?.arcs ?? null,
      cutContour: isPoly && design ? cutContourOf(design.poly, design.arcs, per) : null,
      edgeSummary: per?.banded
        ? (per.arcLength > 0
          ? `по контуру: прямые ${per.straightLength} мм + ${per.arcLength} мм по дуге`
          : `по контуру: ${per.straightLength} мм`)
        : null,
      calculatedEdge: spec.edges.filter(r => r.calculated).map(r => r.side),
      edges: spec.edges,
      bandable: partBandable,
      lengthAxis: 'x', widthAxis: WIDTH_AXIS_OF[inst?.thicknessAxis ?? 'z'], thicknessAxis: inst?.thicknessAxis ?? 'z'
    });
  }
  if (errors.length) return invalid(meta, errors, warnings);

  // ── Габариты ─────────────────────────────────────────────────────────────────
  const round1 = v => Math.round(v * 1000) / 1000;
  const overall = {
    width: round1(Math.max(...instances.map(i => i.aabbMax.x)) - Math.min(...instances.map(i => i.aabbMin.x))),
    height: round1(Math.max(...instances.map(i => i.aabbMax.y)) - Math.min(...instances.map(i => i.aabbMin.y))),
    depth: round1(Math.max(...instances.map(i => i.aabbMax.z)) - Math.min(...instances.map(i => i.aabbMin.z)))
  };

  const assemblyInstances = instances.map(({ aabbMin, aabbMax, polygon, arcs, edges, footprint, joinKind, joinStart, joinEnd, joinCenter, outside, ...rest }) => rest);

  // Сколько торцов запилено под углом (для трассировки RC-006).
  const bevelCount = instances.reduce((s, i) => s + (i.edges ?? []).filter(r => (r.cutAngle ?? 0) > EPS).length, 0);

  const trace = [
    { id: 'RC-001', target: 'contour', formula: 'полигон → корпус: боковины, фасадная и задняя зоны', inputs: { edges: edges.length, T, sides: edges.length - facadeSet.size - backSet.size - openEdges.size, facade: facadeSet.size, back: backSet.size }, result: `${edges.length} рёбер`, explanation: 'Каждому прямому ребру внешнего контура соответствует вертикальная панель — но не каждое ребро ею закрыто. Боковые рёбра всегда несут панель корпуса; фасадная зона (двери, пометка «фасадное» или ребро, смотрящее на фронт) закрывается дверями и — по решению оператора — неподвижными фасадными панелями; задняя зона (ребро, смотрящее назад) — задней стенкой, когда та включена. Дно и столешница — полигональные детали по всему контуру. У внутреннего закругления дно и полки по умолчанию сохраняют острый внутренний угол; повторение диагонального скоса включается отдельно. Стыки панелей на вершинах принимаются закрытыми (запил по месту); на стыках автоскосов торцы смежных панелей пилятся под расчётным углом (RC-006).' },
    { id: 'RC-002', target: 'autoChamfer', formula: 'скос = R·(1−sin(β/2))/sin²(β/2), если свес < R·(1−sin(β/2))', inputs: { overhang, rounded: chamferPlan.length }, result: chamferPlan.length ? `${chamferPlan.length} скос(ов)` : 'скосов нет', explanation: 'Скруглённый угол столешницы без свеса срезает вершину: корпус под дугой скашивается «2 по 45», диагональная грань прячется под дугой. Если свес покрывает вершину, угол корпуса остаётся острым.' },
    { id: 'RC-003', target: 'countertop', formula: 'контур + свес, вершины скругляются своими радиусами', inputs: { overhang, edgeOverhangs, radii: groups.length }, result: `${Math.round(topBBox.maxX - topBBox.minX)} × ${Math.round(topBBox.maxY - topBBox.minY)} мм`, explanation: 'Столешница закрывает всю конструкцию: контур корпуса со свесом, вершины скругляются каждая своим радиусом; скошенная пара вершин скругляется одной дугой «как один». Кромка по периметру, дуги помечены «по дуге».' },
    { id: 'R-009', target: 'assembly', formula: 'единая система координат, мм', inputs: { T, C }, result: `${instances.length} экз.`, explanation: 'Положение каждой детали задано в общей системе координат: X — ширина, Y — высота, Z — глубина, начало — центр основания. Панели контура имеют поворот rotation.y по своему ребру; size — размеры детали в её локальной системе.' },
    { id:'RC-005',target:'doors',formula:'разметка + опоры → физическое полотно',inputs:{doors:doorsIn.filter(d=>d.kind!=='fixed').length,fixed:doorsIn.filter(d=>d.kind==='fixed').length,doorGap,minDoor,mount:doorMount},result:`${doorsIn.filter(d=>d.kind!=='fixed').length} двер(ей), ${doorsIn.filter(d=>d.kind==='fixed').length} фасад(ов)`,explanation:'Способ установки doorMount относится только к подвижным дверям. Вкладные двери стоят в проёме; накладные закрывают торцы опор. Общий зазор между соседними дверями — 2 мм; реальное расстояние до соседних вертикальных деталей проверяется после сборки перегородок (RC-009). Неподвижный фасад по умолчанию накладной и прилегает к корпусу от верха цоколя до низа столешницы; установку (наружу/внутрь) можно сменить в его свойствах. Рядом с ним дверь оставляет зазор 2 мм до плоскости фасада — усовой рез не делается, полотно свободно открывается. Петли относятся только к дверям.' },
    {id:'RC-009',target:'frontContacts',formula:'min расстояние между физическими профилями ≥ doorGapBetween',inputs:{gap:doorGapBetween},applied:frontFit.contacts.length>0,result:`${frontFit.contacts.length} стыков`,explanation:'Дверь подрезается у реальной соседней панели, фасада или перегородки до зазора 2 мм. Неподвижные накладные панели прилегают к корпусу без дверных отступов. Опоры не укорачиваются ради дверного зазора.'},
    { id: 'RC-006', target: 'cutAngles', formula: 'запил торца = (180° − β)/2 на стыке со скосом «2 по 45»', inputs: { chamfers: chamferPlan.length }, applied: bevelCount > 0, result: bevelCount ? `${bevelCount} запил(ов)` : 'запилов нет', explanation: 'Правило относится к вертикальным панелям корпуса, а не к обязательному скосу дна и полок. Диагональная панель скоса стоит между смежными панелями с квадратными торцами; торцы смежных панелей пилятся под (180° − β)/2 (45° для прямого угла), чтобы лечь заподлицо с торцами диагонали — угол корпуса не вылезает из-под скруглённой столешницы. Углы записаны в торцах деталей спецификации.' },
    { id: 'RC-007', target: 'hardware', formula: 'предварительно: max(по высоте, по оценочной массе), минимум 2', inputs: { doors: doorsIn.length, height: Math.round(panelHeight - 2 * doorGap) }, applied: hardware.length > 0, result: hardware.length ? `${hardware[0].quantity} шт` : 'дверей нет', explanation: 'Ведомость фурнитуры: количество петель предварительно оценивается по высоте и массе полотна; окончательный подбор по каталогу производителя; сторона петель из разметки фасадов показывает, на какой край полотна они ставятся.' },
    { id: 'RC-008', target: 'backPanel', formula: 'задняя зона → панель: нахлёст — снаружи ребра, внутрь — в плоскости корпуса', inputs: { panel: backPanelId, mount: backMount, thickness: backThickness, edges: backSet.size }, applied: backEnabled, result: backEnabled ? `${backPanel.material} ${backThickness} мм · ${backMount === 'overlay' ? 'в нахлёст' : 'внутрь'} · рёбер ${backSet.size}` : 'выключена', explanation: backEnabled
      ? `Стеновая панель закрывает рёбра, обращённые назад (${backSet.size} шт.). Установка по умолчанию — «${backMount === 'overlay' ? 'наружу (нахлёст)' : 'внутрь'}», у каждой панели есть собственный выбор в свойствах её ребра. «Наружу»: панель стоит снаружи корпуса во всю высоту (от дна до столешницы), корпус подрезается под толщину ${backThickness} мм без изменения габарита столешницы, нижний торец панели открыт и кромится. «Внутрь»: панель зажата между дном и столешницей в плоскости корпуса, полки и перегородки упираются в неё. ${backPanel.bandable ? '' : 'Оргалит кромкой не закрывают.'}`
      : 'Стеновая панель выключена — корпус сзади открыт (переключатель в блоке «Сборка»). Полки и перегородки доходят до линии заднего ребра, их задние торцы кромятся.' },
    { id: 'R-015', target: 'plinth', formula: `контур − утопление ${plinthRecess} мм, высота = зазору от пола ${C} мм`, inputs: { recess: plinthRecess, floorGap: C }, applied: Boolean(plinthPoly), result: plinthPoly ? `${Math.round(polygonBBox(plinthPoly).maxX - polygonBBox(plinthPoly).minX)} × ${C} × ${Math.round(polygonBBox(plinthPoly).maxY - polygonBBox(plinthPoly).minY)} мм` : 'нет', explanation: plinthPoly
      ? `Цоколь закрывает зазор от пола и утоплен на ${plinthRecess} мм с каждой стороны: по периметру получается выемка, за которую изделие удобно брать. По высоте он равен зазору ${C} мм и стоит под дном по всему контуру.`
      : 'Цоколь не применён: зазор от пола нулевой или утопление не помещается в контур.' }
  ];

  return {
    valid: true,
    schemaVersion: meta.SCHEMA_VERSION,
    rulesVersion: meta.RULES_VERSION,
    template: template.id,
    templateName: template.name,
    contour: {
      vertices: n,
      edges: edges.length,
      area: Math.round(Math.abs(signedArea(poly))),
      chamfers: chamferPlan.map(ch => ({ vertex: ch.index, leg: Math.round(ch.leg * 10) / 10 })),
      rounded: groups.map(g => g.pair ? { vertex: g.source, radius: g.R, pairWith: g.pair[1] } : { vertex: g.source, radius: g.R }),
      openEdges: [...openEdges]
    },
    bounds: { width: boundsWidth, height: H, depth: boundsDepth },
    bodyHeight: carcassTop - C,
    parts,
    hardware,
    warnings,
    trace,
    overall,
    rules: {
      floorGap: C, floorGapRule: 'R-001', edgeThickness: E,
      doorInsetGap: rules.doorInsetGap,
      doorMount,
      backPanel: backPanelId,
      backPanelMount: backMount,
      backPanelThickness: backThickness,
      facadePanels: frontPanelsOn,
      shelfTopClearance: rules.shelfTopClearance,
      shelfBottomClearance: rules.shelfBottomClearance,
      carcassTop, overhang, edgeOverhangs
    },
    assembly: { coordinateSystem: meta.coordinateSystem, instances: assemblyInstances }
  };
}
