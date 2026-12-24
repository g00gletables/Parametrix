import {edgeOverhangsOf,remapEdgeOverhangs} from './countertop-overhang.js';
import {magnetFront,resolveFronts,matchingFrontAnchor} from './front-anchors.js';
// Чистая логика 2D-редактора контура (этап 2). Без DOM — только геометрия и данные,
// поэтому всё проверяется node-тестами. Контур здесь — тот же объект, что в проекте:
// { points, countertop: { overhang, radii, pairs, corners }, frontEdges, openEdges, doors,
//   partitions, shelves }. Все размеры в миллиметрах, ось y вниз на чертеже = «к фронту».
import {
  EPS, edgesOf, ensureCCW, signedArea, selfIntersects, lineIntersect, norm, sub, add, mul,
  dot, cross, isConvexVertex, innerAngle, offsetPolygon, offsetPolygonPerEdge, roundVertexGroup,
  arcLength, pairRadiusOf, dist, applyRounding, chamferVertexLegs
} from './contour.js';

// ── Собственные углы столешницы ─────────────────────────────────────────────────
// corners[i] описывает угол у нарисованной вершины i БЕЗ подрезки корпуса:
// { type:'round', radius } — дуга только у столешницы (корпус остаётся острым),
// { type:'cut', legA, legB } — прямой срез угла с независимыми катетами.
// Угол со своей правкой игнорирует радиус корпуса и пары «как один».
export function cornerEditOf(contour, index) {
  const raw = contour?.countertop?.corners ?? {};
  const edit = raw[index] ?? raw[String(index)];
  if (!edit || typeof edit !== 'object') return null;
  if (edit.type === 'round' && Number(edit.radius) > 0) return edit;
  if (edit.type === 'cut' && Number(edit.legA) > 0 && Number(edit.legB) > 0) return edit;
  return null;
}

// Запись/снятие правки угла столешницы. Правка забирает угол себе: радиус корпуса
// и пара «как один» в этой вершине снимаются — два скругления одного угла не совмещаются.
export function setTopCorner(contour, index, edit) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  src.countertop ??= { overhang: 0, radii: {}, pairs: [] };
  src.countertop.corners ??= {};
  if (!edit) delete src.countertop.corners[index];
  else src.countertop.corners[index] = edit;
  if (edit) {
    delete src.countertop.radii?.[index];
    delete src.countertop.radii?.[String(index)];
    src.countertop.pairs = (src.countertop.pairs ?? []).filter(pr => !(Number(pr[0]) === index || Number(pr[1]) === index));
  }
  return { ok: true, contour: src };
}

// Сколько места есть на смежных сторонах вершины (для ограничений катетов/радиуса).
export function topCornerRoom(contour, index) {
  const poly = ensureCCW((contour?.points ?? []).map(pt => ({ ...pt })));
  const n = poly.length;
  if (!(index >= 0 && index < n)) return { prevLen: 0, nextLen: 0 };
  const prev = poly[(index - 1 + n) % n], cur = poly[index], next = poly[(index + 1) % n];
  return { prevLen: dist(prev, cur), nextLen: dist(cur, next) };
}

// Радиус дуги по катету (касание дуги на расстоянии leg от вершины): R = leg·tan(β/2).
export function topCornerRadiusForLeg(contour, index, leg) {
  const poly = ensureCCW((contour?.points ?? []).map(pt => ({ ...pt })));
  const beta = innerAngle(poly, index);
  return leg * Math.tan(beta / 2);
}

export const GRID = 50;          // сетка чернового ввода, мм
export const MIN_EDGE = 1;       // минимальная длина ребра после правки, мм

export const snap = (v, grid = GRID) => Math.round(v / grid) * grid;

// Приведение нарисованного к каноническому виду: обход против часовой (индексы вершин
// совпадают с движком) и склейка точек ближе 0.5 мм.
export function normalizePoints(points) {
  let poly = points.map(pt => ({ x: pt.x, y: pt.y }));
  const deduped = [];
  for (const pt of poly) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.5) deduped.push(pt);
  }
  if (deduped.length > 2) {
    const first = deduped[0], last = deduped[deduped.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 0.5) deduped.pop();
  }
  poly = ensureCCW(deduped);
  return poly;
}

// ── Солвер длины ребра ─────────────────────────────────────────────────────────
// Правило ТЗ п.1.1: углы сохраняются, смежные линии двигаются параллельно себе.
// Ребро k остаётся на своей прямой и получает новую длину: начало уезжает назад на
// половину прибавки, конец вперёд на половину. Прямые соседних рёбер переносятся
// параллельно себе так, чтобы пройти через новые концы, — замыкание контура получается
// автоматически (полигон = пересечение полуплоскостей), остальные рёбра сохраняют
// направления, а их длины подстраиваются.
export function solveEdgeLength(points, edgeIndex, newLength) {
  const poly = ensureCCW(points.map(pt => ({ x: pt.x, y: pt.y })));
  const n = poly.length;
  const edges = edgesOf(poly);
  if (!(edgeIndex >= 0 && edgeIndex < n)) return { ok: false, reason: 'Ребро не найдено.' };
  const target = Number(newLength);
  if (!Number.isFinite(target) || target <= 0) return { ok: false, reason: 'Длина должна быть положительным числом.' };
  const edge = edges[edgeIndex];
  const delta = target - edge.length;
  if (Math.abs(delta) < 0.01) return { ok: true, points: poly, unchanged: true };

  const uk = edge.dir;
  // Линию k−1 нельзя двигать, если она параллельна своей соседке k−2 (вершина между
  // ними исчезнет) или самому ребру k (вырожденный стык). Тогда вся прибавка уходит
  // на противоположную сторону.
  const movable = j => {
    const uj = edges[(j + n) % n].dir;
    const uPrev = edges[(j - 1 + n) % n].dir;
    const uNext = edges[(j + 1) % n].dir;
    return Math.abs(cross(uj, uPrev)) > EPS && Math.abs(cross(uj, uNext)) > EPS;
  };
  const canStart = movable(edgeIndex - 1);
  const canEnd = movable(edgeIndex + 1);
  if (!canStart && !canEnd) {
    return { ok: false, reason: 'С обеих сторон ребра коллинеарные участки — тянуть некуда. Добавьте вершину или подвиньте соседние рёбра вручную.' };
  }
  const tStart = canStart ? (canEnd ? delta / 2 : delta) : 0;
  const tEnd = delta - tStart;
  const newStart = add(edge.a, mul(uk, -tStart));
  const newEnd = add(edge.b, mul(uk, tEnd));

  // Прямые рёбер: { точка, направление }. Меняются только k−1, k, k+1.
  const lines = edges.map(e => ({ p: e.a, d: e.dir }));
  lines[(edgeIndex - 1 + n) % n] = { p: newStart, d: edges[(edgeIndex - 1 + n) % n].dir };
  lines[edgeIndex] = { p: newStart, d: uk };
  lines[(edgeIndex + 1) % n] = { p: newEnd, d: edges[(edgeIndex + 1) % n].dir };

  const out = [];
  for (let i = 0; i < n; i++) {
    if (i === edgeIndex) { out.push(newStart); continue; }
    if (i === (edgeIndex + 1) % n) { out.push(newEnd); continue; }
    const prev = lines[(i - 1 + n) % n], cur = lines[i];
    const hit = lineIntersect(prev.p, prev.d, cur.p, cur.d);
    // Параллельные смежные прямые здесь не встречаются (проверены movable), но на всякий
    // случай остаёмся на текущей прямой, а не ломаем полигон.
    out.push(hit ? hit.point : cur.p);
  }

  if (Math.abs(signedArea(out)) < EPS) return { ok: false, reason: 'Контур вырождается в линию.' };
  if (selfIntersects(out)) return { ok: false, reason: 'Такая правка ломает контур (самопересечение). Уменьшите длину или подвиньте вершины.' };
  if (edgesOf(out).some(e => e.length < MIN_EDGE)) return { ok: false, reason: 'Какое-то ребро сжимается почти в ноль — уменьшите правку.' };
  return { ok: true, points: out };
}

// ── Ремап зависимых данных при структурных правках ─────────────────────────────
// Вершины: радиусы { i: R } и пары [[a, b]]. Рёбра: frontEdges/openEdges (списки),
// двери {edge, start, end}, перегородки {edge, offset}, полки {edge, heights}.

function emptyContour() {
  return { countertop: {}, frontEdges: [], openEdges: [], doors: [], partitions: [], shelves: [] };
}

// Удаление вершины i: рёбра i−1 и i сливаются (выживает i−1), остальные сдвигаются.
export function deleteVertex(contour, index) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const n = src.points.length;
  if (!(n > 3)) return { ok: false, reason: 'Контур не может стать короче трёх вершин.' };
  if (!(index >= 0 && index < n)) return { ok: false, reason: 'Вершина не найдена.' };
  const dropped = index;                      // ребро i исчезает
  const mapEdge = j => j === dropped ? null : (j < dropped ? j : j - 1);

  src.points.splice(index, 1);

  const radii = {};
  for (const [key, R] of Object.entries(src.countertop.radii ?? {})) {
    const j = Number(key);
    if (j === index) continue;
    radii[j < index ? j : j - 1] = R;
  }
  src.countertop.radii = radii;

  // Правки углов столешницы переезжают вместе с вершинами; правка удаляемой вершины исчезает.
  const corners = {};
  for (const [key, edit] of Object.entries(src.countertop.corners ?? {})) {
    const j = Number(key);
    if (j === index) continue;
    corners[j < index ? j : j - 1] = edit;
  }
  src.countertop.corners = corners;

  // Пара, содержавшая удалённую вершину, распадается; остальные сдвигаются целиком.
  src.countertop.pairs = (src.countertop.pairs ?? [])
    .filter(pair => !pair.some(j => Number(j) === index))
    .map(pair => pair.map(j => (j < index ? j : j - 1)));

  remapEdgeOverhangs(src.countertop,mapEdge);
  const remapEdgeList = list => (list ?? []).map(mapEdge).filter(j => j !== null);
  src.frontEdges = remapEdgeList(src.frontEdges);
  src.openEdges = remapEdgeList(src.openEdges);
  src.backWallEdges = remapEdgeList(src.backWallEdges);
  if(src.bevelBackEdges)src.bevelBackEdges=remapEdgeList(src.bevelBackEdges);
  if(src.backWallMounts){const mounts={};for(const [j,m] of Object.entries(src.backWallMounts)){const m2=mapEdge(Number(j));if(m2!==null&&m2!==undefined)mounts[m2]=m;}src.backWallMounts=mounts;}
  if(src.backWallChamfers)src.backWallChamfers=src.backWallChamfers.filter(j=>j!==index).map(j=>j<index?j:j-1);
  if(src.backWallOrder)src.backWallOrder=remapEdgeList(src.backWallOrder);
  if (src.edgeRoles) {
    const roles = {};
    for (const [j, role] of Object.entries(src.edgeRoles)) { const m = mapEdge(Number(j)); if (m !== null) roles[m] = role; }
    src.edgeRoles = roles;
  }
  src.doors = (src.doors ?? []).filter(d => mapEdge(d.edge) !== null).map(d => ({ ...d, edge: mapEdge(d.edge) }));
  src.partitions = (src.partitions ?? []).filter(q => mapEdge(q.edge) !== null).map(q => ({ ...q, edge: mapEdge(q.edge) }));
  // Зона полок живёт в промежутке [s0, s1] своего ребра; при схлопывании ребра
  // (удаление вершины) зона переезжает на ребро-наследник и сохраняет промежуток.
  src.shelves = (src.shelves ?? []).filter(z => mapEdge(z.edge) !== null).map(z => ({ ...z, edge: mapEdge(z.edge) }));
  return { ok: true, contour: src };
}

// Вставка вершины на ребро k в точке s (мм от начала ребра): ребро k делится на k и k+1.
export function insertVertexOnEdge(contour, edgeIndex, s) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const n = src.points.length;
  src.points = ensureCCW(src.points.map(pt => ({ ...pt })));
  const edges = edgesOf(src.points);
  if (!(edgeIndex >= 0 && edgeIndex < n)) return { ok: false, reason: 'Ребро не найдено.' };
  const edge = edges[edgeIndex];
  const pos = Math.min(Math.max(Number(s), 50), edge.length - 50);
  if (!(edge.length > 100)) return { ok: false, reason: 'Ребро короче 100 мм — вершину вставить некуда.' };
  const w = add(edge.a, mul(edge.dir, pos));

  src.points.splice(edgeIndex + 1, 0, w);

  const mapVertex = j => (j <= edgeIndex ? j : j + 1);
  const radii = {};
  for (const [key, R] of Object.entries(src.countertop.radii ?? {})) radii[mapVertex(Number(key))] = R;
  src.countertop.radii = radii;
  // Правки углов столешницы просто переезжают: разбиваемая вершина не может нести
  // правку — она посередине ребра, а правки живут только в углах.
  const corners = {};
  for (const [key, edit] of Object.entries(src.countertop.corners ?? {})) corners[mapVertex(Number(key))] = edit;
  src.countertop.corners = corners;
  // Пара, лежавшая на разбиваемом ребре (вершины k и k+1), теряет диагональ — снимаем её.
  src.countertop.pairs = (src.countertop.pairs ?? [])
    .map(pair => pair.map(mapVertex))
    .filter(pair => !(pair[0] === edgeIndex && pair[1] === edgeIndex + 2));

  const mapEdge = j => (j < edgeIndex ? j : j === edgeIndex ? j : j + 1);
  remapEdgeOverhangs(src.countertop,mapEdge,{from:edgeIndex,to:edgeIndex+1});
  const shiftDoor = d => {
    if (d.edge !== edgeIndex) return [{ ...d, edge: mapEdge(d.edge) }];
    if (d.end <= pos) return [{ ...d }];                       // целиком в первой половине
    if (d.start >= pos) return [{ ...d, edge: edgeIndex + 1, start: d.start - pos, end: d.end - pos }];
    return [];                                                  // дверь пересекает место разреза
  };
  const shiftPartition = q => {
    if (q.edge !== edgeIndex) return [{ ...q, edge: mapEdge(q.edge) }];
    if (q.offset <= pos - 1) return [{ ...q }];
    return [{ ...q, edge: edgeIndex + 1, offset: q.offset - pos }];
  };
  src.doors = (src.doors ?? []).flatMap(shiftDoor);
  src.partitions = (src.partitions ?? []).flatMap(shiftPartition);
  // Зоны полок при разрезе ребра ведут себя как двери: целиком в первой/второй половине
  // переезжают целиком, пересекающие место разреза — на две зоны (по одной на промежуток).
  const shiftShelf = z => {
    if (z.edge !== edgeIndex) return [{ ...z, edge: mapEdge(z.edge) }];
    const z0 = Number.isFinite(z.s0) ? z.s0 : 0;
    const z1 = Number.isFinite(z.s1) ? z.s1 : edge.length;
    if (z1 <= pos) return [{ ...z, s0: z0, s1: z1 }];
    if (z0 >= pos) return [{ ...z, edge: edgeIndex + 1, s0: z0 - pos, s1: z1 - pos }];
    return [{ ...z, s0: z0, s1: pos }, { ...z, edge: edgeIndex + 1, s0: 0, s1: z1 - pos }];
  };
  src.shelves = (src.shelves ?? []).flatMap(shiftShelf);
  // Свойство ребра «фронтальное/открытое» наследуют обе половины.
  const inherit = list => {
    const out = new Set((list ?? []).map(mapEdge));
    if (out.has(edgeIndex)) out.add(edgeIndex + 1);
    return [...out].sort((a, b) => a - b);
  };
  src.frontEdges = inherit(src.frontEdges);
  src.openEdges = inherit(src.openEdges);
  src.backWallEdges = inherit(src.backWallEdges);
  if(src.bevelBackEdges)src.bevelBackEdges=inherit(src.bevelBackEdges);
  if(src.backWallMounts){const mounts={};for(const [j,m] of Object.entries(src.backWallMounts)){const e=mapEdge(Number(j));mounts[e]=m;if(Number(j)===edgeIndex)mounts[edgeIndex+1]=m;}src.backWallMounts=mounts;}
  if(src.backWallChamfers)src.backWallChamfers=src.backWallChamfers.map(j=>j>edgeIndex?j+1:j);
  if(src.backWallOrder)src.backWallOrder=src.backWallOrder.flatMap(j=>Number(j)===edgeIndex?[edgeIndex,edgeIndex+1]:[mapEdge(j)]);
  if (src.edgeRoles) {
    const roles = { ...src.edgeRoles };
    const mapped = {};
    for (const [j, role] of Object.entries(roles)) mapped[mapEdge(Number(j))] = role;
    if (roles[edgeIndex] !== undefined) mapped[edgeIndex + 1] = roles[edgeIndex];
    src.edgeRoles = mapped;
  }
  return { ok: true, contour: src };
}

// ── Пары вершин «как один» ─────────────────────────────────────────────────────
// Информация о паре соседних вершин (a, a+1): полярность и допустимые радиусы.
// Вогнутая пара (скос через внутренний угол) — галтель: радиус свободный от минимума.
// Выпуклая (скос наружного угла) — радиус закреплён геометрией скоса.
export function pairInfo(points, a) {
  const poly = ensureCCW(points.map(pt => ({ ...pt })));
  const n = poly.length;
  const b = (a + 1) % n;
  const prev = poly[(a - 1 + n) % n], A = poly[a], B = poly[b], next = poly[(b + 1) % n];
  const d1 = norm(sub(A, prev)), d2 = norm(sub(next, B));
  const convex = isConvexVertex(poly, a);
  // Закреплённый радиус: сопряжение касается строго в вершинах пары (см. pairRadiusOf).
  const pinned = pairRadiusOf(poly, a);
  // Катеты скоса: расстояния от «исчезнувшего» угла до вершин пары.
  const corner = lineIntersect(prev, norm(sub(A, prev)), B, norm(sub(next, B)));
  const legA = corner ? Math.hypot(A.x - corner.point.x, A.y - corner.point.y) : NaN;
  const legB = corner ? Math.hypot(B.x - corner.point.x, B.y - corner.point.y) : NaN;
  return { a, b, convex, pinnedR: pinned, minR: convex ? pinned : minPairRadius(points, a), legA, legB };
}

// Минимальный радиус пары, при котором дуга строится и покрывает диагональ (для
// вогнутой пары это ≈ 1.707 × катета — правило ТЗ 4.3). Бисекция по той же проверке,
// что в движке.
export function minPairRadius(points, a) {
  const poly = ensureCCW(points.map(pt => ({ ...pt })));
  const n = poly.length;
  const b = (a + 1) % n;
  const A = poly[a], B = poly[b];
  const convex = isConvexVertex(poly, a);
  const covered = R => {
    const arc = roundVertexGroup(poly, a, b, R);
    if (!arc) return false;
    const dist = pt => Math.hypot(pt.x - arc.center.x, pt.y - arc.center.y);
    const pts = [A, B, { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }];
    return pts.every(pt => convex ? dist(pt) <= arc.radius + 0.05 : dist(pt) >= arc.radius - 0.05);
  };
  let lo = 1, hi = 1;
  for (let k = 0; k < 80; k++) {
    hi *= 1.5;
    if (covered(hi)) break;
  }
  if (!covered(hi)) return NaN;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (covered(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

// Подгонка скоса пары под желаемый радиус: вершины пары съезжают по своим рёбрам так,
// чтобы катеты от угла стали равны R / tan(φ/2) (φ — угол между линиями смежных рёбер).
// Для выпуклой пары это единственный способ получить произвольный радиус, для вогнутой —
// необязательная операция.
export function fitPairToRadius(contour, a, R) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  const n = poly.length;
  const b = (a + 1) % n;
  const prev = poly[(a - 1 + n) % n], A = poly[a], B = poly[b], next = poly[(b + 1) % n];
  const d1 = norm(sub(A, prev)), d2 = norm(sub(next, B));
  const phi = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(d1, d2)))));
  if (phi < 0.05) return { ok: false, reason: 'Смежные рёбра пары почти параллельны — подгонять скос некуда.' };
  const leg = R / Math.tan(phi / 2);
  const corner = lineIntersect(prev, d1, B, d2);
  if (!corner) return { ok: false, reason: 'Смежные рёбра пары параллельны — угол не найден.' };
  const toA = norm(sub(A, corner.point)), toB = norm(sub(B, corner.point));
  const prevLen = Math.hypot(prev.x - corner.point.x, prev.y - corner.point.y);
  const nextLen = Math.hypot(next.x - corner.point.x, next.y - corner.point.y);
  if (!(leg > 1 && leg < prevLen - 1 && leg < nextLen - 1)) {
    return { ok: false, reason: `Скос ${Math.round(leg)} мм не помещается на смежных рёбрах (свободно по ${Math.round(Math.min(prevLen, nextLen))} мм).` };
  }
  poly[a] = add(corner.point, mul(toA, leg));
  poly[b] = add(corner.point, mul(toB, leg));
  src.points = poly;
  return { ok: true, contour: src };
}

// ── Двери: разметка диапазонов на рёбрах (этап 3) ─────────────────────────────
// Дверь = { edge, start, end, hinge: 'left'|'right' }. Редактор держит минимум
// по разметке и не даёт дверям наезжать друг на друга; финальные проверки
// (зазоры doorInsetGap, minDoorWidth из правил шаблона) делает движок.
export const DOOR_MIN = 100;      // минимальный участок разметки двери, мм
export const DOOR_DEFAULT = 400;  // ширина новой двери по клику, мм

const round1 = v => Math.round(v * 10) / 10;

export function doorsOnEdge(contour, edgeIndex) {
  return (contour?.doors ?? [])
    .map((d, index) => ({ ...d, index }))
    .filter(d => Number(d.edge) === edgeIndex)
    .sort((a, b) => a.start - b.start);
}

// ── Перегородки как границы для дверей ────────────────────────────────────────
// Перегородка — панель толщиной T, стоящая перпендикулярно ребру. Вдоль ребра она
// занимает отрезок [offset − T/2, offset + T/2] («грань» перегородки). Полотно двери
// не должно заходить за грань: промежуток между стенкой и перегородкой считается
// со своими зазорами, как промежуток между двумя стенками.
export function partitionFacesOnEdge(contour, edgeIndex, thickness = 16) {
  return (contour?.partitions ?? [])
    .map((q, index) => ({ q, index }))
    .filter(({ q }) => Number(q.edge) === Number(edgeIndex))
    .map(({ q, index }) => ({ index, offset: q.offset, min: q.offset - thickness / 2, max: q.offset + thickness / 2 }))
    .sort((a, b) => a.offset - b.offset);
}

// Зоны ребра для отрисовки и проверки: дверь / неподвижная панель.
// Перекрытия существующих дверей сжимаются к первой (движок уже отловил бы их ошибкой).
export function doorZones(contour, edgeIndex, points) {
  const poly = ensureCCW((points ?? contour?.points ?? []).map(pt => ({ ...pt })));
  const edge = edgesOf(poly)[edgeIndex];
  if (!edge) return [];
  const zones = [];
  let cursor = 0;
  for (const d of doorsOnEdge(contour, edgeIndex)) {
    if (d.start - cursor > EPS) zones.push({ s0: round1(cursor), s1: round1(d.start), door: false });
    zones.push({ s0: round1(Math.max(d.start, cursor)), s1: round1(Math.max(d.end, cursor)), door: true, doorIndex: d.index });
    cursor = Math.max(cursor, d.end);
  }
  if (edge.length - cursor > EPS) zones.push({ s0: round1(cursor), s1: round1(edge.length), door: false });
  return zones;
}

// Новая дверь по клику: центр в s, ширина width. Ужимается к месту: не выходит за
// ребро, прижимается к краю соседней двери, если клик пришёлся на занятую зону, и
// не заходит за грань перегородки (дверь живёт в своём промежутке, как между стенками).
export function placeDoor(contour, edgeIndex, centerS, width = DOOR_DEFAULT, thickness = 16) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const edges = edgesOf(ensureCCW(src.points.map(pt => ({ ...pt }))));
  const edge = edges[edgeIndex];
  if (!edge) return { ok: false, reason: 'Ребро не найдено.' };
  if ((src.openEdges ?? []).includes(edgeIndex)) {
    return { ok: false, reason: 'Ребро помечено открытым — дверей и панелей там нет.' };
  }
  const w = Math.max(DOOR_MIN, Number(width) || DOOR_DEFAULT);
  let s0 = Number(centerS) - w / 2, s1 = Number(centerS) + w / 2;
  s0 = Math.max(0, s0); s1 = Math.min(edge.length, s1);
  if (s1 - s0 < DOOR_MIN - EPS) {
    return { ok: false, reason: `Свободного места на ребре ${edgeIndex + 1} не хватает даже на минимальную дверь (${DOOR_MIN} мм).` };
  }
  for (const o of doorsOnEdge(src, edgeIndex)) {
    if (s0 < o.end - EPS && s1 > o.start + EPS) {
      const click = Number(centerS);
      if (click < (o.start + o.end) / 2) s1 = o.start; else s0 = o.end;
    }
  }
  for (const f of partitionFacesOnEdge(src, edgeIndex, thickness)) {
    if (s0 < f.max - EPS && s1 > f.min + EPS) {
      const click = Number(centerS);
      if (click < (f.min + f.max) / 2) s1 = f.min; else s0 = f.max;
    }
  }
  if (s1 - s0 < DOOR_MIN - EPS) {
    return { ok: false, reason: `Между соседними дверями и гранями перегородок нет свободного участка шириной ${DOOR_MIN} мм. Сдвиньте или удалите мешающее.` };
  }
  const door={ edge: edgeIndex, start: round1(s0), end: round1(s1), hinge: 'left',anchors:{} };
  for(const side of ['start','end']){const a=matchingFrontAnchor(src,edgeIndex,door[side],thickness);if(a)door.anchors[side]=Object.fromEntries(Object.entries(a).filter(([key])=>!['s','center','half'].includes(key)));}
  if(!Object.keys(door.anchors).length)delete door.anchors;
  src.doors.push(door);
  return { ok: true, contour: src, index: src.doors.length - 1 };
}

// Соседи двери по её ребру: ближайший конец слева и ближайшее начало справа.
// Грани перегородок — такие же границы: дверь не пересекает перегородку.
function doorNeighbors(src, doorIndex, thickness = 16) {
  const d = src.doors[doorIndex];
  const others = doorsOnEdge(src, d.edge).filter(o => o.index !== doorIndex);
  let prevEnd = 0, nextStart = Infinity;
  for (const o of others) {
    if (o.end <= d.start + EPS) prevEnd = Math.max(prevEnd, o.end);
    if (o.start >= d.end - EPS) nextStart = Math.min(nextStart, o.start);
  }
  for (const f of partitionFacesOnEdge(src, d.edge, thickness)) {
    if (f.max <= d.start + EPS) prevEnd = Math.max(prevEnd, f.max);
    if (f.min >= d.end - EPS) nextStart = Math.min(nextStart, f.min);
  }
  return { prevEnd, nextStart };
}

function edgeOfDoor(src, doorIndex) {
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  return edgesOf(poly)[src.doors[doorIndex]?.edge];
}

// Тяга границы двери: start двигается вправо, end влево, в пределах ребра,
// соседних дверей, граней перегородок и минимальной ширины.
export function resizeDoor(contour, doorIndex, side, value, thickness = 16, snapDistance = 0) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const d = src.doors?.[doorIndex];
  if (!d) return { ok: false, reason: 'Дверь не найдена.' };
  const edge = edgeOfDoor(src, doorIndex);
  if (!edge) return { ok: false, reason: 'Ребро двери не найдено.' };
  const minimum=d.kind==='fixed'?10:DOOR_MIN;
  const v = Number(value);
  if (!Number.isFinite(v)) return { ok: false, reason: 'Некорректное значение.' };
  const { prevEnd, nextStart } = doorNeighbors(src, doorIndex, thickness);
  if(d.anchors)delete d.anchors[side];
  if (side === 'start') {
    d.start = round1(Math.min(Math.max(Math.abs(v-prevEnd)<=snapDistance ? prevEnd : v, prevEnd), d.end - minimum));
  } else if (side === 'end') {
    const limit = Number.isFinite(nextStart) ? nextStart : edge.length;
    d.end = round1(Math.max(Math.min(Math.abs(v-limit)<=snapDistance ? limit : v, limit), d.start + minimum));
  } else {
    return { ok: false, reason: 'Граница двери — «start» или «end».' };
  }
  return { ok: true, contour: src };
}

// Перенос двери целиком (тяга за полотно): ширина сохраняется, дверь остаётся
// в пределах ребра между соседями и гранями перегородок.
export function moveDoor(contour, doorIndex, newStart, thickness = 16, snapDistance = 0) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const d = src.doors?.[doorIndex];
  if (!d) return { ok: false, reason: 'Дверь не найдена.' };
  const edge = edgeOfDoor(src, doorIndex);
  if (!edge) return { ok: false, reason: 'Ребро двери не найдено.' };
  const width = d.end - d.start;
  delete d.anchors;
  const { prevEnd, nextStart } = doorNeighbors(src, doorIndex, thickness);
  let s0 = Number(newStart);
  if (!Number.isFinite(s0)) return { ok: false, reason: 'Некорректное значение.' };
  s0 = Math.min(Math.max(s0, prevEnd), edge.length - width);
  if (Number.isFinite(nextStart)) s0 = Math.min(s0, nextStart - width);
  const upper=Math.min(edge.length,Number.isFinite(nextStart)?nextStart:edge.length)-width;
  if(Math.abs(s0-prevEnd)<=snapDistance)s0=prevEnd;
  else if(Math.abs(s0-upper)<=snapDistance)s0=upper;
  d.start = round1(Math.max(s0, 0));
  d.end = round1(d.start + width);
  return { ok: true, contour: src };
}

export function removeDoor(contour, doorIndex) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  if (!src.doors?.[doorIndex]) return { ok: false, reason: 'Дверь не найдена.' };
  src.doors.splice(doorIndex, 1);
  return { ok: true, contour: src };
}

export function setDoorHinge(contour, doorIndex, hinge) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const d = src.doors?.[doorIndex];
  if (!d) return { ok: false, reason: 'Дверь не найдена.' };
  d.hinge = hinge === 'right' ? 'right' : 'left';
  return { ok: true, contour: src };
}

// ── Перегородки: позиция, перенос, установка кликом ───────────────────────────
// Запретные позиции для ЦЕНТРА перегородки на ребре: диапазоны дверей (с запасом на
// толщину перегородки) и соседние перегородки (грани не слипаются).
function partitionForbidden(src, edgeIndex, thickness, skipIndex = -1) {
  const zones = [];
  for (const d of doorsOnEdge(src, edgeIndex)) {if(Object.values(d.anchors??{}).some(a=>a.type==='partition'&&a.partition===skipIndex))continue;zones.push([d.start - thickness / 2, d.end + thickness / 2]);}
  for (const f of partitionFacesOnEdge(src, edgeIndex, thickness)) {
    if (f.index === skipIndex) continue;
    zones.push([f.min - thickness / 2 - 1, f.max + thickness / 2 + 1]);
  }
  return zones;
}

// Перенос перегородки: offset двигается вдоль ребра, но не въезжает в двери
// и не слипается с соседними перегородками. Если свободного места нет — отказ.
export function movePartition(contour, partIndex, newOffset, thickness = 16) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const q = src.partitions?.[partIndex];
  if (!q) return { ok: false, reason: 'Перегородка не найдена.' };
  const edges = edgesOf(ensureCCW(src.points.map(pt => ({ ...pt }))));
  const edge = edges[q.edge];
  if (!edge) return { ok: false, reason: 'Ребро перегородки не найдено.' };
  let off = Number(newOffset);
  if (!Number.isFinite(off)) return { ok: false, reason: 'Некорректное значение.' };
  off = Math.min(Math.max(off, 1), edge.length - 1);
  const zones = partitionForbidden(src, q.edge, thickness, partIndex);
  const original = off;
  for (let k = 0; k < zones.length + 2; k++) {
    const hit = zones.find(([a, b]) => off > a - EPS && off < b + EPS);
    if (!hit) break;
    // Прижимаем к ближайшей границе запретной зоны; после сдвига проверяем снова.
    off = Math.abs(off - hit[0]) < Math.abs(hit[1] - off) ? hit[0] - EPS : hit[1] + EPS;
    off = Math.min(Math.max(off, 1), edge.length - 1);
  }
  const blocked = zones.find(([a, b]) => off > a - EPS && off < b + EPS);
  if (blocked) return { ok: false, reason: 'Перегородке не хватает места: мешают двери или другие перегородки на этом ребре.' };
  q.offset = round1(Math.max(1, off));
  src.doors=resolveFronts(src,thickness);
  return { ok: true, contour: src, offset: q.offset, clamped: Math.abs(q.offset - original) > 0.05 };
}

// Установка перегородки кликом: та же логика границ, что у переноса.
export function placePartition(contour, edgeIndex, offset, thickness = 16) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const edges = edgesOf(ensureCCW(src.points.map(pt => ({ ...pt }))));
  const edge = edges[edgeIndex];
  if (!edge) return { ok: false, reason: 'Ребро не найдено.' };
  if ((src.openEdges ?? []).includes(edgeIndex)) {
    return { ok: false, reason: 'Ребро помечено открытым — перегородку ставить некуда.' };
  }
  src.partitions ??= [];
  src.partitions.push({ edge: edgeIndex, offset: Math.max(1, Math.round(Number(offset) || 1)) });
  const res = movePartition(src, src.partitions.length - 1, offset, thickness);
  if (!res.ok) { src.partitions.pop(); return res; }
  return { ok: true, contour: res.contour, index: src.partitions.length - 1, clamped: res.clamped };
}

// Удаление перегородки: соседние данные (двери, полки) не зависят от её индекса.
export function removePartition(contour, partIndex) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  if (!src.partitions?.[partIndex]) return { ok: false, reason: 'Перегородка не найдена.' };
  src.partitions.splice(partIndex, 1);
  for(const zone of src.shelves??[])if(zone.pickSides)zone.pickSides=zone.pickSides
    .filter(ref=>ref.index!==partIndex).map(ref=>({...ref,index:ref.index>partIndex?ref.index-1:ref.index}));
  for(const d of src.doors??[])for(const side of ['start','end']){const a=d.anchors?.[side];if(a?.type==='partition'){if(a.partition===partIndex)delete d.anchors[side];else if(a.partition>partIndex)a.partition--;}}
  return { ok: true, contour: src };
}

// Свободные промежутки вокруг перегородки — для кругляшей «дверь в промежуток».
// Два диапазона на СВОЁМ ребре (слева и справа от грани перегородки) и два на
// противоположной стенке, куда перегородка упирается. Границы — края ребра,
// диапазоны дверей и грани других перегородок.
function freeRangesBeside(src, edgeIndex, pos, thickness) {
  const edges = edgesOf(ensureCCW(src.points.map(pt => ({ ...pt }))));
  const edge = edges[edgeIndex];
  if (!edge) return [];
  let lo = 0, hi = edge.length;
  for (const d of doorsOnEdge(src, edgeIndex)) {
    if (d.end <= pos + EPS) lo = Math.max(lo, d.end);
    else if (d.start >= pos - EPS) hi = Math.min(hi, d.start);
    else return []; // позиция внутри двери — промежутков нет
  }
  for (const f of partitionFacesOnEdge(src, edgeIndex, thickness)) {
    if (f.max <= pos + EPS) lo = Math.max(lo, f.max);
    else if (f.min >= pos - EPS) hi = Math.min(hi, f.min);
    else if (f.index !== undefined && Math.abs(f.offset - pos) < thickness / 2 + EPS) { /* своя грань */ }
    else return [];
  }
  return [[lo, pos - thickness / 2], [pos + thickness / 2, hi]].filter(([a, b]) => b - a > EPS);
}

export function partitionGapRanges(contour, partIndex, thickness = 16) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const q = src.partitions?.[partIndex];
  if (!q) return [];
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  const edges = edgesOf(poly);
  const edge = edges[q.edge];
  if (!edge) return [];
  const out = freeRangesBeside(src, q.edge, q.offset, thickness)
    .map(([s0, s1]) => ({ edge: q.edge, s0, s1, side: 'near', pos: q.offset }));
  // Точка, где перегородка упирается в противоположную стенку.
  const start = { x: edge.a.x + edge.dir.x * q.offset, y: edge.a.y + edge.dir.y * q.offset };
  let best = Infinity, bestEdge = -1;
  for (let i = 0; i < poly.length; i++) {
    if (i === q.edge) continue;
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x, ey = b.y - a.y;
    const D = edge.inward.x * ey - edge.inward.y * ex;
    if (Math.abs(D) < 1e-9) continue;
    const wx = a.x - start.x, wy = a.y - start.y;
    const t = (wx * ey - ex * wy) / D;
    const u = (edge.inward.y * wx - edge.inward.x * wy) / D;
    if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) { best = t; bestEdge = i; }
  }
  if (bestEdge >= 0 && Number.isFinite(best)) {
    const fe = edges[bestEdge];
    const px = start.x + edge.inward.x * best, py = start.y + edge.inward.y * best;
    const s = (px - fe.a.x) * fe.dir.x + (py - fe.a.y) * fe.dir.y;
    for (const [s0, s1] of freeRangesBeside(src, bestEdge, s, thickness)) {
      out.push({ edge: bestEdge, s0, s1, side: 'far', pos: s });
    }
  }
  return out;
}

// ── Зоны полок: промежутки вдоль ребра между границами корпуса ─────────────────
// Полка живёт в ОДНОМ промежутке (секции) ребра: между боковинами, гранями
// перегородок на этом ребре и точками, куда упираются перегородки с других рёбер.
// У границы-перегородки полка впритык (к её грани), у боковины — с отступом на её
// толщину (и ещё на shelfGap, если полка съёмная — правило отступа R-017).
export function shelfSpans(contour, edgeIndex, points, thickness = 16, shelfGap = 0) {
  const poly = ensureCCW((points ?? contour?.points ?? []).map(pt => ({ ...pt })));
  const edges = edgesOf(poly);
  const edge = edges[edgeIndex];
  if (!edge) return [];
  const T = Math.max(1, Number(thickness) || 16);
  // Границы-«стенки» на концах ребра: смежное ребро несёт панель — её толщина
  // вычитается из промежутка; проём/открытое ребро границы не даёт.
  const sideInset = (adjIndex) => {
    const adj = (adjIndex + edges.length) % edges.length;
    const c = contour ?? {};
    if ((c.openEdges ?? []).includes(adj)) return 0;
    // Панель смежного ребра стоит вдоль него с толщиной T — на нашем ребре она занимает T.
    // Проём (фасад без панелей) отметается по данным самого ребра — здесь считаем по
    // наличию закрывающей панели: роль ребра задаётся ролями/фасадом/открытым.
    const role = edgeRoleOf(c, adj);
    if (role === 'open' || role === 'back' || (role === 'front' && !c.frontPanels)) return 0;
    return T;
  };
  const marks = [
    { s: sideInset(edgeIndex - 1) + (shelfGap || 0), kind: 'wall' },
    { s: edge.length - sideInset(edgeIndex + 1) - (shelfGap || 0), kind: 'wall' }
  ];
  for (const f of partitionFacesOnEdge(contour, edgeIndex, T)) {
    marks.push({ s: f.min - shelfGap, kind: `p${f.index}` });
    marks.push({ s: f.max + shelfGap, kind: `p${f.index}` });
  }
  // Перегородки с других рёбер, упирающиеся в наше ребро: на месте касания они
  // занимают вдоль ребра свой отрезок толщины T.
  const startOf = q => {
    const e = edges[q.edge];
    if (!e) return null;
    const p0 = { x: e.a.x + e.dir.x * q.offset, y: e.a.y + e.dir.y * q.offset };
    // Луч вглубь от перегородки — та же геометрия, что у gapHandles: касание с нашим ребром.
    let best = Infinity, bestEdge = -1;
    for (let i = 0; i < poly.length; i++) {
      if (i === q.edge) continue;
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ex = b.x - a.x, ey = b.y - a.y;
      const D = e.inward.x * ey - e.inward.y * ex;
      if (Math.abs(D) < 1e-9) continue;
      const wx = a.x - p0.x, wy = a.y - p0.y;
      const t = (wx * ey - ex * wy) / D;
      const u = (e.inward.y * wx - e.inward.x * wy) / D;
      if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) { best = t; bestEdge = i; }
    }
    if (bestEdge !== edgeIndex || !Number.isFinite(best)) return null;
    const px = p0.x + e.inward.x * best, py = p0.y + e.inward.y * best;
    return (px - edge.a.x) * edge.dir.x + (py - edge.a.y) * edge.dir.y;
  };
  for (const [qi,q] of (contour?.partitions ?? []).entries()) {
    if (Number(q.edge) === edgeIndex) continue;
    const s = startOf(q);
    if (s === null) continue;
    marks.push({ s: s - T / 2 - shelfGap, kind: `p${qi}` });
    marks.push({ s: s + T / 2 + shelfGap, kind: `p${qi}` });
  }
  const sorted = marks.filter(m => Number.isFinite(m.s)).sort((a, b) => a.s - b.s);
  const spans = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (a.kind === b.kind && a.kind !== 'wall') continue;
    if (b.s - a.s > 1) spans.push({ s0: round1(a.s), s1: round1(b.s) });
  }
  return spans;
}

// Роль ребра в корпусе: 'side' | 'front' | 'back' | 'open'. Явная роль (edgeRoles)
// перевешивает; иначе — старые списки frontEdges/openEdges.
export function edgeRoleOf(contour, edgeIndex) {
  if((contour?.bevelBackEdges??[]).includes(edgeIndex))return 'back';
  const role = contour?.edgeRoles?.[edgeIndex] ?? contour?.edgeRoles?.[String(edgeIndex)];
  if (role) return role;
  if ((contour?.openEdges ?? []).includes(edgeIndex)) return 'open';
  if ((contour?.frontEdges ?? []).includes(edgeIndex)) return 'front';
  return null; // авто-классификация — за движком
}

// Установка полки кликом по половине корпуса (секции): s — место клика на ребре.
// Клик выбирает промежуток; полка добавляется в эту секцию (или следующая высота
// в уже существующей зоне).
export function placeShelfZone(contour, edgeIndex, s, thickness = 16, shelfGap = 0) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  const edge = edgesOf(poly)[edgeIndex];
  if (!edge) return { ok: false, reason: 'Ребро не найдено.' };
  if ((src.openEdges ?? []).includes(edgeIndex)) {
    return { ok: false, reason: 'Ребро помечено открытым — полки там видны снаружи, выберите другую секцию.' };
  }
  const spans = shelfSpans(src, edgeIndex, poly, thickness, shelfGap);
  if (!spans.length) return { ok: false, reason: 'На этом ребре нет свободного промежутка под полку.' };
  const click = Number(s);
  let span = spans.find(sp => click >= sp.s0 - 0.5 && click <= sp.s1 + 0.5);
  if (!span) {
    // Клик мимо промежутка (по границе) — берём ближайший.
    let bestD = Infinity;
    for (const sp of spans) {
      const d = click < sp.s0 ? sp.s0 - click : click > sp.s1 ? click - sp.s1 : 0;
      if (d < bestD) { bestD = d; span = sp; }
    }
  }
  if (!span || span.s1 - span.s0 < 30) return { ok: false, reason: 'Промежуток секции уже 30 мм — полка туда не встанет.' };
  src.shelves ??= [];
  const zi = src.shelves.findIndex(z => z.edge === edgeIndex
    && Math.abs((Number.isFinite(z.s0) ? z.s0 : -1) - span.s0) < 0.5
    && Math.abs((Number.isFinite(z.s1) ? z.s1 : -1) - span.s1) < 0.5);
  const SHELF_DEFAULT_STEP = 400, SHELF_FIRST = 450;
  if (zi >= 0) {
    const zone = src.shelves[zi];
    const last = Math.max(...(zone.heights ?? []).filter(Number.isFinite), 0);
    zone.heights = [...(zone.heights ?? []), Math.round(last + SHELF_DEFAULT_STEP)];
    return { ok: true, contour: src, index: zi, span, extended: true };
  }
  src.shelves.push({ edge: edgeIndex, s0: span.s0, s1: span.s1, gap: shelfGap, removable:shelfGap>0, sectionFit:true, sectionIndex:spans.indexOf(span), heights: [SHELF_FIRST] });
  return { ok: true, contour: src, index: src.shelves.length - 1, span, extended: false };
}

export function removeShelfZone(contour, zoneIndex) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  if (!(src.shelves ?? [])[zoneIndex]) return { ok: false, reason: 'Зона полок не найдена.' };
  src.shelves.splice(zoneIndex, 1);
  return { ok: true, contour: src };
}

// ── Симметричная тяга пары «как один» ─────────────────────────────────────────
// Тяга одной вершины пары двигает ОБЕ симметрично (катеты скоса равны): радиус дуги
// сопряжения полностью определяется расстоянием между вершинами. leg — новый катет
// от «исчезнувшего» угла. Возвращает обновлённый контур и текущий радиус.
export function setPairLegs(contour, a, leg) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  const n = poly.length;
  const b = (a + 1) % n;
  const prev = poly[(a - 1 + n) % n], A = poly[a], B = poly[b], next = poly[(b + 1) % n];
  const d1 = norm(sub(A, prev)), d2 = norm(sub(next, B));
  const corner = lineIntersect(prev, d1, B, d2);
  if (!corner) return { ok: false, reason: 'Смежные рёбра пары параллельны — угол не найден.' };
  const toA = norm(sub(A, corner.point)), toB = norm(sub(B, corner.point));
  const roomA = Math.hypot(prev.x - corner.point.x, prev.y - corner.point.y);
  const roomB = Math.hypot(next.x - corner.point.x, next.y - corner.point.y);
  const want = Number(leg);
  if (!Number.isFinite(want) || want <= 1) return { ok: false, reason: 'Катет скоса должен быть больше нуля.' };
  const clamped = Math.max(2, Math.min(want, roomA - 1, roomB - 1));
  poly[a] = add(corner.point, mul(toA, clamped));
  poly[b] = add(corner.point, mul(toB, clamped));
  src.points = poly;
  // Радиус держим в данных синхронным с геометрией (для бейджа и движка).
  const R = pairRadiusOf(poly, a);
  src.countertop ??= { overhang: 0, radii: {}, pairs: [] };
  src.countertop.radii ??= {};
  if (Number.isFinite(R) && R > 0) {
    src.countertop.radii[a] = Math.round(R * 10) / 10;
    src.countertop.radii[b] = Math.round(R * 10) / 10;
  }
  return { ok: true, contour: src, leg: clamped, radius: R, clamped: Math.abs(clamped - want) > 0.05 };
}

// ── Пресеты контуров ───────────────────────────────────────────────────────────
export const PRESETS = {
  rectangle: (w = 800, d = 450) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }],
  lshape: (w = 900, d = 900, wing = 450) => [
    { x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: wing }, { x: wing, y: wing }, { x: wing, y: d }, { x: 0, y: d }
  ],
  // Угловая с диагональным фасадом через внутренний угол (катеты скоса по leg мм).
  nookDiagonal: (w = 900, d = 900, wing = 450, leg = 150) => [
    { x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: wing },
    { x: wing + leg, y: wing }, { x: wing, y: wing + leg }, { x: wing, y: d }, { x: 0, y: d }
  ]
};

// Роли рёбер пресетов: у обычной тумбы боковины — торцы по ширине, у Г-образной —
// по одной боковине в торцах буквы Г (самые концы, узкие места), длинные рёбра вдоль
// стен — задние, рёбра внутреннего выреза — фронт (двери). Столешница и пол — по
// контуру целиком, боковины стоят только на «торцах».
export function presetRoles(kind) {
  if (kind === 'rectangle') return { 0: 'back', 1: 'side', 2: 'front', 3: 'side' };
  if (kind === 'lshape') return { 0: 'back', 1: 'side', 2: 'front', 3: 'front', 4: 'side', 5: 'back' };
  if (kind === 'nook' || kind === 'nookDiagonal') {
    return { 0: 'back', 1: 'side', 2: 'front', 3: 'front', 4: 'front', 5: 'side', 6: 'back' };
  }
  return {};
}

// ── Предпросмотр столешницы для чертежа ────────────────────────────────────────
// Контур + свес, вершины и пары скруглены своими радиусами. Автоскосы движка здесь не
// рисуются (они производные) — редактор показывает нарисованную геометрию и радиусы.
// Собственные углы столешницы (corners): срезы применяются первыми (меняют индексы),
// затем дуги; cornerHandles несёт позиции ручек для доски (в координатах чертежа).
export function countertopOutline(contour) {
  const poly = ensureCCW((contour.points ?? []).map(pt => ({ ...pt })));
  const values=edgeOverhangsOf(contour);
  let base = values.some(v=>v>0) ? offsetPolygonPerEdge(poly,values.map(v=>-v)) : poly;
  if (!base || Math.abs(signedArea(base)) < EPS) return { poly: base ?? poly, arcs: [], cornerHandles: [] };
  const radii = contour.countertop?.radii ?? {};
  const radiusOf = i => {
    const r = Number(radii[i] ?? radii[String(i)] ?? 0);
    return Number.isFinite(r) && r > 0 ? r : 0;
  };
  const n = poly.length;
  // 1) Срезы углов (по нарисованным индексам, в порядке убывания — индексы не плывут).
  const cutPlan = [];
  for (let i = 0; i < n; i++) {
    const edit = cornerEditOf(contour, i);
    if (edit?.type === 'cut') cutPlan.push({ index: i, source: i, legA: Number(edit.legA), legB: Number(edit.legB) });
  }
  cutPlan.sort((a, b) => b.index - a.index);
  const baseEdges = edgesOf(base);
  const clampCut = cut => {
    const ePrev = baseEdges[(cut.index - 1 + baseEdges.length) % baseEdges.length];
    const eNext = baseEdges[cut.index % baseEdges.length];
    return { ...cut, legA: Math.max(1, Math.min(cut.legA, ePrev.length - 1)), legB: Math.max(1, Math.min(cut.legB, eNext.length - 1)) };
  };
  const cuts = cutPlan.map(clampCut);
  for (const cut of cuts) base = chamferVertexLegs(base, cut.index, cut.legA, cut.legB);
  const shift = c => c + cuts.filter(cut => cut.index < c).length;
  const pairs = contour.countertop?.pairs ?? [];
  const paired = new Set(pairs.flat().map(Number));
  const groups = [];
  const tangent = contour.countertop?.roundingMode === 'tangent';
  for (const pair of pairs) {
    const a = Number(pair[0]);
    const R = radiusOf(a) || radiusOf(Number(pair[1]));
    if (!R) continue; // пара без радиуса — просто данные, дуги нет
    if (cornerEditOf(contour, a) || cornerEditOf(contour, Number(pair[1]))) continue; // угол отдан правке столешницы
    const first = shift(a), last = shift((a + 1) % n);
    groups.push({ first, last, R: tangent ? pairRadiusOf(base, first) : R, source: a, isPair: true });
  }
  for (let i = 0; i < n; i++) {
    if (paired.has(i)) continue;
    const edit = cornerEditOf(contour, i);
    if (edit?.type === 'round') { groups.push({ first: shift(i), last: shift(i), R: Number(edit.radius), source: i, topCorner: true }); continue; }
    if (edit) continue; // срез — прямая кромка, дуги нет
    const R = radiusOf(i);
    if (R) groups.push({ first: shift(i), last: shift(i), R, source: i, isRadius: true });
  }
  const arcs = [];
  const cornerHandles = [];
  const nB = base.length;
  for (const g of groups) {
    const arc = roundVertexGroup(base, g.first, g.last, g.R);
    if (!arc) continue;
    arcs.push({ ...arc, vertex: g.source, length: arcLength(arc) });
    // Ручки скругления столешницы — у ЛЮБОЙ дуги: собственной правки угла, радиуса
    // вершины и пары «как один». Тяга ведётся по геометрии столешницы (со свесом),
    // а не по вершине корпуса: радиус считается от центра дуги/базы, не от корпуса.
    if (g.topCorner || g.isPair || g.isRadius) {
      const beta = innerAngle(base, g.first);
      const room = Math.min(dist(base[(g.first - 1 + nB) % nB], base[g.first]), dist(base[g.last], base[(g.last + 1) % nB]));
      const maxR = Math.max(2, Math.abs(Math.tan(beta / 2)) * (room - 1));
      cornerHandles.push({
        source: g.source, type: 'round',
        mode: g.topCorner ? 'corner' : g.isPair ? 'pair' : 'radius',
        tangent: !!g.isPair && tangent,
        a: arc.start, b: arc.end, cx: arc.center.x, cy: arc.center.y, R: g.R,
        corner: { x: base[g.first].x, y: base[g.first].y },
        dirA: norm(sub(base[g.first], base[(g.first - 1 + nB) % nB])),
        dirB: norm(sub(base[(g.last + 1) % nB], base[g.last])),
        maxA: dist(base[(g.first - 1 + nB) % nB], base[g.first]) - 1,
        maxB: dist(base[g.last], base[(g.last + 1) % nB]) - 1,
        beta, maxR
      });
    }
  }
  for (const cut of cuts) {
    // Ручки среза: концы прямого среза в полигоне base. После убывающих применений
    // позиция среза сдвинута на число срезов с меньшим индексом (см. shift выше).
    const at = shift(cut.index);
    const c0 = baseEdges[cut.index], cPrev = baseEdges[(cut.index - 1 + n) % n], cNext = baseEdges[(cut.index + 1) % n];
    cornerHandles.push({
      source: cut.source, type: 'cut', mode: 'corner',
      a: base[at], b: base[(at + 1) % base.length],
      legA: cut.legA, legB: cut.legB,
      corner: { x: c0.a.x, y: c0.a.y },
      dirA: norm(sub(cPrev.a, c0.a)), dirB: norm(sub(cNext.a, c0.a)),
      maxA: cPrev.length - 1, maxB: c0.length - 1
    });
  }
  const rounded=applyRounding(base,groups);
  return { poly: rounded?.poly ?? base, arcs, cornerHandles };
}

// ── Радиус дуги столешницы у пары «как один» при свесах ────────────────────────
// В касательном режиме радиус дуги СТОЛЕШНИЦЫ определяется геометрией корпуса И свесами
// (pairRadiusOf на смещённом полигоне), поэтому прямо он не хранится. Подбираем катет
// скоса бисекцией так, чтобы дуга столешницы получила целевой радиус — корпус следует
// за столешницей, а не наоборот.
export function setPairTopRadius(contour, a, targetR) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const poly = ensureCCW(src.points.map(pt => ({ ...pt })));
  const n = poly.length;
  if (!(n >= 3 && a >= 0 && a < n)) return { ok: false, reason: 'Пара не найдена.' };
  const prev = poly[(a - 1 + n) % n], A = poly[a], B = poly[(a + 1) % n], next = poly[(a + 2) % n];
  const corner = lineIntersect(prev, norm(sub(A, prev)), B, norm(sub(next, B)));
  if (!corner) return { ok: false, reason: 'Смежные рёбра пары параллельны — угол не найден.' };
  const room = Math.min(Math.hypot(prev.x - corner.point.x, prev.y - corner.point.y), Math.hypot(next.x - corner.point.x, next.y - corner.point.y));
  // Запас 10 мм: на пределе катета смежные рёбра не должны вырождаться.
  const legMax = Math.max(2.5, room - 10);
  // Целевой радиус не бывает ниже минимума: это предел тяги «внутрь».
  const want = Math.max(2, targetR);
  const radiusAt = leg => {
    const probe = { ...structuredClone(src), points: src.points.map(pt => ({ ...pt })) };
    const r = setPairLegs(probe, a, leg);
    if (!r.ok) return NaN;
    const values = edgeOverhangsOf(r.contour);
    const pp = ensureCCW(r.contour.points.map(pt => ({ ...pt })));
    const base = values.some(v => v > 0) ? offsetPolygonPerEdge(pp, values.map(v => -v)) : pp;
    // Вырожденная зона: смещённый контур самопересекается или рёбра схлопнулись —
    // такой катет недопустим (движок вернул бы ошибку), радиуса нет.
    if (!base || selfIntersects(base) || edgesOf(base).some(e => e.length <= 1)) return NaN;
    return pairRadiusOf(base, a);
  };
  const r2 = radiusAt(2);
  if (!Number.isFinite(r2)) return { ok: false, reason: 'Дуга на этом углу не строится.' };
  // Бисекция по катету: NaN (вырожденная зона) сжимает интервал сверху, поэтому `lo`
  // всегда остаётся на допустимой стороне — коммитим только живой контур.
  let lo = 2, hi = legMax;
  for (let k = 0; k < 42; k++) {
    const mid = (lo + hi) / 2;
    const r = radiusAt(mid);
    if (!Number.isFinite(r) || r >= want) hi = mid; else lo = mid;
  }
  const res = setPairLegs(src, a, lo);
  if (!res.ok) return res;
  const achieved = radiusAt(lo);
  const radius = Number.isFinite(achieved) ? achieved : r2;
  return { ok: true, contour: res.contour, leg: res.leg, radius, clamped: Math.abs(radius - targetR) > 0.5 };
}

// Раздвоение угла: общая механика для «Закругления» и «Среза угла». Вершина index
// заменяется двумя точками с НЕЗАВИСИМЫМИ катетами legA (на ребре prev→index) и legB
// (на ребре index→next); все привязки (двери, перегородки, полки, роли рёбер, кромки,
// радиусы, пары, правки углов) переносятся до записи новых вершин.
// Возвращает подготовленный src (точки ещё не заменены) и геометрию разреза.
function splitVertexPrepare(src, index, legA, legB) {
  const poly = src.points;
  const n = poly.length;
  const prev = poly[(index - 1 + n) % n], cur = poly[index], next = poly[(index + 1) % n];
  const room = Math.min(dist(prev, cur), dist(cur, next));
  const leg = Math.min(Number(legA) || Math.max(20, room / 3), dist(prev, cur) - 1);
  const legNext = Math.min(Number(legB) || Math.max(20, room / 3), dist(cur, next) - 1);
  if (!(leg > 1 && legNext > 1)) return { ok: false, reason: 'Недостаточно места на смежных сторонах.' };
  const A = add(cur, mul(norm(sub(prev, cur)), leg));
  const B = add(cur, mul(norm(sub(next, cur)), legNext));
  const vertex = j => j <= index ? j : j + 1;
  const edgeMap = j => j < index ? j : j + 1;
  const previousEdge = (index - 1 + n) % n;
  remapEdgeOverhangs(src.countertop,edgeMap);
  if(src.backWallMounts){
    const mounts={};
    for(const [j,m] of Object.entries(src.backWallMounts))mounts[edgeMap(Number(j))]=m;
    src.backWallMounts=mounts;
  }
  const prevLength = dist(prev, cur) - leg, nextLength = dist(cur, next) - legNext;
  for (const key of ['frontEdges', 'openEdges', 'backEdges', 'backWallEdges', 'backWallOrder', 'bevelBackEdges']) {
    if (Array.isArray(src[key])) src[key] = src[key].map(edgeMap);
  }
  if (src.edgeRoles) src.edgeRoles = Object.fromEntries(Object.entries(src.edgeRoles).map(([j,r]) => [edgeMap(Number(j)), r]));
  if(src.backWallChamfers){
    if(src.backWallChamfers.includes(index))src.bevelBackEdges=[...(src.bevelBackEdges??[]),index];
    src.backWallChamfers=src.backWallChamfers.filter(j=>j!==index).map(vertex);
  }
  const radii = {};
  for (const [j, r] of Object.entries(src.countertop.radii ?? {})) if (Number(j) !== index) radii[vertex(Number(j))] = r;
  src.countertop.radii = radii;
  const corners = {};
  for (const [j, edit] of Object.entries(src.countertop.corners ?? {})) if (Number(j) !== index) corners[vertex(Number(j))] = edit;
  src.countertop.corners = corners;
  src.countertop.pairs = (src.countertop.pairs ?? []).map(pr => pr.map(vertex));
  // Двери остаются на своих сторонах, но сжимаются до нового конца/начала стороны.
  src.doors = (src.doors ?? []).flatMap(d => {
    let start = Number(d.start), end = Number(d.end);
    if (d.edge === index) { start = Math.max(0, start - legNext); end = Math.min(nextLength, end - legNext); }
    if (d.edge === previousEdge) end = Math.min(end, prevLength);
    if (end - start < DOOR_MIN) return [];
    return [{ ...d, edge: edgeMap(d.edge), start, end }];
  });
  src.partitions = (src.partitions ?? []).flatMap(q => {
    let offset = Number(q.offset);
    const max = q.edge === previousEdge ? prevLength : q.edge === index ? nextLength : Infinity;
    if (q.edge === index) offset -= legNext;
    if (offset <= 1 || offset >= max - 1) return [];
    return [{ ...q, edge: edgeMap(q.edge), offset }];
  });
  src.shelves = (src.shelves ?? []).map(z => {
    const out = { ...z, edge: edgeMap(z.edge) };
    if (z.edge === index) {
      if (Number.isFinite(z.s0)) out.s0 = Math.max(0, z.s0 - legNext);
      if (Number.isFinite(z.s1)) out.s1 = Math.min(nextLength, z.s1 - legNext);
    }
    if (z.edge === previousEdge && Number.isFinite(z.s1)) out.s1 = Math.min(z.s1, prevLength);
    return out;
  }).filter(z => !Number.isFinite(z.s1) || z.s1 > (z.s0 ?? 0));
  src.points = [...poly.slice(0, index), A, B, ...poly.slice(index + 1)];
  return { ok: true, A, B, leg, legNext, prevLength, nextLength, a: index, b: index + 1 };
}

// Раздвоение угла для нового инструмента «Закругление». Все привязки переносятся
// ДО записи новой пары: радиус соседнего угла нельзя случайно скопировать/сдвинуть.
export function createCornerRounding(contour, index, legValue) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const poly = src.points;
  const n = poly.length;
  if (n < 3 || index < 0 || index >= n) return { ok: false, reason: 'Угол не найден.' };
  if ((src.countertop.pairs ?? []).some(pr => pr.includes(index))) return { ok: false, reason: 'Угол уже закруглён.' };
  const room = Math.min(topCornerRoom(contour, index).prevLen, topCornerRoom(contour, index).nextLen);
  const leg = Math.min(Number(legValue) || Math.max(20, room / 3), room - 1);
  const split = splitVertexPrepare(src, index, leg, leg);
  if (!split.ok) return split;
  const R = pairRadiusOf(src.points, index);
  if (!Number.isFinite(R) || R <= 0) return { ok: false, reason: 'На прямом участке закругление не строится.' };
  src.countertop.radii = { ...src.countertop.radii, [index]: R, [index + 1]: R };
  src.countertop.pairs.push([index, index + 1]);
  src.countertop.roundingMode = 'tangent';
  return { ok: true, contour: src, a: index, b: index + 1, radius: R, leg: split.leg };
}

// «Срез угла»: прямой срез 2×45° с независимыми катетами. Без пары и дуги — рёбра
// между новыми вершинами остаются прямыми, а две ручки-вершины двигаются порознь.
export function createCornerCut(contour, index, legA, legB) {
  const src = { ...emptyContour(), ...structuredClone(contour) };
  const n = src.points?.length ?? 0;
  if (n < 3 || index < 0 || index >= n) return { ok: false, reason: 'Угол не найден.' };
  const room = topCornerRoom(contour, index);
  const equal = Math.min(Number(legA) || Math.max(20, Math.min(room.prevLen, room.nextLen) / 3), Math.max(2, Math.min(room.prevLen, room.nextLen) - 1));
  const split = splitVertexPrepare(src, index, equal, Number(legB) || equal);
  if (!split.ok) return split;
  // Срез забирает угол себе: радиус корпуса в этой вершине не нужен.
  delete src.countertop.radii?.[index];
  delete src.countertop.radii?.[String(index)];
  return { ok: true, contour: src, a: index, b: index + 1, legA: split.leg, legB: split.legNext };
}
