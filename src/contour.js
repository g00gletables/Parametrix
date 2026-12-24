// Плоская геометрия контура (вид сверху). Модуль не знает про движок и правила —
// только векторы, полигоны, смещения, скосы и дуги. Все координаты в миллиметрах.
// Полигон — массив точек {x, y}. Ориентация: CCW (против часовой) — внутренность слева
// от направления обхода, поэтому «внутрь» = левый нормаль ребра (−dy, dx).

export const EPS = 1e-6;

export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
export const len = a => Math.hypot(a.x, a.y);
export const dist = (a, b) => len(sub(a, b));
export const norm = a => { const l = len(a); return l > EPS ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }; };
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const cross = (a, b) => a.x * b.y - a.y * b.x;

// Ребро полигона: {a, b, dir (единичное), length, inward (единичная нормаль внутрь)}.
export function edgesOf(poly) {
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const dir = norm(sub(b, a));
    return { index: i, a, b, dir, length: dist(a, b), inward: { x: -dir.y, y: dir.x } };
  });
}

// Знаковая площадь; для CCW положительна.
export function signedArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function ensureCCW(poly) {
  return signedArea(poly) < 0 ? [...poly].reverse() : [...poly];
}

// Внутренний угол при вершине i (0…2π). Для CCW выпуклая вершина даёт угол < π.
export function innerAngle(poly, i) {
  const n = poly.length;
  const prev = poly[(i - 1 + n) % n], cur = poly[i], next = poly[(i + 1) % n];
  const d1 = norm(sub(cur, prev)), d2 = norm(sub(next, cur));
  // Угол поворота от d1 к d2: для CCW выпуклой вершины поворот влево (положительный).
  const turn = Math.atan2(cross(d1, d2), dot(d1, d2));
  return Math.PI - turn;
}

export function isConvexVertex(poly, i) {
  return innerAngle(poly, i) < Math.PI + EPS;
}

// Пересечение двух прямых: p + t·d = q + s·e. Возвращает { point, t, s } или null.
export function lineIntersect(p, d, q, e) {
  const denom = cross(d, e);
  if (Math.abs(denom) < EPS) return null;
  const qp = sub(q, p);
  const t = cross(qp, e) / denom;
  const s = cross(qp, d) / denom;
  return { point: add(p, mul(d, t)), t, s };
}

// Пересечение луча (origin, dir) с границей полигона: минимальное t > eps.
// Луч выпускается из точки на границе, поэтому стартовое пересечение (t ≈ 0) отсекается.
export function raycastBoundary(origin, dir, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const e = sub(b, a);
    const denom = cross(dir, e);
    if (Math.abs(denom) < EPS) continue;
    const ap = sub(a, origin);
    const t = cross(ap, e) / denom;
    const s = cross(ap, dir) / denom;
    if (t > EPS && s >= -EPS && s <= 1 + EPS && t < best) best = t;
  }
  return Number.isFinite(best) ? best : 0;
}

// Точка внутри полигона (луч вправо). Граничные случаи не гарантируются —
// используется только для грубых проверок.
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// Смещение полигона на d внутрь (для CCW; d ≥ 0). Каждое ребро сдвигается параллельно
// себе, новые вершины — пересечения смежных смещённых рёбер. Работает и для выпуклых,
// и для вогнутых вершин; вырождение (тонкие места) ловится проверкой площади снаружи.
export function offsetPolygon(poly, d) {
  return offsetPolygonPerEdge(poly, poly.map(() => d));
}

// Посегментное смещение: ребро i сдвигается внутрь на insets[i] (0 — не двигается).
// Используется для подрезки корпуса под заднюю стенку/накладные двери (свес столешницы
// покрывает выступ — сдвиг не нужен) и для контура заготовки полигональных деталей
// (сдвиг только на окромлённых торцах). Вершины пересчитываются пересечением смещённых
// прямых — углы сохраняются, как в солвере размеров.
export function offsetPolygonPerEdge(poly, insets) {
  const edges = edgesOf(poly);
  const shifted = edges.map((e, i) => ({
    point: add(e.a, mul(e.inward, Number(insets[i]) || 0)),
    dir: e.dir
  }));
  const out = [];
  for (let i = 0; i < shifted.length; i++) {
    const prev = shifted[(i - 1 + shifted.length) % shifted.length];
    const cur = shifted[i];
    const hit = lineIntersect(prev.point, prev.dir, cur.point, cur.dir);
    // Параллельные смежные рёбра (коллинеарные) — вершина не нужна, берём точку текущего ребра.
    out.push(hit ? hit.point : cur.point);
  }
  return out;
}

// Радиус дуги «как один» (сопряжение) для пары соседних вершин (a, a+1): центр —
// пересечение перпендикуляров к смежным рёбрам, восставленных в самих вершинах пары.
// Касания строго в концах скоса: дуга живёт ТОЛЬКО между вершинами пары и не трогает
// соседние углы. Радиус полностью определяется расстоянием между вершинами: чем дальше
// вершины друг от друга, тем больше R (R = |AB| / (2·cos(θ/2)) для катетов от общего угла).
export function pairRadiusOf(poly, a) {
  const n = poly.length;
  if (n < 3) return NaN;
  const b = (a + 1) % n;
  const prev = poly[(a - 1 + n) % n], A = poly[a], B = poly[b], next = poly[(b + 1) % n];
  const d1 = norm(sub(A, prev)), d2 = norm(sub(next, B));
  const n1 = { x: -d1.y, y: d1.x }, n2 = { x: -d2.y, y: d2.x };
  const hit = lineIntersect(A, n1, B, n2);
  return hit ? Math.hypot(hit.point.x - A.x, hit.point.y - A.y) : NaN;
}

// Пересечение отрезка с отрезком (для проверки самопересечений контура).
export function segmentsIntersect(p1, p2, p3, p4) {
  const d1 = sub(p2, p1), d2 = sub(p4, p3);
  const denom = cross(d1, d2);
  if (Math.abs(denom) < EPS) return false;
  const t = cross(sub(p3, p1), d2) / denom;
  const s = cross(sub(p3, p1), d1) / denom;
  return t > EPS && t < 1 - EPS && s > EPS && s < 1 - EPS;
}

// Самопересечение контура: любые два несмежных ребра пересекаются.
export function selfIntersects(poly) {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i || (j === (i + 1) % n) || (i === (j + 1) % n)) continue;
      if (segmentsIntersect(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return true;
    }
  }
  return false;
}

export function polygonBBox(poly) {
  const xs = poly.map(p => p.x), ys = poly.map(p => p.y);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs),
    minY: Math.min(...ys), maxY: Math.max(...ys)
  };
}

export function perimeter(poly) {
  return edgesOf(poly).reduce((s, e) => s + e.length, 0);
}

// Скос вершины «2 по 45»-стилем: вершина i заменяется двумя точками на смежных рёбрах
// на расстоянии leg от вершины. Возвращает новый полигон; вершина i превращается в пару
// ( newIndex, newIndex+1 ) в новом полигоне (все вершины до i сохраняют индексы).
export function chamferVertex(poly, i, leg) {
  return chamferVertexLegs(poly, i, leg, leg);
}

// Скос с НЕЗАВИСИМЫМИ катетами: legPrev — отступ точки на ребре i−1→i от вершины,
// legNext — на ребре i→i+1. Нужен «Срезу угла»: две ручки двигаются порознь.
export function chamferVertexLegs(poly, i, legPrev, legNext) {
  const n = poly.length;
  const prev = poly[(i - 1 + n) % n], cur = poly[i], next = poly[(i + 1) % n];
  const toPrev = norm(sub(prev, cur)), toNext = norm(sub(next, cur));
  const a = add(cur, mul(toPrev, legPrev)), b = add(cur, mul(toNext, legNext));
  const out = [...poly];
  out.splice(i, 1, a, b);
  return out;
}

// Скругление группы вершин одной дугой. Группа задаётся индексами подряд идущих вершин
// [first…last]; дуга касательная к ребру ПЕРЕД группой и ребру ПОСЛЕ группы («как один»).
// Для одиночной вершины это обычное скругление угла радиусом R.
// Выпуклая группа: центр дуги внутри полигона (дуга срезает угол).
// Вогнутая (reflex) группа: центр снаружи, в выемке — дуга-галтель нависает над углом.
// Возвращает null, если дуга не помещается (касание выходит за пределы рёбер).
export function roundVertexGroup(poly, first, last, R) {
  const n = poly.length;
  if (R <= EPS) return null;
  const prevIdx = (first - 1 + n) % n;
  const nextIdx = (last + 1) % n;
  const e1 = { a: poly[prevIdx], b: poly[first] };
  const e2 = { a: poly[last], b: poly[nextIdx] };
  const d1 = norm(sub(e1.b, e1.a)), d2 = norm(sub(e2.b, e2.a));
  // Сторона центра: внутрь (лево для CCW) у выпуклых групп, наружу — у вогнутых.
  const side = isConvexVertex(poly, first) ? 1 : -1;
  const l1 = { point: add(e1.a, mul({ x: -d1.y, y: d1.x }, R * side)), dir: d1 };
  const l2 = { point: add(e2.a, mul({ x: -d2.y, y: d2.x }, R * side)), dir: d2 };
  const hit = lineIntersect(l1.point, l1.dir, l2.point, l2.dir);
  if (!hit) return null;
  const center = hit.point;
  // Основания перпендикуляров из центра на исходные прямые — точки касания.
  // Центр отстоит от линии на R, поэтому идём из центра ПРОТИВ нормали на проекцию.
  const footOn = (p, a, d) => {
    const n = { x: d.y, y: -d.x };
    return add(p, mul(n, -dot(sub(p, a), n)));
  };
  const tan1 = footOn(center, e1.a, d1);
  const tan2 = footOn(center, e2.a, d2);
  // Касания обязаны лежать на своих рёбрах (с запасом), иначе дуга «съедает» соседние вершины.
  const onSeg = (p, a, b) => {
    const ab = sub(b, a), ap = sub(p, a);
    const L = len(ab);
    const s = L > EPS ? dot(ap, ab) / (L * L) : -1;
    return s >= -1e-6 && s <= 1 + 1e-6;
  };
  if (!onSeg(tan1, e1.a, e1.b) || !onSeg(tan2, e2.a, e2.b)) return null;
  const a0 = Math.atan2(tan1.y - center.y, tan1.x - center.x);
  const a1 = Math.atan2(tan2.y - center.y, tan2.x - center.x);
  // Направление дуги: против часовой (CCW) для выпуклой группы, по часовой для вогнутой.
  // Определяем по знаку поворота рёбер вокруг центра: касание 1 → вершины группы → касание 2.
  // В паре первая вершина УЖЕ является касанием: cross(start,start)=0.
  // Проверка через неё выбирала большую дугу 270° вместо четверти окружности.
  const ccw = side > 0;
  return { center, radius: R, start: tan1, end: tan2, a0, a1, ccw, first, last };
}

// Аппроксимация дуги полилинией. Длина дуги считается точно.
export function arcPoints(arc, segments = null) {
  let sweep = arc.a1 - arc.a0;
  if (arc.ccw && sweep < 0) sweep += 2 * Math.PI;
  if (!arc.ccw && sweep > 0) sweep -= 2 * Math.PI;
  const abs = Math.abs(sweep);
  const n = Math.max(2, segments ?? Math.ceil(abs / (Math.PI / 24))); // ~24 сегмента на 90°
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = arc.a0 + sweep * i / n;
    pts.push({ x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) });
  }
  return pts;
}

export function arcLength(arc) {
  let sweep = arc.a1 - arc.a0;
  if (arc.ccw && sweep < 0) sweep += 2 * Math.PI;
  if (!arc.ccw && sweep > 0) sweep -= 2 * Math.PI;
  return Math.abs(sweep) * arc.radius;
}

// Сборка финального полигона со скруглениями. groups: [{ first, last, R }] — вершины
// подряд (first…last включительно), заменяются дугой. Возвращает { poly, arcs },
// где poly — точки с полилиниями дуг, arcs — метаданные дуг (для спецификации).
export function applyRounding(poly, groups) {
  if (!groups.length) return { poly: [...poly], arcs: [] };
  const n = poly.length;
  // Каждая группа вырезает вершины first…last, вместо них — дуга от касания до касания.
  // Вершины ВНЕ группы и отрезки рёбер между касаниями сохраняются.
  const byFirst = new Map(groups.map(g => [g.first, g]));
  const covered=new Set();
  for(const g of groups){
    const count=(g.last-g.first+n)%n+1;
    for(let k=0;k<count;k++){const i=(g.first+k)%n;if(covered.has(i))return null;covered.add(i);}
  }
  const out=[],arcs=[];
  let start=0;
  while(covered.has(start)&&!byFirst.has(start))start=(start+1)%n;
  let i=start,visited=0;
  while(visited<n){
    const g=byFirst.get(i);
    if(!g){out.push(poly[i]);i=(i+1)%n;visited++;continue;}
    const arc=roundVertexGroup(poly,g.first,g.last,g.R);if(!arc)return null;
    out.push(...arcPoints(arc));arcs.push({...arc,length:arcLength(arc)});
    const count=(g.last-g.first+n)%n+1;visited+=count;i=(g.last+1)%n;
  }
  return { poly: out, arcs };
}

// Автоскос выпуклой вершины под скругление столешницы. Возвращает leg (катет скоса —
// расстояние от вершины до линии скоса вдоль каждого смежного ребра) или null,
// если скос не нужен (свес покрывает вершину).
// Формулы: дуга радиуса R отступает от вершины вдоль биссектрисы на R/sin(β/2) − R;
// касательный скос (минимальный рез, касающийся дуги) имеет катет R·(1−sin(β/2))/sin²(β/2);
// острый угол корпуса допустим без скоса, если свес ≥ R·(1−sin(β/2)).
export function chamferLegFor(beta, R, overhang) {
  const half = Math.sin(beta / 2);
  const covered = overhang >= R * (1 - half) - 1e-6;
  if (covered) return null;
  return R * (1 - half) / (half * half);
}

// Касательная длина дуги от вершины вдоль ребра: R / tan(β/2) — сколько ребра нужно дуге.
export function tangentLengthFor(beta, R) {
  return R / Math.tan(beta / 2);
}

// Пересечение простого контура с полуплоскостью dot(p,normal)>=limit.
export function clipPolygonHalfPlane(poly, normal, limit) {
  const out=[];
  for(let i=0;i<poly.length;i++) {
    const a=poly[i],b=poly[(i+1)%poly.length],da=dot(a,normal)-limit,db=dot(b,normal)-limit;
    if(da>=-EPS)out.push(a);
    if((da>EPS && db< -EPS)||(da< -EPS && db>EPS)) {
      const t=da/(da-db);out.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
    }
  }
  return out.filter((p,i)=>i===0||Math.hypot(p.x-out[i-1].x,p.y-out[i-1].y)>EPS);
}
