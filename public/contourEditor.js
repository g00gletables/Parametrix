import {shelfItems} from './src/shelf-items.js';
import {verticalFootprint} from './src/edge-exposure.js';
import {pointInShape} from './src/shelf-compartments.js';
import {frontAnchors,magnetFront,resolveFronts} from './src/front-anchors.js';
// 2D-редактор контура (этап 2): сетка, полилиния, правка вершин, солвер размеров,
// радиусы вершин и пары «как один». Модуль только про взаимодействие: вся геометрия
// и правила — в src/contour-editor.js, расчёт — в src/contour-engine.js.
// Координаты чертежа: мм, y растёт вниз, низ чертежа = фронт изделия.
import {
  GRID, snap, normalizePoints, solveEdgeLength, deleteVertex, insertVertexOnEdge,
  pairInfo, fitPairToRadius, minPairRadius, countertopOutline, setPairLegs, setPairTopRadius, createCornerRounding,
  cornerEditOf, setTopCorner, topCornerRoom, topCornerRadiusForLeg,
  placeShelfZone, shelfSpans, removeShelfZone, edgeRoleOf, PRESETS, presetRoles,
  DOOR_MIN, DOOR_DEFAULT, placeDoor, resizeDoor, moveDoor, removeDoor, setDoorHinge, doorsOnEdge,
  placePartition, movePartition, partitionGapRanges, partitionFacesOnEdge, removePartition
} from './src/contour-editor.js';
import { edgesOf, arcPoints, norm, sub, dot } from './src/contour.js';

const VB_W = 1000, VB_H = 700;          // внутреннее разрешение чертежа
const MARGIN = 90;                       // поле вокруг контура, мм
const PX = 1;                            // чертёж в px-координатах viewBox

export function createContourEditor({ host, panelHost, getContour, commit, getThickness, getShelfGap, enableBackWall, getPlanModel, onError }) {
  const state = {
    tool: 'draw',          // draw | edit | pair | doors | partition
    draft: null,           // массив точек при рисовании
    cursor: null,          // позиция курсора в мм (для резинки)
    sel: null,             // { type: 'edge'|'vertex'|'pair'|'door'|'partition', ... }
    panelNote: '',         // ненаказуемое замечание под панелью (например, значение ограничено)
    pairPick: null,        // первая вершина пары в режиме «пара»
    panelError: '',
    drag: null,            // { index, moved } — тяга вершины
    doorDrag: null,        // { index, mode: 'move'|'start'|'end', moved, grabOffset } — тяга двери
    liveDoors: null,       // черновые позиции дверей до отпускания кнопки
    partDrag: null,        // { index, moved, grabOffset } — тяга перегородки вдоль ребра
    livePartitions: null,  // черновые позиции перегородок до отпускания кнопки
    liveCorners: null,     // черновые правки углов столешницы до отпускания кнопки
    partHover: null,       // { edge, offset } — призрак перегородки в режиме «Перегородка»
    hover: null,           // { edge, s } — призрак новой двери в режиме «Двери»
    pan: null,             // { sx, sy, ox, oy, moved, button } — панорамирование
    view: { s: null, ox: 0, oy: 0, W: VB_W, H: VB_H, fitW: 0, fitH: 0, userAdjusted: false } // s: null — вид ещё не настроен
  };
  // Толщина материала нужна для граней перегородок (двери не заходят за грань).
  const thickness = () => Math.max(1, Number(getThickness?.()) || 16);
  // Ручки вертексов/дверей — постоянный РАЗМЕР НА ЭКРАНЕ: единицы SVG = px (viewBox 1:1),
  // поэтому радиус задаётся константой и не зависит от масштаба чертежа.
  const HANDLE_R = 3.5, HANDLE_SEL_R = 4.5, DOOR_HANDLE_R = 3, DRAFT_DOT_R = 3;
  const pointAt = (edge, s) => ({ x: edge.a.x + edge.dir.x * s, y: edge.a.y + edge.dir.y * s });

  const contour = () => getContour();
  // При перетаскивании вершины чертёж показывает черновые позиции до коммита.
  const pts = () => state.livePoints ?? contour()?.points ?? [];
  // Черновой контур для тяг дверей/перегородок: живые позиции заменяют постоянные.
  const liveContour = () => {
    const raw = contour();
    const c=raw?{...raw,doors:resolveFronts(raw,thickness())}:raw;
    if (!c) return c;
    if (state.liveRounded) return state.liveRounded;
    if (state.liveDoors || state.livePartitions) {
      return { ...c, ...(state.liveDoors ? { doors: state.liveDoors } : {}), ...(state.livePartitions ? { partitions: state.livePartitions } : {}) };
    }
    return c;
  };
  // Конец луча от точки внутрь полигона (точка касания противоположной стенки).
  function rayEnd(start, dir, poly) {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ex = b.x - a.x, ey = b.y - a.y;
      const D = dir.x * ey - dir.y * ex;
      if (Math.abs(D) < 1e-9) continue;
      const wx = a.x - start.x, wy = a.y - start.y;
      const t = (wx * ey - ex * wy) / D;
      const u = (dir.y * wx - dir.x * wy) / D;
      if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) best = t;
    }
    return Number.isFinite(best) ? { x: start.x + dir.x * best, y: start.y + dir.y * best } : null;
  }

  // ── Координаты ───────────────────────────────────────────────────────────────
  // Вид (масштаб и сдвиг) живёт до явного «Вписать»: курсор, черновик и тяга НЕ влияют
  // на вид — иначе возникает обратная связь (курсор расширяет рамку → масштаб падает →
  // курсор «уезжает» дальше → масштаб падает снова), и ручки разрастаются на весь экран.
  function fitView() {
    const list = contour()?.points ?? [];
    let minX = -350, minY = -250, maxX = 450, maxY = 550;
    if (list.length >= 3) {
      minX = Math.min(...list.map(p => p.x)); maxX = Math.max(...list.map(p => p.x));
      minY = Math.min(...list.map(p => p.y)); maxY = Math.max(...list.map(p => p.y));
    }
    const w = Math.max(maxX - minX, 400), h = Math.max(maxY - minY, 400);
    const s = Math.min((state.view.W - 2 * PX * 40) / w, (state.view.H - 2 * PX * 40) / h, 1.4);
    state.view.s = s;
    state.view.ox = state.view.W / 2 - s * (minX + maxX) / 2;
    state.view.oy = state.view.H / 2 - s * (minY + maxY) / 2;
    // Запоминаем размеры доски, под которые подогнан вид: если доска заметно изменилась
    // (первая вёрстка, смена окна), вид подгоняем заново — пока оператор не зумил сам.
    state.view.fitW = state.view.W;
    state.view.fitH = state.view.H;
    state.view.userAdjusted = false;
  }
  const ZOOM_MIN = 0.03, ZOOM_MAX = 8;
  function zoomAt(px, py, factor) {
    // Без координат курсора (бывает у синтетических событий) зуем вокруг центра — но не портим вид NaN-ом.
    if (!Number.isFinite(px) || !Number.isFinite(py)) { px = state.view.W / 2; py = state.view.H / 2; }
    const v = state.view;
    const w = toWorld(px, py);
    v.s = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.s * factor));
    // Точка под курсором остаётся под курсором — зум «в точку».
    v.ox = px - w.x * v.s;
    v.oy = py - w.y * v.s;
    v.userAdjusted = true; // оператор взял вид в свои руки — авторефит размеров доски отключается
  }
  const toPx = p => ({ x: state.view.ox + state.view.s * p.x, y: state.view.oy + state.view.s * p.y });
  const toWorld = (px, py) => ({ x: (px - state.view.ox) / state.view.s, y: (py - state.view.oy) / state.view.s });
  // Клиентские координаты → единицы viewBox (с учётом фактического размера svg).
  function clientToViewPx(e) {
    const rect = host.querySelector('[data-ce-svg]')?.getBoundingClientRect();
    const W = rect?.width || state.view.W, H = rect?.height || state.view.H;
    return {
      x: (e.clientX - (rect?.left ?? 0)) * (state.view.W / W),
      y: (e.clientY - (rect?.top ?? 0)) * (state.view.H / H)
    };
  }
  function clientToWorld(e) {
    const px = clientToViewPx(e);
    return toWorld(px.x, px.y);
  }
  // Для тестов: мировая точка → клиентские координаты.
  function worldToClient(p) {
    const rect = host.querySelector('[data-ce-svg]')?.getBoundingClientRect();
    const W = rect?.width || state.view.W, H = rect?.height || state.view.H;
    const q = toPx(p);
    return { x: q.x * (W / state.view.W) + (rect?.left ?? 0), y: q.y * (H / state.view.H) + (rect?.top ?? 0) };
  }

  // ── Хит-тесты ────────────────────────────────────────────────────────────────
  const distToSegment = (p, a, b) => {
    const abx = b.x - a.x, aby = b.y - a.y;
    const L2 = abx * abx + aby * aby;
    const t = L2 > EPS2 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / L2)) : 0;
    return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
  };
  const EPS2 = 1e-9;
  const EPS = 1e-6;   // допуск сравнения длин (мм) — как в src/contour-editor.js
  const pxWorld = () => 14 / state.view.s; // радиус попадания, мм

  function hitVertex(w) {
    const r = pxWorld();
    let best = -1, bestD = r;
    pts().forEach((p, i) => {
      const d = Math.hypot(p.x - w.x, p.y - w.y);
      if (d < bestD) { bestD = d; best = i; }
    });
    // При рисовании первый пункт черновика притягивает клик для замыкания.
    if (state.draft?.length >= 3) {
      const d = Math.hypot(state.draft[0].x - w.x, state.draft[0].y - w.y);
      if (d < r) return { first: true };
    }
    return best >= 0 ? { index: best } : null;
  }
  function hitEdge(w) {
    const list = pts(), r = pxWorld() * 0.7;
    const edges = edgesOf(list);
    let best = -1, bestD = r;
    edges.forEach(e => {
      const d = distToSegment(w, e.a, e.b);
      if (d < bestD) { bestD = d; best = e.index; }
    });
    return best >= 0 ? { index: best, dist: bestD } : null;
  }
  // Целевая секция для полки: ближайший к курсору свободный промежуток какого-либо ребра.
  // Клик по половине корпуса (при перегородке — по нужной стороне) выбирает эту секцию.
  function nearestShelfTarget(w) {
    const c = liveContour();
    const list = pts();
    const edges = edgesOf(list);
    let best = null, bestD = Infinity;
    const allowed = new Set([...(c.partitions ?? []).map(q=>Number(q.edge)), ...edges.filter(e=>edgeRoleOf(c,e.index)==='front').map(e=>e.index)]);
    for (const edge of edges) {
      if (allowed.size && !allowed.has(edge.index)) continue;
      if ((c?.openEdges ?? []).includes(edge.index)) continue;
      const spans = shelfSpans(c, edge.index, list, thickness(), Number(getShelfGap?.()) || 0);
      for (const span of spans) {
        const a = { x: edge.a.x + edge.dir.x * span.s0, y: edge.a.y + edge.dir.y * span.s0 };
        const b = { x: edge.a.x + edge.dir.x * span.s1, y: edge.a.y + edge.dir.y * span.s1 };
        const d = distToSegment(w, a, b);
        if (d < bestD) {
          bestD = d;
          const s = Math.min(span.s1, Math.max(span.s0, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
          best = { edge: edge.index, s, span };
        }
      }
    }
    return best;
  }
  function shelfShapes(c=liveContour()) {
    if(!c?.shelves?.length||!getPlanModel)return [];
    const r=getPlanModel(c);if(!r?.valid)return [];
    const xs=c.points.map(p=>p.x),ys=c.points.map(p=>p.y);
    const ox=(Math.min(...xs)+Math.max(...xs))/2,oy=(Math.min(...ys)+Math.max(...ys))/2;
    const seen=new Set();
    return r.assembly.instances.filter(i=>i.name==='Полка').map(i=>{
      const angle=-(i.rotation?.y??0),dx=Math.cos(angle),dy=Math.sin(angle);
      const polygon=r.parts.find(p=>p.id===i.partId)?.polygon;
      const shape=polygon?polygon.map(p=>({x:p.x+ox,y:p.z+oy})):
        [[-1,-1],[1,-1],[1,1],[-1,1]].map(([s,n])=>({x:ox+i.position.x+s*dx*i.size.x/2-n*dy*i.size.z/2,y:oy+i.position.z+s*dy*i.size.x/2+n*dx*i.size.z/2}));
      return {zone:i.zone,poly:shape};
    }).filter(s=>{const k=s.zone+':'+JSON.stringify(s.poly);if(seen.has(k))return false;seen.add(k);return true;});
  }
  function hitAutoChamfer(w){
    const c=liveContour();if(!getPlanModel||!c?.points?.length)return null;
    const r=getPlanModel(c);if(!r.valid)return null;
    const xs=c.points.map(p=>p.x),ys=c.points.map(p=>p.y),ox=(Math.min(...xs)+Math.max(...xs))/2,oy=(Math.min(...ys)+Math.max(...ys))/2;
    let found=null,best=pxWorld()*0.8;
    for(const i of r.assembly.instances.filter(i=>i.chamferVertex!==undefined)){
      const polygon=r.parts.find(p=>p.id===i.partId)?.footprint??verticalFootprint(i);
      const shape=polygon.map(p=>({x:p.x+ox,y:p.z+oy}));
      const d=pointInShape(w,shape)?0:Math.min(...shape.map((p,k)=>distToSegment(w,p,shape[(k+1)%shape.length])));
      if(d<best){best=d;found=i.chamferVertex;}
    }
    return found;
  }
  function toggleAutoChamfer(vertex){
    const c=structuredClone(contour()),selected=(c.backWallChamfers??[]).includes(vertex);
    c.backWallChamfers=selected?c.backWallChamfers.filter(i=>i!==vertex):[...(c.backWallChamfers??[]),vertex];
    if(!selected){
      if(!Array.isArray(c.backWallEdges)&&!window.document.querySelector('#backWallToggle')?.checked)c.backWallEdges=[];
      enableBackWall?.();
    }
    apply(c,{type:'chamfer',index:vertex},{note:selected?'Задняя стенка скоса снята.':'Задняя стенка установлена на скос.'});
  }
  // Зона полок (пунктир на чертеже) под курсором: Delete удаляет её целиком.
  function hitShelfZone(w) {
    if(hitEdge(w))return null; // Свойства граничного ребра важнее заливки полки.
    const shape=shelfShapes().find(s=>pointInShape(w,s.poly));
    if(shape)return {index:shape.zone};
    const c = contour();
    const edges = edgesOf(pts());
    const r = pxWorld() * 1.2;
    let best = null, bestD = r;
    (c?.shelves ?? []).forEach((zone, zi) => {
      const edge = edges[zone.edge];
      if (!edge) return;
      const z0 = Number.isFinite(zone.s0) ? zone.s0 : 24;
      const z1 = Number.isFinite(zone.s1) ? zone.s1 : edge.length - 24;
      const off = 34;
      const a = { x: edge.a.x + edge.dir.x * (z0 + 24) + edge.inward.x * off, y: edge.a.y + edge.dir.y * (z0 + 24) + edge.inward.y * off };
      const b = { x: edge.a.x + edge.dir.x * (z1 - 24) + edge.inward.x * off, y: edge.a.y + edge.dir.y * (z1 - 24) + edge.inward.y * off };
      const d = distToSegment(w, a, b);
      if (d < bestD) { bestD = d; best = zi; }
    });
    return best !== null ? { index: best } : null;
  }

  // Ближайшая дверь под курсором; у концов — тяга границы, посередине — перенос.
  // Ничья разрешается в пользу ПОДВИЖНОЙ двери: у общего угла ручки панели и двери
  // совпадают, а тянуть оператор чаще всего собирается именно полотно.
  function hitDoor(w) {
    const list = pts(), c = contour();
    if (!c?.doors?.length || list.length < 3) return null;
    const edges = edgesOf(list);
    const r = pxWorld();
    let best = null, bestD = r;
    c.doors.forEach((d0, index) => {
      const d = state.liveDoors?.[index] ?? d0;
      const edge = edges[d.edge];
      if (!edge) return;
      const a = pointAt(edge, d.start), b = pointAt(edge, d.end);
      const dist = distToSegment(w, a, b);
      if (dist < bestD) {
        const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
        const endR = Math.min(12 / state.view.s, (d.end - d.start) / 3);
        let mode = 'move';
        if (Math.hypot(w.x - a.x, w.y - a.y) < endR) mode = 'start';
        else if (Math.hypot(w.x - b.x, w.y - b.y) < endR) mode = 'end';
        best = { index, mode, s };
        bestD = dist;
      } else if (best && Math.abs(dist - bestD) <= 0.01 && d0.kind !== 'fixed') {
        const prev = state.liveDoors?.[best.index] ?? c.doors[best.index];
        if (prev?.kind === 'fixed') {
          const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
          const endR = Math.min(12 / state.view.s, (d.end - d.start) / 3);
          let mode = 'move';
          if (Math.hypot(w.x - a.x, w.y - a.y) < endR) mode = 'start';
          else if (Math.hypot(w.x - b.x, w.y - b.y) < endR) mode = 'end';
          best = { index, mode, s };
          bestD = dist;
        }
      }
    });
    return best;
  }

  function partitionLines(c=liveContour()) {
    if(!getPlanModel || !c?.points?.length)return null;
    const model=getPlanModel(c);if(!model?.valid)return [];
    const xs=c.points.map(p=>p.x),ys=c.points.map(p=>p.y);
    const ox=(Math.min(...xs)+Math.max(...xs))/2,oy=(Math.min(...ys)+Math.max(...ys))/2;
    return model.assembly.instances.filter(i=>Number.isInteger(i.partitionIndex)).map(i=>{
      const a=-(i.rotation?.y??0),dx=Math.cos(a)*i.size.x/2,dy=Math.sin(a)*i.size.x/2;
      return {index:i.partitionIndex,start:{x:i.position.x+ox-dx,y:i.position.z+oy-dy},end:{x:i.position.x+ox+dx,y:i.position.z+oy+dy}};
    });
  }

  // Ближайшая перегородка под курсором: линия от ребра вглубь секции.
  function hitPartition(w) {
    const c = contour(), list = pts();
    if (!c?.partitions?.length || list.length < 3) return null;
    const edges = edgesOf(list);
    const poly = list.length >= 3 ? list : [];
    const r = pxWorld();
    let best = null, bestD = r;
    const actual=partitionLines(liveContour());
    if(actual){
      for(const line of actual){
        const d=distToSegment(w,line.start,line.end),q=c.partitions[line.index],edge=edges[q.edge];
        if(d<bestD){bestD=d;best={index:line.index,s:(w.x-edge.a.x)*edge.dir.x+(w.y-edge.a.y)*edge.dir.y};}
      }
      return best;
    }
    (state.livePartitions ?? c.partitions).forEach((q, index) => {
      const edge = edges[q.edge];
      if (!edge || !poly.length) return;
      const start = pointAt(edge, q.offset);
      const end = rayEnd(start, edge.inward, poly);
      if (!end) return;
      const dist = distToSegment(w, start, end);
      if (dist < bestD) {
        const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
        best = { index, s };
        bestD = dist;
      }
    });
    return best;
  }

  // Кругляш «дверь в промежуток» под курсором (у перегородки, где она касается стенок).
  function hitGapHandle(w) {
    const c = contour();
    if (!c?.partitions?.length) return null;
    const list = pts();
    if (list.length < 3) return null;
    const edges = edgesOf(list);
    const r = pxWorld();
    let best = null, bestD = r;
    gapHandles(edges).forEach(h => {
      const dist = Math.hypot(w.x - h.x, w.y - h.y);
      if (dist < bestD) { bestD = dist; best = h; }
    });
    return best;
  }

  // ── Ручки углов столешницы (скругление/срез) ────────────────────────────────
  // Позиции считаются в render (top.cornerHandles) и кешируются в state.topHandles.
  // Ручка несёт геометрию СТОЛЕШНИЦЫ (со свесом): центр дуги, базовый угол, направления
  // и пределы катетов — тяга считает радиус по ней, а не по вершине корпуса.
  function hitTopCorner(w) {
    const handles = state.topHandles ?? [];
    const r = pxWorld();
    let best = null, bestD = r;
    for (const h of handles) {
      for (const which of ['a', 'b']) {
        const p = h[which];
        if (!p) continue;
        const d = Math.hypot(w.x - p.x, w.y - p.y);
        if (d < bestD) { bestD = d; best = { handle: h, which }; }
      }
    }
    return best;
  }

  // Кругляши у перегородок: свободные промежутки рядом с точками касания стенок.
  // Клик по кругляшу ставит дверь в этот промежуток — с зазорами 2 мм, не выходя за грани.
  function gapHandles(edges) {
    const c = contour();
    if (!c?.partitions?.length || !edges.length) return [];
    const out = [];
    (state.livePartitions ?? c.partitions).forEach((q, pi) => {
      for (const g of partitionGapRanges(liveContour(), pi, thickness())) {
        const edge = edges[g.edge];
        if (!edge) continue;
        if (g.s1 - g.s0 < DOOR_MIN) continue; // промежуток слишком узок — двери там не будет
        // Кругляш стоит В ТОЧКЕ КАСАНИЯ перегородки со стенкой (её грань на этом промежутке):
        // у перегородки два касания на своём ребре и два на противоположной стенке.
        const t2 = thickness() / 2;
        const faceS = Math.abs(g.s1 - (g.pos - t2)) <= 0.5 ? g.s1 : g.s0;
        const exists=frontAnchors(liveContour(),g.edge,thickness()).some(a=>a.type==='partition'&&a.partition===pi&&Math.abs(a.s-faceS)<0.2);
        if(!exists)continue;
        const mid = pointAt(edge, faceS);
        // Кругляш чуть отступает от линии ребра в сторону улицы — не мешает читать чертёж.
        const off = 7 / state.view.s;
        out.push({
          x: mid.x - edge.inward.x * off, y: mid.y - edge.inward.y * off,
          partIndex: pi, edge: g.edge, s0: g.s0, s1: g.s1, side: g.side
        });
      }
    });
    for(const edge of edges)for(const a of frontAnchors(liveContour(),edge.index,thickness())) {
      if(a.type!=='partition')continue;
      const p=pointAt(edge,a.s),off=7/state.view.s;
      const x=p.x-edge.inward.x*off,y=p.y-edge.inward.y*off;
      if(out.some(h=>h.edge===edge.index&&Math.hypot(h.x-x,h.y-y)<0.2))continue;
      out.push({x,y,partIndex:a.partition,edge:edge.index,s0:a.side==='before'?0:a.s,s1:a.side==='before'?a.s:edge.length,side:a.side});
    }
    return out;
  }

  // ── Коммиты ──────────────────────────────────────────────────────────────────
  // refit — геометрия контура изменилась (пресет, замыкание, вершины): вписываем её в вид.
  // Важно: фит строго ПОСЛЕ коммита — иначе вид подгоняется под старые точки
  // (для пустой доски — под рамку по умолчанию), и новый контур обрезается краем.
  function apply(next, selection = null, { refit = false, note = '' } = {}) {
    state.panelError = '';
    state.panelNote = note;
    state.sel = selection;
    // input уже применил число; повторный change при потере фокуса не должен
    // пересоздавать SVG/тулбар между pointerdown и click по кнопке пресета.
    if(JSON.stringify(next)===JSON.stringify(contour()))return;
    commit(next);
    if (refit) { fitView(); render(); }
  }
  function closeDraft() {
    if (!state.draft || state.draft.length < 3) { state.panelError = 'Нужно минимум три точки.'; render(); renderPanel(); return; }
    const points = normalizePoints(state.draft);
    const next = { ...(contour() ?? {}), points, countertop: contour()?.countertop ?? { overhang: 0, radii: {}, pairs: [] }, frontEdges: contour()?.frontEdges ?? [], openEdges: contour()?.openEdges ?? [], doors: contour()?.doors ?? [], partitions: contour()?.partitions ?? [], shelves: contour()?.shelves ?? [] };
    state.draft = null;
    state.tool = 'edit';
    apply(next, null, { refit: true });
  }
  const cancelDraft = () => { state.draft = null; state.cursor = null; render(); renderPanel(); };

  // ── События ──────────────────────────────────────────────────────────────────
  // Клик по тулбару/подсказке не должен создавать вершины и запускать тяги:
  // тулбар лежит внутри host, поэтому события фильтруем по цели.
  const onChrome = e => !!(e.target.closest?.('.ce-toolbar, .ce-hint, button, input, select, label, a'));
  function onPointerDown(e) {
    if (onChrome(e)) return;
    // Панорамирование: средняя/правая кнопка — откуда угодно; левая — по пустому месту
    // (короткий клик по пустоте, как и раньше, снимает выделение).
    const w0 = clientToWorld(e);
    // Кругляши-гиды у перегородки — только ориентиры для вписывания дверей: клики
    // по ним ни к чему не приводят (не ставят двери и не плодят перегородки).
    if (hitGapHandle(w0) && !e.target.closest?.('[data-ce-door]')) return;
    const wantPan = e.button === 1 || e.button === 2
      || (e.button === 0 && state.tool !== 'draw' && state.tool !== 'shelf' && !state.draft
        && !hitVertex(w0) && !hitDoor(w0) && !hitEdge(w0) && !hitPartition(w0)
        && !(state.tool==='backwall'&&hitAutoChamfer(w0)!==null)
        && !(state.tool==='edit'&&hitShelfZone(w0))
        // Кругляши столешницы — тоже цель тяги, а не панорамы.
        && !(state.tool==='edit'&&hitTopCorner(w0)));
    if (wantPan) {
      state.pan = { sx: e.clientX, sy: e.clientY, ox: state.view.ox, oy: state.view.oy, moved: false, button: e.button };
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    const w = clientToWorld(e);
    if (state.tool === 'draw') {
      const hit = hitVertex(w);
      if (hit?.first) { closeDraft(); return; }
      const p = { x: snap(w.x), y: snap(w.y) };
      state.draft ??= [];
      state.draft.push(p);
      render(); renderPanel();
      return;
    }
    if (state.tool === 'doors' || state.tool === 'facade') {
      const addingFixed=state.tool==='facade';
      const hd = hitDoor(w);
      if (hd) {
        const d = contour()?.doors?.[hd.index];
        state.doorDrag = { index: hd.index, mode: hd.mode, moved: false, grabOffset: hd.mode === 'move' && d ? hd.s - d.start : 0 };
        state.sel = { type: 'door', index: hd.index };
        render(); renderPanel();
        return;
      }
      // Клик по линии перегородки — просьба поставить дверь в ближайший её промежуток
      // (кругляши рядом — только ориентиры, они сами не кликабельны).
      const hp = hitPartition(w);
      if (hp) {
        const handles = gapHandles(edgesOf(pts())).filter(h => h.partIndex === hp.index);
        if (handles.length) {
          let best = handles[0], bestD = Infinity;
          for (const h of handles) {
            const dist = Math.hypot(w.x - h.x, w.y - h.y);
            if (dist < bestD) { bestD = dist; best = h; }
          }
          const width = best.s1 - best.s0;
          if (width >= DOOR_MIN) {
            const res = placeDoor(contour(), best.edge, (best.s0 + best.s1) / 2, Math.round(width), thickness());
            if (res.ok) {
              if(addingFixed){res.contour.doors[res.index].kind='fixed';res.contour.frontPanels=false;}
              apply(res.contour, { type: 'door', index: res.index }, {
                note: `Дверь встала в промежуток ${Math.round(width)} мм у перегородки: полотно с зазорами 2 мм до граней и соседних дверей.`
              });
              state.tool = 'edit';
              render(); renderPanel();
              return;
            }
          }
        }
      }
      const he = hitEdge(w);
      if (he) {
        const edges = edgesOf(pts());
        const edge = edges[he.index];
        const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
        const res = placeDoor(contour(), he.index, s, DOOR_DEFAULT, thickness());
        if (!res.ok) { state.panelError = res.reason; render(); renderPanel(); return; }
        if(addingFixed){res.contour.doors[res.index].kind='fixed';res.contour.frontPanels=false;}
        apply(res.contour, { type: 'door', index: res.index });
        // После появления двери на доске режим сам становится «Правка» — полотно
        // сразу можно тянуть, не создавая случайно новые двери.
        state.tool = 'edit';
        render(); renderPanel();
        return;
      }
      state.sel = null;
      render(); renderPanel();
      return;
    }
    // Режим «Перегородка»: клик по ребру ставит перегородку перпендикулярно ему.
    if (state.tool === 'partition') {
      const he = hitEdge(w);
      if (!he) { state.sel = null; render(); renderPanel(); return; }
      const edges = edgesOf(pts());
      const edge = edges[he.index];
      const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
      const res = placePartition(contour(), he.index, Math.round(s), thickness());
      if (!res.ok) { state.panelError = res.reason; render(); renderPanel(); return; }
      state.panelNote = res.clamped
        ? `Позиция ограничена: перегородка встала на ${Math.round(res.contour.partitions[res.index].offset)} мм (мешают двери или соседние перегородки).`
        : '';
      apply(res.contour, { type: 'partition', index: res.index });
      return;
    }
    // Режим «Задняя стенка»: клик по заднему ребру добавляет/снимает стенку этого ребра
    // (у Г-образной тумбы задние стены ставят по ребрам, а не разом).
    if (state.tool === 'backwall') {
      const auto=hitAutoChamfer(w);
      if(auto!==null){toggleAutoChamfer(auto);return;}
      const he = hitEdge(w);
      if (!he) { state.sel = null; render(); renderPanel(); return; }
      const c = structuredClone(contour());
      const role = edgeRoleOf(c, he.index),edge=edgesOf(pts())[he.index];
      const bevel=(c.countertop?.pairs??[]).some(pr=>Number(pr[0])===he.index)||Math.abs(edge.dir.x*edge.dir.y)>0.001;
      if(role!=='back'&&(!bevel||role==='front'||role==='open')){state.panelError='Выберите заднее ребро или скос корпуса.';renderPanel();return;}
      if(bevel){
        const selected=(c.bevelBackEdges??[]).includes(he.index);
        c.bevelBackEdges=selected?c.bevelBackEdges.filter(i=>i!==he.index):[...(c.bevelBackEdges??[]),he.index];
        // Для снятия стенки применяется обычная ветка ниже; роль корпуса восстановится.
      }
      const list = Array.isArray(c.backWallEdges) ? c.backWallEdges.map(Number) : [];
      const has = list.includes(he.index);
      c.backWallEdges = has ? list.filter(j => j !== he.index) : [...list, he.index];
      c.backWallOrder = (c.backWallOrder ?? list).filter(j=>c.backWallEdges.includes(j));
      if(!has && !c.backWallOrder.includes(he.index))c.backWallOrder.push(he.index);
      state.panelNote = has
        ? `Задняя стенка ребра ${he.index + 1} снята.`
        : `Задняя стенка поставлена на ребро ${he.index + 1}.`;
      if (!has) enableBackWall?.();
      apply(c, { type: 'edge', index: he.index });
      return;
    }
    // Режим «Полка»: клик по половине корпуса (секции) ставит полку именно туда.
    // Скрипт ждёт клика: при перегородке выбор половины — за оператором.
    if (state.tool === 'shelf') {
      const target = pointInShape(w,pts())?nearestShelfTarget(w):null;
      if (!target) { state.panelError = 'Кликните внутри секции корпуса — полка встанет в эту половину.'; render(); renderPanel(); return; }
      const gap = Number(getShelfGap?.()) || 0;
      const existing=shelfShapes().find(s=>pointInShape(w,s.poly));
      let res;
      if(existing){
        const next=structuredClone(contour()),zone=next.shelves[existing.zone];
        zone.heights=[...(zone.heights??[]),Math.max(...(zone.heights??[]),0)+400];
        res={ok:true,contour:next,index:existing.zone,extended:true,span:target.span};
      }else{
        res=placeShelfZone(contour(),target.edge,target.s,thickness(),gap);
        if(res.ok&&res.extended){
          const old=contour().shelves[res.index],next=structuredClone(contour());
          next.shelves.push({...structuredClone(old),heights:[450]});
          res={ok:true,contour:next,index:next.shelves.length-1,extended:false,span:target.span};
        }
      }
      if (!res.ok) { state.panelError = res.reason; render(); renderPanel(); return; }
      state.panelError = '';
      const addedZone=res.contour.shelves[res.index];
      addedZone.itemSettings??=[];
      addedZone.itemSettings[addedZone.heights.length-1]={removable:false,order:Math.max(-1,...shelfItems(contour().shelves).map(e=>e.order))+1};
      if(!res.extended){
        const zone=res.contour.shelves[res.index];zone.pick={x:w.x,y:w.y};
        zone.pickSides=(contour().partitions??[]).map((q,index)=>{
          const e=edgesOf(pts())[q.edge],a=pointAt(e,q.offset),d=e.inward;
          return {index,edge:q.edge,side:Math.sign((w.x-a.x)*-d.y+(w.y-a.y)*d.x)||1};
        });
      }
      state.panelNote = res.extended
        ? `Добавлена полка в секцию ${Math.round(res.span.s0)}–${Math.round(res.span.s1)} мм ребра ${target.edge + 1}.`
        : `Полка встала в секцию ${Math.round(res.span.s0)}–${Math.round(res.span.s1)} мм ребра ${target.edge + 1}.`;
      apply(res.contour, { type: 'shelfzone', index: res.index });
      const zi=res.index,item=res.contour.shelves[zi].heights.length-1;
      window.requestAnimationFrame(()=>{
        const card=panelHost.querySelector(`[data-shelf-item][data-zone="${zi}"][data-item="${item}"]`),pane=panelHost.closest('.left-panel');
        if(!card||!pane)return;const a=card.getBoundingClientRect(),b=pane.getBoundingClientRect();
        const delta=a.bottom>b.bottom?a.bottom-b.bottom+12:a.top<b.top?a.top-b.top-12:0;
        if(delta){if(pane.scrollTo)pane.scrollTo({top:pane.scrollTop+delta,behavior:'smooth'});else pane.scrollTop+=delta;}
      });
      return;
    }
    if (state.tool === 'cut') {
      // Инструмент «Срез 2×45°»: клик по вершине — прямой срез угла СТОЛЕШНИЦЫ
      // (корпус остаётся острым), две ручки двигаются независимо.
      const hv = e.target.closest?.('[data-ce-door]') ? null : hitVertex(w);
      if (hv?.index === undefined) return;
      const i = hv.index;
      const c = contour();
      if (cornerEditOf(c, i)) { state.tool = 'edit'; state.sel = { type: 'topcorner', vertex: i }; render(); renderPanel(); return; }
      if ((c?.countertop?.pairs ?? []).some(pr => Number(pr[0]) === i || Number(pr[1]) === i)) {
        state.panelError = 'Угол уже в паре «как один» — снимите закругление в свойствах вершины, затем ставьте срез.';
        render(); renderPanel(); return;
      }
      const room = topCornerRoom(c, i);
      const leg = Math.round(Math.max(20, Math.min(100, Math.min(room.prevLen, room.nextLen) / 3)));
      const res = setTopCorner(c, i, { type: 'cut', legA: leg, legB: leg });
      state.tool = 'edit';
      state.panelNote = `Срез 2×45°: катеты по ${leg} мм. Тяните кругляши независимо — углы среза меняются.`;
      apply(res.contour, { type: 'topcorner', vertex: i });
      return;
    }
    if (state.tool === 'edit') {
      // Ручки углов столешницы — первыми: у маленького радиуса они совпадают с вершиной
      // на экране, и тянуть нужно именно кругляш столешницы, а не угол корпуса.
      const ht = hitTopCorner(w);
      if (ht) {
        const h = ht.handle;
        state.drag = { type: 'topcorner', vertex: h.source, which: ht.which, handle: h, moved: false };
        state.sel = h.mode === 'pair' ? { type: 'pair', a: h.source, b: (h.source + 1) % pts().length }
          : h.mode === 'radius' ? { type: 'vertex', index: h.source }
          : { type: 'topcorner', vertex: h.source };
        render(); renderPanel();
        return;
      }
      // Двери ПЕРЕД вершинами: у внутреннего угла ручка двери стоит на вершине контура,
      // и тянуть нужно полотно, а не двигать угол корпуса (жалоба ТЗ v9).
      const hd = hitDoor(w);
      if (hd) {
        const d = contour()?.doors?.[hd.index];
        state.doorDrag = { index: hd.index, mode: hd.mode, moved: false, grabOffset: hd.mode === 'move' && d ? hd.s - d.start : 0 };
        state.sel = { type: 'door', index: hd.index };
        render(); renderPanel();
        return;
      }
      const hv = e.target.closest?.('[data-ce-door]') ? null : hitVertex(w);
      if (hv?.index !== undefined && hv.index !== undefined) {
        state.drag = { index: hv.index, moved: false };
        state.sel = { type: 'vertex', index: hv.index };
        render(); renderPanel();
        return;
      }
      // Дверь на доске — тоже цель в режиме правки: клик выбирает её и открывает поля размера.
      // Перегородка — самостоятельный объект: клик выбирает её и позволяет тянуть вдоль ребра.
      const hp = hitPartition(w);
      if (hp) {
        const q = (state.livePartitions ?? contour()?.partitions)?.[hp.index];
        state.partDrag = { index: hp.index, moved: false, grabOffset: q ? hp.s - q.offset : 0 };
        state.sel = { type: 'partition', index: hp.index };
        render(); renderPanel();
        return;
      }
      // Зона полок — тоже объект чертежа: выбирается кликом, удаляется клавишей Delete.
      const hz = hitShelfZone(w);
      if (hz) {
        state.sel = { type: 'shelfzone', index: hz.index };
        render(); renderPanel();
        return;
      }
      const he = hitEdge(w);
      state.sel = he ? { type: 'edge', index: he.index } : null;
      render(); renderPanel();
      return;
    }
    if (state.tool === 'pair') {
      const hv = e.target.closest?.('[data-ce-door]') ? null : hitVertex(w);
      if (hv?.index === undefined) return;
      const i = hv.index;
      const list = pts();
      const n = list.length;
      // Вершина уже в паре — просто показываем её панель.
      const existing = (contour()?.countertop?.pairs ?? []).findIndex(pr => Number(pr[0]) === i || Number(pr[1]) === i);
      if (existing >= 0) {
        const pr = contour().countertop.pairs[existing];
        state.sel = { type: 'pair', a: Number(pr[0]), b: Number(pr[1]) };
        state.pairPick = null;
        render(); renderPanel();
        return;
      }
      // У готового диагонального скоса используем его два конца, не режем следующий
      // угол. Обе вершины имеют половину поворота (например, 45° + 45°).
      for (const a of [i, (i - 1 + n) % n]) {
        const b = (a + 1) % n;
        if (b === 0 || n < 5) continue;
        const P = list[(a - 1 + n) % n], A = list[a], B = list[b], Q = list[(b + 1) % n];
        const dotDir = (p,q,r) => {
          const ux=q.x-p.x, uy=q.y-p.y, vx=r.x-q.x, vy=r.y-q.y;
          return (ux*vx+uy*vy)/(Math.hypot(ux,uy)*Math.hypot(vx,vy));
        };
        if (Math.abs(dotDir(P,A,B) - Math.SQRT1_2) > 0.02 || Math.abs(dotDir(A,B,Q) - Math.SQRT1_2) > 0.02) continue;
        const info = pairInfo(list,a);
        if (!Number.isFinite(info.pinnedR)) continue;
        const next = structuredClone(contour());
        next.countertop ??= { radii: {}, pairs: [] };
        next.countertop.radii ??= {};
        next.countertop.pairs ??= [];
        next.countertop.radii[a] = info.pinnedR; next.countertop.radii[b] = info.pinnedR;
        next.countertop.pairs.push([a,b]);
        next.countertop.roundingMode = 'tangent';
        state.tool = 'edit';
        apply(next, { type:'pair', a, b });
        return;
      }
      // Острая вершина: один клик превращает угол в две вершины со скосом и дугой,
      // не выходящей за ширину смежных сторон (пара «как один» с закреплённым радиусом).
      const auto = createCornerRounding(contour(), i);
      if (!auto.ok) { state.panelError = auto.reason; render(); renderPanel(); return; }
      state.pairPick = null;
      // После появления пары на доске режим сам становится «Правка»: две новые вершины
      // сразу тянутся мышью, радиус сопряжения растёт с расстоянием между ними.
      state.tool = 'edit';
      state.sel = { type: 'pair', a: auto.a, b: auto.b };
      apply(auto.contour, { type: 'pair', a: auto.a, b: auto.b }, { refit: true, note: `Дуга R${Math.round(auto.radius)}: тяните одну из двух точек — вторая движется симметрично.` });
      return;
    }
  }

  function lineIntersect(p1, d1, p2, d2) {
    const D = d1.x * d2.y - d1.y * d2.x;
    if (Math.abs(D) < 1e-9) return null;
    const t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / D;
    return { point: { x: p1.x + d1.x * t, y: p1.y + d1.y * t } };
  }
  // Клик по кругляшу: дверь на весь свободный промежуток. Полотно посчитается
  // движком с зазорами 2 мм (doorGap/doorInsetGap) и не выйдет за грани перегородки.
  // (кругляши-гиды у перегородок больше не кликабельны — двери ставятся в режиме «Двери»)



  function onPointerMove(e) {
    if (state.pan) {
      // Панорама двигает вид; после порога это уже не клик, а перенос.
      const dx = e.clientX - state.pan.sx, dy = e.clientY - state.pan.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) { state.pan.moved = true; state.view.userAdjusted = true; }
      const rect = host.querySelector('[data-ce-svg]')?.getBoundingClientRect();
      const k = state.view.W / (rect?.width || state.view.W);
      state.view.ox = state.pan.ox + dx * k;
      state.view.oy = state.pan.oy + dy * k;
      render();
      return;
    }
    if (onChrome(e)) return;
    const w = clientToWorld(e);
    state.cursor = { x: snap(w.x), y: snap(w.y) };
    if (state.doorDrag) {
      const edges = pts().length >= 3 ? edgesOf(pts()) : [];
      const c = contour();
      const edge = edges?.[c?.doors?.[state.doorDrag.index]?.edge];
      if (edge) {
        const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
        const mode=state.doorDrag.mode,index=state.doorDrag.index;
        const magnet=mode==='move'?null:magnetFront(c,index,mode,s,thickness(),14/state.view.s);
        const res = mode === 'move'
          ? moveDoor(c,index,s-state.doorDrag.grabOffset,thickness(),8/state.view.s)
          : resizeDoor(c,index,mode,magnet.s,thickness(),0);
        if (res.ok) {
          const door=res.contour.doors[index];door.anchors??={};
          if(mode!=='move' && magnet.anchor && Math.abs(door[mode]-magnet.s)<0.15)door.anchors[mode]=magnet.anchor;
          if(mode==='move')for(const side of ['start','end']){
            const m=magnetFront(res.contour,index,side,door[side],thickness(),8/state.view.s);
            if(m.anchor && Math.abs(m.s-door[side])<0.15)door.anchors[side]=m.anchor;
          }
          state.magnet=magnet?.anchor?{edge:door.edge,s:door[mode]}:null;
          state.doorDrag.moved = true; state.liveDoors = res.contour.doors; state.panelError = '';
        }
        else { state.panelError = res.reason; }
      }
      render();
      return;
    }
    if (state.partDrag) {
      const edges = pts().length >= 3 ? edgesOf(pts()) : [];
      const c = contour();
      const edge = edges?.[c?.partitions?.[state.partDrag.index]?.edge];
      if (edge) {
        const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
        const res = movePartition(liveContour(), state.partDrag.index, s - state.partDrag.grabOffset, thickness());
        if (res.ok) { state.partDrag.moved = true; state.livePartitions = res.contour.partitions; state.panelError = ''; }
        else { state.panelError = res.reason; }
      }
      render();
      return;
    }
    // Призрак перегородки в режиме установки: перпендикуляр к ребру под курсором.
    if (state.tool === 'partition') {
      const he = pts().length >= 3 ? hitEdge(w) : null;
      if (he && !(contour()?.openEdges ?? []).includes(he.index)) {
        const edge = edgesOf(pts())[he.index];
        state.partHover = { edge: he.index, offset: Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y)) };
      } else state.partHover = null;
      render();
      return;
    }
    if (state.tool === 'doors') {
      const he = pts().length >= 3 ? hitEdge(w) : null;
      if (he && !(contour()?.openEdges ?? []).includes(he.index)) {
        const edge = edgesOf(pts())[he.index];
        state.hover = { edge: he.index, s: Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y)) };
      } else state.hover = null;
      render();
      return;
    }
    if (state.drag) {
      // Тяга ручек угла столешницы. Геометрия — из ручки (базовый угол столешницы со
      // свесом): срез — проекция курсора на смежные рёбра (катеты независимы);
      // скругление — радиус по катету; пара «как один» — радиальная тяга: солвер
      // подбирает катеты корпуса так, чтобы дуга столешницы получила целевой радиус.
      if (state.drag.type === 'topcorner') {
        const h = state.drag.handle ?? {};
        if (h.type === 'cut' && h.corner) {
          const legA = Math.max(1, Math.min(dot(sub(w, h.corner), h.dirA), h.maxA));
          const legB = Math.max(1, Math.min(dot(sub(w, h.corner), h.dirB), h.maxB));
          const nextEdit = { type: 'cut', legA: state.drag.which === 'a' ? legA : Number(h.legA), legB: state.drag.which === 'b' ? legB : Number(h.legB) };
          state.liveCorners = { ...(state.liveCorners ?? contour()?.countertop?.corners ?? {}), [h.source]: nextEdit };
          state.drag.moved = true;
          state.panelNote = `Срез угла: катеты ${Math.round(nextEdit.legA)} и ${Math.round(nextEdit.legB)} мм — ручки независимы.`;
          render();
          return;
        }
        if (h.type === 'round' && h.mode === 'pair') {
          const R0 = Math.hypot(w.x - h.cx, w.y - h.cy);
          if (h.tangent) {
            const res = setPairTopRadius(contour(), h.source, R0);
            if (res.ok) {
              state.drag.moved = true;
              state.drag.result = { kind: 'pair', contour: res.contour };
              state.livePoints = res.contour.points;
              state.liveRounded = res.contour;
              state.panelNote = res.clamped
                ? `Дуга «как один»: R${Math.round(res.radius)} мм — предел геометрии угла.`
                : `Дуга «как один»: R${Math.round(res.radius)} мм — катеты скоса ${Math.round(res.leg)} мм.`;
            }
          } else {
            const R = Math.round(Math.max(h.minR ?? 2, R0) * 10) / 10;
            const b = (h.source + 1) % pts().length;
            state.drag.moved = true;
            state.drag.result = { kind: 'pairR', a: h.source, b, R };
            state.liveRadii = { ...(state.liveRadii ?? {}), [h.source]: R, [b]: R };
            state.panelNote = `Дуга «как один»: радиус ${R} мм применён к столешнице.`;
          }
          render();
          return;
        }
        if (h.type === 'round' && h.corner) {
          // Катет по проекции на смежное ребро базы (столешницы), радиус — из угла.
          const dir = state.drag.which === 'a' ? h.dirA : h.dirB;
          const leg = Math.max(1, Math.min(dot(sub(w, h.corner), dir), Math.min(h.maxA, h.maxB)));
          const R = Math.round(leg * Math.abs(Math.tan(h.beta / 2)) * 10) / 10;
          const maxR = Math.round(h.maxR * 10) / 10;
          const Rc = Math.min(R, maxR);
          if (h.mode === 'radius') {
            state.drag.moved = true;
            state.drag.result = { kind: 'radius', index: h.source, R: Rc };
            state.liveRadii = { ...(state.liveRadii ?? {}), [h.source]: Rc };
            state.panelNote = `Скругление столешницы: R${Math.round(Rc)} мм — корпус остаётся острым.`;
          } else {
            state.liveCorners = { ...(state.liveCorners ?? contour()?.countertop?.corners ?? {}), [h.source]: { type: 'round', radius: Rc } };
            state.drag.moved = true;
            state.panelNote = `Скругление столешницы: R${Math.round(Rc)} мм (корпус остаётся острым), катет ${Math.round(leg)} мм.`;
          }
          render();
          return;
        }
      }
      const p = { x: snap(w.x), y: snap(w.y) };
      const cur = pts()[state.drag.index];
      // Вершина пары «как один» тянется СИММЕТРИЧНО: обе вершины держат равные катеты,
      // радиус дуги сопряжения растёт с расстоянием между ними («чем дальше — тем больше»).
      const pair = (contour()?.countertop?.pairs ?? []).find(pr => Number(pr[0]) === state.drag.index || Number(pr[1]) === state.drag.index);
      if (pair) {
        const a = Number(pair[0]);
        const list = pts(), n = list.length;
        const A = list[a], B = list[(a + 1) % n];
        const prev = list[(a - 1 + n) % n], next = list[(a + 2) % n];
        const corner = lineIntersect(prev, { x: A.x - prev.x, y: A.y - prev.y }, B, { x: next.x - B.x, y: next.y - B.y });
        if (corner) {
          const leg = Math.hypot(p.x - corner.point.x, p.y - corner.point.y);
          const res = setPairLegs(structuredClone(contour()), a, leg);
          if (res.ok) {
            state.drag.moved = true;
            state.livePoints = res.contour.points;
            state.liveRounded = res.contour;
            state.panelNote = `Сопряжение: катеты ${Math.round(res.leg)} мм, радиус ≈ ${Math.round(res.radius)} мм. Тяните дальше — радиус растёт.`;
          }
        }
        render();
        return;
      }
      if (cur && (cur.x !== p.x || cur.y !== p.y)) {
        state.drag.moved = true;
        const next = structuredClone(contour());
        next.points[state.drag.index] = p;
        state.livePoints = next.points; // черновое положение до отпускания
      }
      render();
      return;
    }
    if (state.draft) render();
  }
  function onPointerUp(e) {
    if (state.pan) {
      const wasLeft = state.pan.button === 0;
      const moved = state.pan.moved;
      state.pan = null;
      // Короткий клик по пустому месту (без движения) в режимах правки снимает выделение.
      if (wasLeft && !moved && state.tool !== 'draw') { state.sel = null; render(); renderPanel(); }
      return;
    }
    if (onChrome(e)) return;
    if (state.doorDrag) {
      if (state.doorDrag.moved && state.liveDoors) {
        const next = structuredClone(contour());
        next.doors = state.liveDoors;
        const sel = { type: 'door', index: state.doorDrag.index };
        state.doorDrag = null;
        state.magnet=null;
        state.liveDoors = null;
        apply(next, sel);
        return;
      }
      state.doorDrag = null;
      state.magnet=null;
      state.liveDoors = null;
      render(); renderPanel();
      return;
    }
    if (state.partDrag) {
      if (state.partDrag.moved && state.livePartitions) {
        const next = structuredClone(contour());
        next.partitions = state.livePartitions;
        const sel = { type: 'partition', index: state.partDrag.index };
        state.partDrag = null;
        state.livePartitions = null;
        apply(next, sel);
        return;
      }
      state.partDrag = null;
      state.livePartitions = null;
      render(); renderPanel();
      return;
    }
    if (state.drag) {
      if (state.drag.type === 'topcorner') {
        const h = state.drag.handle ?? {};
        const sel = h.mode === 'pair' ? { type: 'pair', a: h.source, b: (h.source + 1) % pts().length }
          : h.mode === 'radius' ? { type: 'vertex', index: h.source }
          : { type: 'topcorner', vertex: h.source };
        const note = state.drag.moved ? (state.panelNote ?? '') : '';
        let next = null;
        if (state.drag.moved && state.drag.result?.kind === 'pair') {
          next = structuredClone(state.drag.result.contour);
        } else if (state.drag.moved && state.drag.result?.kind === 'pairR') {
          next = structuredClone(contour());
          next.countertop ??= { overhang: 0, radii: {}, pairs: [] };
          next.countertop.radii ??= {};
          next.countertop.radii[state.drag.result.a] = state.drag.result.R;
          next.countertop.radii[state.drag.result.b] = state.drag.result.R;
        } else if (state.drag.moved && state.drag.result?.kind === 'radius') {
          next = structuredClone(contour());
          next.countertop ??= { overhang: 0, radii: {}, pairs: [] };
          next.countertop.radii ??= {};
          next.countertop.radii[state.drag.result.index] = state.drag.result.R;
        } else if (state.liveCorners) {
          next = structuredClone(contour());
          next.countertop ??= { overhang: 0, radii: {}, pairs: [] };
          next.countertop.corners = state.liveCorners;
        }
        state.drag = null;
        state.liveCorners = null;
        state.liveRadii = null;
        state.livePoints = null;
        state.liveRounded = null;
        state.panelNote = '';
        if (next) apply(next, sel, { note, refit: h.mode === 'pair' });
        else { render(); renderPanel(); }
        return;
      }
      if (state.drag.moved && state.livePoints) {
        const next = structuredClone(state.liveRounded ?? contour());
        state.liveRounded = null;
        next.points = state.livePoints;
        state.livePoints = null;
        const sel = { type: 'vertex', index: state.drag.index };
        state.drag = null;
        apply(next, sel, { refit: true });
        return;
      }
      state.drag = null;
      state.livePoints = null;
      state.liveRounded = null;
      render(); renderPanel();
    }
  }
  function onDoubleClick(e) {
    if (onChrome(e)) return;
    if (state.tool !== 'edit') return;
    const w = clientToWorld(e);
    const he = hitEdge(w);
    if (!he) return;
    const edges = edgesOf(pts());
    const edge = edges[he.index];
    const s = Math.max(0, Math.min(edge.length, (w.x - edge.a.x) * edge.dir.x + (w.y - edge.a.y) * edge.dir.y));
    const res = insertVertexOnEdge(contour(), he.index, s);
    if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
    apply(res.contour, { type: 'vertex', index: he.index + 1 }, { refit: true });
  }
  function onKeyDown(e) {
    const tag = (e.target?.tagName ?? '').toLowerCase();
    if (['input', 'select', 'textarea'].includes(tag)) return;
    if (e.key === 'Enter' && state.tool === 'draw' && state.draft) { e.preventDefault(); closeDraft(); }
    if (e.key === 'Escape') { if (state.draft) cancelDraft(); else { state.sel = null; state.pairPick = null; render(); renderPanel(); } }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      // Delete удаляет выбранный на чертеже объект: вершину, дверь, перегородку, зону
      // полок. Боковины, столешница и дно на чертеже не выбираются — их не удалить.
      const sel = state.sel;
      if (sel?.type === 'vertex') {
        e.preventDefault();
        const res = deleteVertex(contour(), sel.index);
        if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
        apply(res.contour, null, { refit: true });
      } else if (sel?.type === 'door') {
        e.preventDefault();
        const res = removeDoor(contour(), sel.index);
        if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
        apply(res.contour, null);
      } else if (sel?.type === 'partition') {
        e.preventDefault();
        const res = removePartition(contour(), sel.index);
        if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
        apply(res.contour, null);
      } else if (sel?.type === 'shelfzone') {
        e.preventDefault();
        const res = removeShelfZone(contour(), sel.index);
        if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
        apply(res.contour, null);
      }
    }
  }

  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerup', onPointerUp);
  host.addEventListener('pointercancel', () => { state.pan = null; });
  // Окно изменили — доска другого размера: перерисовка (при заметной разнице подгонит вид).
  window.addEventListener('resize', () => render());
  host.addEventListener('dblclick', onDoubleClick);
  host.addEventListener('contextmenu', e => { if (!onChrome(e)) e.preventDefault(); });
  // Зум колесом — вокруг точки под курсором; ручки при этом держат размер на экране.
  host.addEventListener('wheel', e => {
    if (onChrome(e)) return;
    e.preventDefault();
    const px = clientToViewPx(e);
    zoomAt(px.x, px.y, e.deltaY < 0 ? 1.15 : 1 / 1.15);
    render();
  }, { passive: false });
  document.addEventListener('keydown', onKeyDown);

  // Делегирование кнопок тулбара и панели.
  host.addEventListener('click', e => {
    const tool = e.target.closest('[data-ce-tool]');
    if (tool) { setTool(tool.dataset.ceTool); return; }
    if (e.target.closest('[data-ce-fit]')) { fitView(); render(); renderPanel(); return; }
    if (e.target.closest('[data-ce-close]')) { closeDraft(); return; }
    if (e.target.closest('[data-ce-cancel]')) { cancelDraft(); return; }
    if (e.target.closest('[data-ce-preset]')) {
      const kind = e.target.closest('[data-ce-preset]').dataset.cePreset;
      const preset = {
        rectangle: () => PRESETS.rectangle(800, 450),
        lshape: () => PRESETS.lshape(900, 900, 450),
        nook: () => PRESETS.nookDiagonal(900, 900, 450, 150)
      }[kind];
      if (!preset) return;
      const base = contour() ?? {};
      state.draft = null;   // пресет заменяет всё начерченное — черновик сбрасываем
      // Пресет — «начать с этой фигурой»: двери, перегородки, полки, радиусы и пометки рёбер
      // относятся к прежней геометрии, на новую не переносятся (индексы рёбер меняются).
      // Роли рёбер пресета задают начальный скелет: боковины — в торцах (у Г-образной —
      // по одной в концах буквы Г), длинные рёбра вдоль стен — задние.
      apply({ ...base, points: preset(), countertop: { overhang: base.countertop?.overhang ?? 0, radii: {}, pairs: [] }, frontEdges: [], openEdges: [], backWallEdges: kind === 'rectangle' ? undefined : [], backWallOrder: [], edgeRoles: { ...presetRoles(kind) }, doors: [], partitions: [], shelves: [] }, null, { refit: true });
      state.tool = 'edit';
      return;
    }
  });
  // Изменения полей панели (длина ребра, радиусы, свес и т.д.).
  panelHost?.addEventListener('input', e => { onPanelInput(e); });
  panelHost?.addEventListener('click', e => { onPanelClick(e); });
  panelHost?.addEventListener('change', e => { onPanelInput(e); });
  // Фокус покинул панель — можно наверстать отложенную пересборку (пропущенную, пока шёл набор).
  panelHost?.addEventListener('focusout', () => {
    setTimeout(() => { if (!panelHost.contains(window.document.activeElement)) renderPanel(); },0);
  });

  function setTool(tool) {
    state.tool = tool;
    if (tool !== 'draw') state.draft = null;
    state.pairPick = null;
    state.hover = null;
    state.doorDrag = null;
    state.liveDoors = null;
    render(); renderPanel();
  }

  // ── Отрисовка чертежа ────────────────────────────────────────────────────────
  const f1 = v => Math.round(v * 10) / 10;

  function gridSvg(W, H) {
    const tl = toWorld(0, 0), br = toWorld(W, H);
    // Адаптивная сетка: если клетки 50 мм мельче 7 px, рисуем линии через 250 мм,
    // иначе сетка превращается в серую кашу.
    const step = GRID * state.view.s < 7 ? GRID * 5 : GRID;
    const x0 = Math.floor(Math.min(tl.x, br.x) / step) * step, x1 = Math.ceil(Math.max(tl.x, br.x) / step) * step;
    const y0 = Math.floor(Math.min(tl.y, br.y) / step) * step, y1 = Math.ceil(Math.max(tl.y, br.y) / step) * step;
    let out = '';
    for (let x = x0; x <= x1; x += step) {
      const p = toPx({ x, y: 0 });
      const axis = x === 0;
      out += `<line x1="${p.x}" y1="0" x2="${p.x}" y2="${H}" stroke="${axis ? '#c9b8a6' : '#e4e7ea'}" stroke-width="${axis ? 1.4 : 1}"/>`;
    }
    for (let y = y0; y <= y1; y += step) {
      const p = toPx({ x: 0, y });
      const axis = y === 0;
      out += `<line x1="0" y1="${p.y}" x2="${W}" y2="${p.y}" stroke="${axis ? '#c9b8a6' : '#e4e7ea'}" stroke-width="${axis ? 1.4 : 1}"/>`;
    }
    return out;
  }

  function pathOf(points, close) {
    if (!points.length) return '';
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${f1(toPx(p).x)} ${f1(toPx(p).y)}`).join('');
    return close ? d + 'Z' : d;
  }

  function edgeLabel(edge) {
    const mid = { x: (edge.a.x + edge.b.x) / 2, y: (edge.a.y + edge.b.y) / 2 };
    // Ближе к ребру, чем подписи дверей (те вынесены на 38 px) — дверь во всю ширину
    // больше не накладывается на размер ребра: подписи идут «лестницей» в свою строку.
    const out = { x: mid.x + edge.inward.x * -16 / state.view.s, y: mid.y + edge.inward.y * -16 / state.view.s };
    const p = toPx(out);
    let ang = Math.atan2(edge.dir.y, edge.dir.x) * 180 / Math.PI;
    if (ang > 90 || ang < -90) ang += 180;
    const marked = contour()?.frontEdges?.includes(edge.index) ? ' · фронт' : (contour()?.openEdges?.includes(edge.index) ? ' · открыто' : '');
    return `<text x="${f1(p.x)}" y="${f1(p.y)}" transform="rotate(${f1(ang)} ${f1(p.x)} ${f1(p.y)})" text-anchor="middle" class="ce-dim">${Math.round(edge.length)}${marked}</text>`;
  }

  // Слой дверей (этап 3): полотно на ребре, открытая створка с дугой открывания
  // (в сторону улицы — наружу от корпуса), ручки границ, подпись ширины.
  function doorSvg(edges, forGhost = false) {
    const c = contour();
    const doors = forGhost ? [] : (c?.doors ?? []);
    let out = '';
    const drawSwing = (edge, d, col, opacity) => {
      const off = 6 / state.view.s;
      const outd = { x: -edge.inward.x, y: -edge.inward.y };
      const a = pointAt(edge, d.start), b = pointAt(edge, d.end);
      const A = toPx({ x: a.x + outd.x * off, y: a.y + outd.y * off });
      const B = toPx({ x: b.x + outd.x * off, y: b.y + outd.y * off });
      const hingeLeft = d.hinge !== 'right';
      const H = hingeLeft ? A : B, O = hingeLeft ? B : A;
      const L = Math.max(1, Math.hypot(O.x - H.x, O.y - H.y));
      const open = { x: H.x + outd.x * L, y: H.y + outd.y * L };
      const sweep = (O.x - H.x) * (open.y - H.y) - (O.y - H.y) * (open.x - H.x) > 0 ? 1 : 0;
      if(d.kind!=='fixed'){
      out += `<line x1="${f1(H.x)}" y1="${f1(H.y)}" x2="${f1(open.x)}" y2="${f1(open.y)}" stroke="${col}" stroke-width="1.3" opacity="${0.85 * opacity}"/>`;
      out += `<path d="M${f1(O.x)} ${f1(O.y)} A${f1(L)} ${f1(L)} 0 0 ${sweep} ${f1(open.x)} ${f1(open.y)}" fill="none" stroke="${col}" stroke-width="1.1" stroke-dasharray="4 3" opacity="${0.75 * opacity}"/>`;
      }
      return { A, B, outd };
    };
    doors.forEach((d0, index) => {
      const d = state.liveDoors?.[index] ?? d0;
      const edge = edges[d.edge];
      if (!edge) return;
      const sel = state.sel?.type === 'door' && state.sel.index === index;
      const col = sel ? '#b3541e' : '#1e7a46';
      const { A, B, outd } = drawSwing(edge, d, col, 1);
      out += `<line x1="${f1(A.x)}" y1="${f1(A.y)}" x2="${f1(B.x)}" y2="${f1(B.y)}" stroke="${col}" stroke-width="3.4" stroke-linecap="round" data-ce-door="${index}"/>`;
      for (const P of [A, B]) {
        out += `<circle cx="${f1(P.x)}" cy="${f1(P.y)}" r="${DOOR_HANDLE_R}" fill="#fff" stroke="${col}" stroke-width="1.4" data-ce-door="${index}"/>`;
      }
      const mid = toPx({
        x: (pointAt(edge, d.start).x + pointAt(edge, d.end).x) / 2 + outd.x * 38 / state.view.s,
        y: (pointAt(edge, d.start).y + pointAt(edge, d.end).y) / 2 + outd.y * 38 / state.view.s
      });
      let ang = Math.atan2(edge.dir.y, edge.dir.x) * 180 / Math.PI;
      if (ang > 90 || ang < -90) ang += 180;
      out += `<text x="${f1(mid.x)}" y="${f1(mid.y)}" transform="rotate(${f1(ang)} ${f1(mid.x)} ${f1(mid.y)})" text-anchor="middle" fill="${col}" font-size="11">${d.kind==='fixed'?'Фасад':'Дверь'} ${Math.round(d.end - d.start)}</text>`;
    });
    // Призрак новой двери — подсказка под курсором в режиме «Двери».
    if (!forGhost && (state.tool === 'doors'||state.tool==='facade') && state.hover && !state.doorDrag) {
      const edge = edges[state.hover.edge];
      if (edge) {
        let s0 = state.hover.s - DOOR_DEFAULT / 2, s1 = state.hover.s + DOOR_DEFAULT / 2;
        s0 = Math.max(0, s0); s1 = Math.min(edge.length, s1);
        if (s1 - s0 >= DOOR_MIN) {
          const ghost = { start: s0, end: s1, hinge: 'left',kind:state.tool==='facade'?'fixed':undefined };
          drawSwing(edge, ghost, '#1e7a46', 0.35);
        }
      }
    }
    return out;
  }

  // Расстояние по лучу от точки до границы полигона (для длины перегородки).
  function rayDepth(start, dir, poly) {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ex = b.x - a.x, ey = b.y - a.y;
      const D = dir.x * ey - dir.y * ex;
      if (Math.abs(D) < 1e-9) continue;
      const wx = a.x - start.x, wy = a.y - start.y;
      const t = (wx * ey - ex * wy) / D;         // вдоль луча
      const u = (dir.y * wx - dir.x * wy) / D;   // вдоль отрезка
      if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) best = t;
    }
    return best;
  }

  // Наполнение секций на плане (чтобы «+ Перегородка»/«+ Полка» имели видимый отклик):
  // перегородка — сплошная линия поперёк секции от ребра вглубь до противоположной панели;
  // полки — горизонтальная плоскость, на плане она видна как пунктирная полоса вдоль ребра
  // в своей зоне (между перегородками), с числом полок. У выбранной полки подсвечивается
  // «пол» секции — площадь, которую занимают её полки, а не только линия ребра.
  function contentsSvg(edges) {
    const c = liveContour();
    const poly = pts();
    if (!c || poly.length < 3) return '';
    let out = '';
    for(const shape of shelfShapes(c)){
      const selected=state.sel?.type==='shelfzone'&&state.sel.index===shape.zone;
      out+=`<path d="${pathOf(shape.poly,true)}" fill="rgba(179,84,30,${selected?'0.16':'0.06'})" stroke="${selected?'#b3541e':'#a28e78'}" stroke-width="${selected?2.4:1.2}" stroke-dasharray="7 5" data-ce-shelffloor="${shape.zone}"/>`;
    }
    // Призрак перегородки в режиме установки — перпендикуляр под курсором.
    if (state.tool === 'partition' && state.partHover && !state.partDrag && !(c.partitions??[]).some(q=>q.edge===state.partHover.edge&&Math.abs(q.offset-state.partHover.offset)<1)) {
      const edge = edges[state.partHover.edge];
      if (edge) {
        const start = pointAt(edge, state.partHover.offset);
        const depth = rayDepth(start, edge.inward, poly);
        if (Number.isFinite(depth)) {
          const a = toPx(start), b = toPx({ x: start.x + edge.inward.x * depth, y: start.y + edge.inward.y * depth });
          out += `<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="#3f4852" stroke-width="2" stroke-dasharray="6 4" opacity="0.6"/>`;
        }
      }
    }
    (c.partitions ?? []).forEach((q, pi) => {
      const edge = edges[q.edge];
      if (!edge) return;
      const start = pointAt(edge, q.offset);
      const depth = rayDepth(start, edge.inward, poly);
      if (!Number.isFinite(depth)) return;
      const a = toPx(start), b = toPx({ x: start.x + edge.inward.x * depth, y: start.y + edge.inward.y * depth });
      const selPart = state.sel?.type === 'partition' && state.sel.index === pi;
      const selEdge = !selPart && state.sel?.type === 'edge' && state.sel.index === q.edge;
      const col = selPart ? '#b3541e' : selEdge ? '#8a5a2b' : '#3f4852';
      const actual=partitionLines(liveContour());
      const lines=actual?actual.filter(l=>l.index===pi):[{start,end:{x:start.x+edge.inward.x*depth,y:start.y+edge.inward.y*depth}}];
      for(const line of lines){const A=toPx(line.start),B=toPx(line.end);
        out += `<line x1="${f1(A.x)}" y1="${f1(A.y)}" x2="${f1(B.x)}" y2="${f1(B.y)}" stroke="${col}" stroke-width="${selPart ? 3.4 : 2.4}" stroke-linecap="round" data-ce-partition="${pi}"/>`;
      }
      // Кругляши-гиды — только ориентиры для вписывания дверей в промежутки у перегородки.
      // Они не кликабельны: дверь ставится обычным способом в режиме «Двери».
      if (!state.partDrag) {
        for (const h of gapHandles(edges).filter(h => h.partIndex === pi)) {
          const p = toPx(h);
          out += `<circle cx="${f1(p.x)}" cy="${f1(p.y)}" r="${DOOR_HANDLE_R + 0.5}" fill="#fff" stroke="#1e7a46" stroke-width="1.4" opacity="0.75" data-ce-gap="${pi}:${h.edge}:${Math.round(h.s0)}:${Math.round(h.s1)}"><title>Ориентир: свободный промежуток ${Math.round(h.s1 - h.s0)} мм — дверь вписывается сюда с зазорами</title></circle>`;
        }
      }
    });
    for (const [zi, zone] of (c.shelves ?? []).entries()) {
      const edge = edges[zone.edge];
      if (!edge) continue;
      // Зона полок — промежуток ребра [s0, s1] (секция, выбранная кликом); старые данные
      // без s0/s1 занимают весь промежуток между перегородками.
      const cuts = [0, ...(c.partitions ?? []).filter(p => p.edge === zone.edge).map(p => p.offset).sort((a, b) => a - b), edge.length];
      const count = (zone.heights ?? []).filter(Number.isFinite).length;
      if (!count) continue;
      const off = 34; // отступ пунктира от ребра внутрь, мм
      const selEdge = state.sel?.type === 'edge' && state.sel.index === zone.edge;
      const selZone = state.sel?.type === 'shelfzone' && state.sel.index === zi;
      const col = selZone ? '#b3541e' : selEdge ? '#8a5a2b' : '#7c6a55';
      const z0 = Number.isFinite(zone.s0) ? zone.s0 : null;
      const z1 = Number.isFinite(zone.s1) ? zone.s1 : null;
      for (let k = 0; k < cuts.length - 1; k++) {
        let s0 = cuts[k] + 24, s1 = cuts[k + 1] - 24;
        if (z0 !== null && z1 !== null) {
          s0 = Math.max(s0, z0 + 24);
          s1 = Math.min(s1, z1 - 24);
        }
        if (s1 - s0 < 30) continue;
        const p0 = pointAt(edge, s0), p1 = pointAt(edge, s1);
        const a = toPx({ x: p0.x + edge.inward.x * off, y: p0.y + edge.inward.y * off });
        const b = toPx({ x: p1.x + edge.inward.x * off, y: p1.y + edge.inward.y * off });
        out += `<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="${col}" stroke-width="${selZone ? 2.6 : 1.4}" stroke-dasharray="7 5" data-ce-shelfzone="${zi}"/>`;
      }
      // Подпись над серединой первой зоны.
      const midS = (z0 !== null && z1 !== null) ? (z0 + z1) / 2 : (cuts[0] + cuts[1]) / 2;
      const mid = pointAt(edge, midS);
      const label = toPx({ x: mid.x + edge.inward.x * (off + 16 / state.view.s), y: mid.y + edge.inward.y * (off + 16 / state.view.s) });
      let ang = Math.atan2(edge.dir.y, edge.dir.x) * 180 / Math.PI;
      if (ang > 90 || ang < -90) ang += 180;
      out += `<text x="${f1(label.x)}" y="${f1(label.y)}" transform="rotate(${f1(ang)} ${f1(label.x)} ${f1(label.y)})" text-anchor="middle" fill="${col}" font-size="10">полки × ${count}</text>`;
    }
    return out;
  }

  function panelBodiesSvg(c) {
    if(!getPlanModel || !c?.points?.length)return '';
    const r=getPlanModel(c);
    if(!r?.valid)return '';
    const byId=new Map(r.parts.map(p=>[p.id,p]));
    // Модель центрирована; доска хранит исходное положение контура.
    const xs=c.points.map(p=>p.x),ys=c.points.map(p=>p.y);
    const ox=(Math.min(...xs)+Math.max(...xs))/2,oy=(Math.min(...ys)+Math.max(...ys))/2;
    return r.assembly.instances.filter(i=>i.thicknessAxis==='z' && i.edge!==undefined).map(i=>{
      const part=byId.get(i.partId);
      let pts=part?.footprint;
      if(!pts){
        const angle=-(i.rotation?.y??0),dx=Math.cos(angle),dy=Math.sin(angle);
        pts=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>({x:i.position.x+a*dx*i.size.x/2-b*dy*i.size.z/2,z:i.position.z+a*dy*i.size.x/2+b*dx*i.size.z/2}));
      }
      const color=i.partId.startsWith('door')?'#378259':i.partId.startsWith('back')?'#68809d':'#88919a';
      return `<path data-ce-panelbody="${i.id}" d="${pathOf(pts.map(p=>({x:p.x+ox,y:p.z+oy})),true)}" fill="${color}" fill-opacity="0.25" stroke="${color}" stroke-width="0.8" pointer-events="none"/>`;
    }).join('');
  }

  function render() {
    const W = host.clientWidth || VB_W;
    const H = (host.querySelector('[data-ce-svg]')?.clientHeight) || (host.clientHeight ? Math.max(200, host.clientHeight - 78) : VB_H);
    const dimsChanged = state.view.fitW > 0
      && (Math.abs(W - state.view.fitW) / state.view.fitW > 0.2 || Math.abs(H - state.view.fitH) / state.view.fitH > 0.2);
    state.view.W = W; state.view.H = H;
    // Первый показ или доска заметно поменяла размеры (вёрстка дозрела, окно передвинули):
    // подгоняем вид заново — но только пока оператор не настроил зум/панораму сам.
    if (state.view.s === null || !Number.isFinite(state.view.s) || (!state.view.userAdjusted && dimsChanged)) fitView();
    const c = contour();
    const list = pts();
    const edges = list.length >= 3 ? edgesOf(list) : [];
    // Черновые правки столешницы во время тяги: точки корпуса (пара), радиусы и углы —
    // предпросмотр показывает их до коммита.
    let cEff = c;
    if (cEff && state.livePoints) cEff = { ...cEff, points: state.livePoints };
    if (cEff && (state.liveCorners || state.liveRadii)) {
      cEff = { ...cEff, countertop: {
        ...(cEff.countertop ?? {}),
        ...(state.liveRadii ? { radii: { ...(cEff.countertop?.radii ?? {}), ...state.liveRadii } } : {}),
        ...(state.liveCorners ? { corners: { ...(cEff.countertop?.corners ?? {}), ...state.liveCorners } } : {})
      } };
    }
    const top = cEff && list.length >= 3 ? countertopOutline(cEff) : { poly: [], arcs: [], cornerHandles: [] };
    state.topHandles = top.cornerHandles ?? [];

    // Дуги предпросмотра — полилиниями (геометрия та же, что в расчёте) + бейдж радиуса
    // у каждой дуги: видно фактический радиус столешницы на каждом углу.
    let arcSvg = '';
    for (const arc of top.arcs) {
      const poly = arcPoints(arc);
      arcSvg += `<path d="${pathOf(poly, false)}" fill="none" stroke="#b08968" stroke-width="1.6" stroke-dasharray="5 4"/>`;
      const mid = poly[Math.floor(poly.length / 2)];
      const outDir = norm(sub(mid, arc.center));
      const lp = toPx({ x: mid.x + outDir.x * 13 / state.view.s, y: mid.y + outDir.y * 13 / state.view.s });
      arcSvg += `<text x="${f1(lp.x)}" y="${f1(lp.y)}" text-anchor="middle" class="ce-rbadge">R${Math.round(arc.radius)}</text>`;
    }

    // Ручки углов столешницы: скругление — точки касания дуги (радиус тянется от центра),
    // срез — два конца среза (независимы). Коричневый — цвет столешницы.
    let cornerHandleSvg = '';
    for (const h of state.topHandles) {
      for (const which of ['a', 'b']) {
        const p = h[which];
        if (!p) continue;
        const q = toPx(p);
        const sel = (state.sel?.type === 'topcorner' && state.sel.vertex === h.source)
          || (state.sel?.type === 'vertex' && state.sel.index === h.source)
          || (state.sel?.type === 'pair' && (state.sel.a === h.source || state.sel.b === h.source));
        const title = h.type === 'cut' ? 'Срез угла: тяните — катеты независимы'
          : h.mode === 'pair' ? 'Дуга «как один»: тяните от/к углу — радиус подстроится'
          : 'Скругление столешницы: тяните вдоль стороны — радиус меняется';
        cornerHandleSvg += `<circle data-ce-topcorner="${h.source}:${which}" cx="${f1(q.x)}" cy="${f1(q.y)}" r="${DOOR_HANDLE_R + 0.5}" fill="#fff" stroke="${sel ? '#b3541e' : '#b08968'}" stroke-width="1.6"><title>${title}</title></circle>`;
      }
    }

    let vertices = '';
    list.forEach((p, i) => {
      const q = toPx(p);
      const sel = state.sel?.type === 'vertex' && state.sel.index === i;
      const inPair = state.sel?.type === 'pair' && (state.sel.a === i || state.sel.b === i);
      const pick = state.tool === 'pair' && state.pairPick === i;
      const R = Number(c?.countertop?.radii?.[i] ?? c?.countertop?.radii?.[String(i)] ?? 0);
      // У вершин пары «как один» радиус на бейдже корпуса устаревает (касательный режим
      // считает дугу по свесу) — фактический радиус показывает бейдж на дуге столешницы.
      const inPairData = (c?.countertop?.pairs ?? []).some(pr => Number(pr[0]) === i || Number(pr[1]) === i);
      const badge = R > 0 && !inPairData ? `<text x="${f1(q.x)}" y="${f1(q.y - 9)}" text-anchor="middle" class="ce-rbadge">R${Math.round(R)}</text>` : '';
      const fill = sel || inPair || pick ? '#b3541e' : '#fff';
      vertices += `<circle data-ce-vertex="${i}" cx="${f1(q.x)}" cy="${f1(q.y)}" r="${sel || inPair || pick ? HANDLE_SEL_R : HANDLE_R}" fill="${fill}" stroke="#5b636b" stroke-width="1.2"/>${badge}`;
    });

    let edgeSvg = '';
    edges.forEach(e => {
      const sel = state.sel?.type === 'edge' && state.sel.index === e.index;
      if((c?.countertop?.pairs??[]).some(p=>Number(p[0])===e.index))return;
      const a = toPx(e.a), b = toPx(e.b);
      edgeSvg += `<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="transparent" stroke-width="12" data-ce-edge="${e.index}"/>`;
      edgeSvg += `<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="${sel ? '#b3541e' : '#20252b'}" stroke-width="${sel ? 2.6 : 1.8}"/>`;
      edgeSvg += edgeLabel(e);
    });

    let draftSvg = '';
    if (state.draft?.length) {
      draftSvg += `<path d="${pathOf(state.draft, false)}" fill="none" stroke="#b3541e" stroke-width="2" stroke-dasharray="6 4"/>`;
      state.draft.forEach((p, i) => {
        const q = toPx(p);
        draftSvg += `<circle cx="${f1(q.x)}" cy="${f1(q.y)}" r="${DRAFT_DOT_R}" fill="#b3541e"/>`;
      });
      const first = toPx(state.draft[0]);
      draftSvg += `<circle cx="${f1(first.x)}" cy="${f1(first.y)}" r="7" fill="none" stroke="#b3541e" stroke-width="1.6" stroke-dasharray="3 3"/>`;
      if (state.cursor) {
        const last = state.draft[state.draft.length - 1];
        draftSvg += `<path d="${pathOf([last, state.cursor], false)}" fill="none" stroke="#b3541e" stroke-width="1.4" stroke-dasharray="4 4"/>`;
        const cq = toPx(state.cursor);
        draftSvg += `<circle cx="${f1(cq.x)}" cy="${f1(cq.y)}" r="3" fill="#b3541e" opacity="0.6"/>`;
      }
    }

    const toolBtn = (id, label, title = '') => `<button type="button" data-ce-tool="${id}" class="${state.tool === id ? 'active' : ''}"${title ? ` title="${title}"` : ''}>${label}</button>`;
    const presetBtn = (kind, title, icon) => `<button type="button" data-ce-preset="${kind}" class="ce-preset-icon" title="${title}" aria-label="${title}"><svg viewBox="0 0 26 20" aria-hidden="true">${icon}</svg></button>`;
    // Задник ставится по одному на обычное ребро, парный скос или автоскос.
    const toolbar = `<div class="ce-toolbar">
      ${toolBtn('draw', '✏ Рисовать')}${toolBtn('edit', '⬚ Правка')}${toolBtn('pair', '⌒ Закругление', 'Клик по углу — две вершины; тяните их — радиус сопряжения растёт')}${toolBtn('cut', '✂ Срез 2×45°', 'Клик по углу — прямой срез угла столешницы 90° на 2 по 45°; затем тяните кругляши независимо — углы среза меняются')}${toolBtn('doors', '🚪 Двери')}${toolBtn('facade', '▣ Фасад', 'Отдельный неподвижный фасад: клик по ребру, ширина и установка (наружу/внутрь) — в свойствах')}${toolBtn('partition', '┼ Перегородка', 'Клик по ребру ставит перегородку; тянуть можно за саму перегородку')}${toolBtn('backwall', '▤ Стеновая панель', 'Клик по заднему ребру или скосу добавляет/снимает панель; установка — в свойствах ребра')}${toolBtn('shelf', '⊞ Полка', 'Клик по половине корпуса ставит полку в эту секцию')}
      ${state.draft ? '<button type="button" data-ce-close>Замкнуть</button><button type="button" data-ce-cancel>Отмена</button>' : ''}
      <span class="ce-sep"></span>
      <span class="ce-presets">Форма:
        ${presetBtn('rectangle', 'Прямоугольная тумба', '<rect x="4" y="5" width="18" height="11" fill="none" stroke="currentColor" stroke-width="1.8"/>')}
        ${presetBtn('lshape', 'Г-образная', '<path d="M4 4 H22 V10 H12 V17 H4 Z" fill="none" stroke="currentColor" stroke-width="1.8"/>')}
        ${presetBtn('nook', 'Угловая с диагональю', '<path d="M4 4 H22 V10 H15 L12 13 V17 H4 Z" fill="none" stroke="currentColor" stroke-width="1.8"/>')}
      </span>
      <span class="ce-sep"></span>
      <button type="button" data-ce-fit title="Вписать контур в окно">⤢ Вписать</button>
    </div>`;

    const cursorClass = state.tool === 'draw' ? 'ce-drawing' : state.tool === 'pair' ? 'ce-pairing' : state.tool === 'doors' ? 'ce-dooring' : state.tool === 'cut' ? 'ce-pairing' : 'ce-editing';
    host.innerHTML = `${toolbar}
      <svg viewBox="0 0 ${W} ${H}" class="${cursorClass}" data-ce-svg preserveAspectRatio="none">
        <rect x="0" y="0" width="${W}" height="${H}" fill="#fafbfc"/>
        ${gridSvg(W, H)}
        <path d="${pathOf(top.poly, true)}" fill="#f3ece4" fill-opacity="0.55" stroke="#b08968" stroke-width="1.6" data-ce-top-outline/>
        ${arcSvg}
        ${edgeSvg}
        ${panelBodiesSvg(c)}
        ${contentsSvg(edges)}
        ${doorSvg(edges)}
        <path d="${pathOf(list, true)}" fill="rgba(32,37,43,0.03)" stroke="none"/>
        ${state.magnet ? (()=>{const e=edges[state.magnet.edge];if(!e)return '';const p=toPx(pointAt(e,state.magnet.s));return `<circle data-ce-magnet cx="${f1(p.x)}" cy="${f1(p.y)}" r="10" fill="none" stroke="#16804a" stroke-width="2.5"/>`;})():''}
        ${cornerHandleSvg}
        ${vertices}
        ${draftSvg}
      </svg>
      <div class="ce-hint">${hintText()}</div>`;
    // После вставки svg мог получить фактическую высоту — одноразовая перепосадка вида,
    // чтобы чертёж не искажался (в тестах размеры нулевые — там пропуск).
    const rect = host.querySelector('[data-ce-svg]')?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && !state.reflow && (Math.abs(rect.width - W) > 1 || Math.abs(rect.height - H) > 1)) {
      state.reflow = true;
      render();
      state.reflow = false;
    }
  }

  function hintText() {
    const nav = 'Колесо — зум, правая кнопка / пустое место — панорама, «⤢ Вписать» — вернуть вид.';
    if (state.tool === 'draw') return state.draft
      ? `Точек: ${state.draft.length}. Клик по первой точке, «Замкнуть» или Enter — завершить; Esc — отмена. Сетка ${GRID} мм.`
      : `Клик — вершина контура (привязка к сетке ${GRID} мм). Точные размеры — после замыкания: «Правка» → клик по ребру. Низ чертежа — фронт изделия. ${nav}`;
    if(state.tool==='facade')return 'Клик по ребру добавляет неподвижный фасад (материал как у корпуса). Ширина и установка — наружу или внутрь — в свойствах фасада; ручки привязываются к опорам и кругляшам соседних панелей, как у двери. Delete — убрать фасад.';
    if (state.tool === 'doors') return `Клик по ребру — новая дверь (400 мм по умолчанию, ужмётся к свободному месту и грани перегородки). Тяните полотно — перенос; тяните край — ширина. Кругляши у перегородки — пассивные ориентиры границ секций. Дуга показывает сторону петель. Способ установки (нахлёст/внутрь) — в блоке «Сборка», глухой фасад — инструментом «▣ Фасад». ${nav}`;
    if (state.tool === 'partition') return 'Клик по ребру — перегородка перпендикулярно ему (призрак показывает линию). Готовые перегородки тянуть мышью в правке; кругляши у стенок — только ориентиры для дверей. Esc — выйти из режима. ${nav}'.replace('${nav}', nav);
    if (state.tool === 'pair') return 'Клик по вершине: скос с дугой «как один». Если вершина острая — угол срежется сам (две вершины и дуга в пределах смежных сторон); если это конец скоса — пара выделится сразу. Радиус подгоняется в панели.';
    if (state.tool === 'cut') return 'Клик по углу столешницы — прямой срез 90° на 2 по 45° (корпус остаётся острым). Затем тяните два кругляша ПОРИЗНЬ: каждый двигает свой катет, углы среза меняются. Esc — выйти из режима.';
    return `Тяните вершины, двери и перегородки (перегородку — за саму перегородку). Кругляши столешницы (коричневые) правят её радиусы и срезы — при любом свесе. Клик по рёбрам — размеры и свойства. «⌒ Закругление» и «✂ Срез 2×45°» — клик по углу. Delete — удалить выбранное (вершину, дверь, перегородку, зону полок). ${nav}`;
  }

  // ── Панель свойств выделения ─────────────────────────────────────────────────
  // Пока оператор набирает значение в поле панели, панель нельзя пересобирать:
  // перерисовка убивает фокус после каждой цифры («ввёл одну цифру — кликай снова»).
  // Пересборка откладывается до выхода фокуса из панели (см. focusout ниже).
  const typingInPanel = () => {
    const ae = window.document.activeElement;
    return !!(ae && panelHost.contains(ae) && ae.tagName === 'INPUT' && (ae.type === 'number' || ae.type === 'text' || !ae.type));
  };
  // При наборе панель живёт, но сообщение об ошибке/замечание должны появляться сразу.
  function syncPanelError() {
    onError?.(state.panelError);
    const old = panelHost.querySelector('.ce-error');
    if (state.panelError) {
      if (old) old.textContent = state.panelError;
      else panelHost.insertAdjacentHTML('afterbegin', `<div class="ce-error">${state.panelError}</div>`);
    } else old?.remove();
    const note = panelHost.querySelector('.ce-note');
    if (state.panelNote) {
      if (note) note.textContent = state.panelNote;
      else panelHost.insertAdjacentHTML('afterbegin', `<div class="ce-note">${state.panelNote}</div>`);
    } else note?.remove();
  }
  // Блок «Столешница у этой вершины»: собственное скругление или срез угла (ТЗ v9).
  // Корпус при этих правках остаётся острым — в отличие от радиуса корпуса выше.
  function cornerPanelHtml(c, i) {
    const edit = cornerEditOf(c, i);
    if (!edit) {
      const room = topCornerRoom(c, i);
      const defLeg = Math.round(Math.min(100, Math.max(20, Math.min(room.prevLen, room.nextLen) / 3)));
      return `<div class="ce-sub">Столешница у этой вершины</div>
        <div class="ce-hintline">Скругление и срез касаются только столешницы — корпус остаётся острым, автоскоса не будет.</div>
        <button type="button" class="ce-add" data-ce-corner-round="${i}">⌒ Закруглить столешницу</button>
        <button type="button" class="ce-add" data-ce-corner-cut="${i}" data-leg="${defLeg}" title="Угол 90° делится на 2 по 45°; затем две ручки двигаются независимо">✂ Срез угла (2 × 45°)</button>`;
    }
    if (edit.type === 'round') {
      return `<div class="ce-sub">Скругление столешницы</div>
        <div class="ce-hintline">Дуга только у столешницы, корпус остаётся острым. Ручки на дуге едут вместе — тяните любую.</div>
        <label class="ce-row"><span>Радиус, мм</span><input type="number" data-ce-role="cornerRadius" data-vertex="${i}" value="${Math.round(edit.radius)}" min="1" step="5">${stepperHtml(5)}</label>
        <button type="button" class="ce-add" data-ce-corner-remove="${i}">Убрать скругление</button>`;
    }
    const n = c?.points?.length ?? 0;
    const edgeA = ((i - 1 + n) % n) + 1, edgeB = i + 1;
    return `<div class="ce-sub">Срез угла столешницы — ручки независимы</div>
      <div class="ce-hintline">Прямой срез между двумя ручками; каждая двигает свой катет отдельно (у скругления они едут вместе).</div>
      <label class="ce-row"><span>Катет к ребру ${edgeA}, мм</span><input type="number" data-ce-role="cornerLegA" data-vertex="${i}" value="${Math.round(edit.legA)}" min="1" step="5">${stepperHtml(5)}</label>
      <label class="ce-row"><span>Катет к ребру ${edgeB}, мм</span><input type="number" data-ce-role="cornerLegB" data-vertex="${i}" value="${Math.round(edit.legB)}" min="1" step="5">${stepperHtml(5)}</label>
      <button type="button" class="ce-add" data-ce-corner-remove="${i}">Убрать срез</button>`;
  }

  function renderPanel() {
    onError?.(state.panelError);
    if (!panelHost) return;
    if (typingInPanel()) { syncPanelError(); return; }
    const c = contour();
    const err = state.panelError ? `<div class="ce-error">${state.panelError}</div>` : '';
    const note = state.panelNote ? `<div class="ce-note">${state.panelNote}</div>` : '';
    let body = '';
    const sel = state.sel;
    if(sel?.type==='chamfer'){
      const installed=(c.backWallChamfers??[]).includes(sel.index);
      body=`<div class="ce-block"><b>Скос вершины ${sel.index+1}</b><div class="ce-hintline">Задняя стенка на скосе: ${installed?'установлена':'не установлена'}. Материал и установка — в разделе «Сборка».</div><button type="button" class="ce-add" data-ce-chamfer-back="${sel.index}">${installed?'Снять заднюю стенку':'Добавить заднюю стенку'}</button></div>`;
    }else if (sel?.type === 'edge' && pts().length >= 3) {
      const edges = edgesOf(pts());
      const e = edges[sel.index];
      if (e) {
        const fronts = c?.frontEdges ?? [], opens = c?.openEdges ?? [];
        const parts = (c?.partitions ?? []).filter(q => q.edge === sel.index);
        const zone = (c?.shelves ?? []).find(z => z.edge === sel.index);
        const doorsHere = doorsOnEdge(c, sel.index);
        const wallMount = c?.backWallMounts?.[sel.index] ?? c?.backWallMounts?.[String(sel.index)];
        const wallHere = (c?.backWallEdges ?? []).map(Number).includes(sel.index);
        body = `<div class="ce-block"><b>Ребро ${sel.index + 1}</b> — ${Math.round(e.length)} мм
          <label class="ce-row"><span>Длина, мм</span><input type="number" data-ce-role="edgeLength" data-edge="${sel.index}" value="${Math.round(e.length)}" min="50" step="1">${stepperHtml(10)}</label>
          <label class="ce-row"><span>Свес столешницы на этом ребре, мм</span><input type="number" data-ce-role="edgeOverhang" data-edge="${sel.index}" value="${c.countertop?.edgeOverhangs?.[sel.index] ?? c.countertop?.edgeOverhangs?.[String(sel.index)] ?? '' }" placeholder="Общий: ${c.countertop?.overhang ?? 0}" min="0" max="200" step="5">${stepperHtml(5)}</label>
          <button type="button" class="ce-mini" data-ce-overhang-reset="${sel.index}">Использовать общий свес</button>
          <div class="ce-hintline">Пустое поле — общий свес. Ноль — без свеса только на этом ребре.</div>
          ${wallHere ? `<div class="ce-sub">Стеновая панель ребра ${sel.index + 1}</div>
          <label class="ce-row"><span>Установка панели</span><select data-ce-role="wallMount" data-edge="${sel.index}"><option value="default"${!wallMount ? ' selected' : ''}>Как в «Сборке»</option><option value="overlay"${wallMount === 'overlay' ? ' selected' : ''}>Наружу — нахлёст</option><option value="inset"${wallMount === 'inset' ? ' selected' : ''}>Внутрь корпуса</option></select></label>
          <div class="ce-hintline">«Наружу» — панель снаружи корпуса во всю высоту; её нижний торец открыт и кромится. «Внутрь» — в проём между дном и столешницей.</div>` : ''}
          <label class="ce-check"><input type="checkbox" data-ce-role="frontEdge" data-edge="${sel.index}"${fronts.includes(sel.index) ? ' checked' : ''}> Фасадное ребро (зона фасада)</label>
          <label class="ce-check"><input type="checkbox" data-ce-role="openEdge" data-edge="${sel.index}"${opens.includes(sel.index) ? ' checked' : ''}> Открытая секция (без панели и фасадов)</label>
          <div class="ce-sub">Двери${doorsHere.length ? ' — ширина по разметке, мм' : ' — нет (режим «🚪 Двери» — клик по ребру)'}</div>
          ${doorsHere.map(d => `<div class="ce-row"><span>${d.kind==='fixed'?'Фасад':'Дверь'} ${d.index + 1}:</span> <input type="number" data-ce-role="doorWidth" data-door="${d.index}" value="${Math.round(d.end - d.start)}" min="${d.kind==='fixed'?10:DOOR_MIN}" step="1" style="width:90px" title="${d.kind==='fixed'?'Накладной фасад прилегает к корпусу без дверных отступов':'Размер полотна по разметке, опорам и физическим зазорам 2 мм'}"> мм${d.hinge === 'right' ? ' · петли справа' : ''}<button type="button" class="ce-mini" data-ce-door-remove="${d.index}" title="Убрать дверь">×</button></div>`).join('')}
          <button type="button" class="ce-add" data-ce-door-add>+ дверь</button><button type="button" class="ce-add" data-ce-facade-add>+ фасад</button>
          <button type="button" class="ce-add" data-ce-door-add2 title="Две одинаковые двери, заполняющие ребро (или по одной в каждый промежуток у перегородок)">+ 2 двери</button>
          <div class="ce-sub">Перегородки${parts.length ? '' : ' — нет'}</div>
          ${parts.map((q, k) => `<label class="ce-row"><span>Перегородка ${k + 1}, мм от начала</span><input type="number" data-ce-role="partOffset" data-part="${(c.partitions ?? []).indexOf(q)}" value="${Math.round(q.offset)}" min="1" step="1">${stepperHtml(1)}<button type="button" class="ce-mini" data-ce-part-remove="${(c.partitions ?? []).indexOf(q)}" title="Убрать перегородку">×</button></label>`).join('')}
          <button type="button" class="ce-add" data-ce-part-add>+ перегородка</button>
          <div class="ce-sub">Полки</div><div class="ce-hintline">Добавляйте полки инструментом «Полка». Индивидуальные настройки каждой полки — ниже.</div>
          <div class="ce-hintline">Высота — от пола до верха полки. Двойной клик по ребру добавляет вершину.</div>
        </div>`;
      }
    } else if (sel?.type === 'door') {
      const d = c?.doors?.[sel.index];
      if (d) {
        const edges = pts().length >= 3 ? edgesOf(pts()) : [];
        const edgeLen = edges[d.edge]?.length;
        body = `<div class="ce-block"><b>${d.kind==='fixed'?'Фасад':'Дверь'} ${sel.index + 1}</b> — ребро ${d.edge + 1}${edgeLen ? ` (${Math.round(edgeLen)} мм)` : ''}
          <label class="ce-row">Положение (начало), мм<input type="number" data-ce-role="doorStart" data-door="${sel.index}" value="${Math.round(d.start)}" min="0" step="1">${stepperHtml(10)}</label>
          <label class="ce-row">Ширина по разметке, мм<input type="number" data-ce-role="doorWidth" data-door="${sel.index}" value="${Math.round(d.end - d.start)}" min="${d.kind==='fixed'?10:DOOR_MIN}" step="1">${stepperHtml(10)}</label>
          ${d.kind==='fixed'?`<label class="ce-row">Установка фасада<select data-ce-role="doorMount" data-door="${sel.index}"><option value="overlay"${d.mount!=='inset'?' selected':''}>Наружу — нахлёст на корпус</option><option value="inset"${d.mount==='inset'?' selected':''}>Внутрь корпуса</option></select></label>`:`<label class="ce-row">Петли<select data-ce-role="doorHinge" data-door="${sel.index}"><option value="left"${d.hinge !== 'right' ? ' selected' : ''}>слева</option><option value="right"${d.hinge === 'right' ? ' selected' : ''}>справа</option></select></label>`}
          ${Object.keys(d.anchors??{}).length?'<div class="ce-hintline" data-ce-bound>Привязано к опорам: положение следует за перегородкой, а у внутреннего угла ручка магнитится к торцу соседней панели. Дверные зазоры проверяются по фактическим соседним деталям.</div>':''}
          <div class="ce-hintline">${d.kind==='fixed'?'Фасад — тот же материал, что у корпуса. «Наружу»: закрывает торцы корпуса снаружи и прилегает к нему без монтажного зазора; у внутреннего угла дверь останавливается в 2 мм от её плоскости, усового реза нет. «Внутрь»: панель стоит в проёме между дном и столешницей.':'Полотно = расчёт по разметке и опорам. У вкладной двери оставляется зазор 2 мм до граней проёма. Накладная закрывает торцы опор; две соседние двери делят опору с общим зазором 2 мм. При встрече с реальной боковиной, панелью или торцом перегородки полотно подрезается до физического зазора 2 мм. Кругляши границ примагничиваются к опорам и к торцам панелей.'}</div>
          <button type="button" class="ce-add" data-ce-door-remove="${sel.index}">${d.kind==='fixed'?'Убрать фасад':'Убрать дверь'}</button>
        </div>`;
      }
    } else if (sel?.type === 'partition') {
      const q = c?.partitions?.[sel.index];
      if (q) {
        const edges = pts().length >= 3 ? edgesOf(pts()) : [];
        const edgeLen = edges[q.edge]?.length;
        const gaps = partitionGapRanges(c, sel.index, thickness()).filter(g => g.s1 - g.s0 >= DOOR_MIN);
        body = `<div class="ce-block"><b>Перегородка ${sel.index + 1}</b> — ребро ${q.edge + 1}${edgeLen ? ` (${Math.round(edgeLen)} мм)` : ''}
          <label class="ce-row"><span>Позиция, мм от начала</span><input type="number" data-ce-role="partOffset" data-part="${sel.index}" value="${Math.round(q.offset)}" min="1" step="1">${stepperHtml(10)}</label>
          <label class="ce-row">При пересечении<select data-ce-role="partitionCrossing" data-part="${sel.index}"><option value="stop" ${(q.crossingMode??'stop')==='stop'?'selected':''}>До перегородки — не дальше</option><option value="split" ${q.crossingMode==='split'?'selected':''}>Две половинки — продолжить за перегородкой</option></select></label>
          <div class="ce-hintline">Перегородка перпендикулярна ребру и делит секцию на самостоятельные. Двери ставятся в её промежутки: тяните перегородку мышью, кругляши у стенок — магниты для ручек дверей, сами они ничего не создают.</div>
          ${gaps.length ? `<div class="ce-sub">Свободные промежутки — ручки двери привязываются к кругляшам</div>${gaps.map(g => `<div class="ce-hintline">Ребро ${g.edge + 1} (${g.side === 'near' ? 'это же ребро' : 'противоположная стенка'}): ${Math.round(g.s1 - g.s0)} мм${g.s1 - g.s0 < DOOR_MIN ? ' — узко для двери' : ''}</div>`).join('')}` : '<div class="ce-hintline">Свободных промежутков под дверь (от 100 мм) нет.</div>'}
          <button type="button" class="ce-add" data-ce-part-remove="${sel.index}">Убрать перегородку</button>
        </div>`;
      }
    } else if (sel?.type === 'vertex') {
      const i = sel.index;
      const R = Number(c?.countertop?.radii?.[i] ?? c?.countertop?.radii?.[String(i)] ?? 0);
      const pairs = c?.countertop?.pairs ?? [];
      const pairIdx = pairs.findIndex(pr => Number(pr[0]) === i || Number(pr[1]) === i);
      body = `<div class="ce-block"><b>Вершина ${i + 1}</b>
        <label class="ce-row">Скругление корпуса и столешницы, мм<input type="number" data-ce-role="vertexRadius" data-vertex="${i}" value="${R > 0 ? Math.round(R) : ''}" min="0" step="5" placeholder="0 — острый угол" title="Скругляет и корпус: при малом свесе угол тумбы срезается автоскосом"></label>
        ${pairIdx >= 0 ? `<div class="ce-hintline">Вершина в паре «как один» с вершиной ${(Number(pairs[pairIdx][0]) === i ? Number(pairs[pairIdx][1]) : Number(pairs[pairIdx][0])) + 1}.</div><button type="button" class="ce-add" data-ce-pair-drop="${pairIdx}">Снять пару</button>`
          : '<div class="ce-hintline">Пара «как один»: режим «⌒ Закругление» — две соседние вершины скоса скругляются одной дугой.</div>'}
        ${cornerPanelHtml(c, i)}
        <button type="button" class="ce-add" data-ce-vertex-delete="${i}">Удалить вершину</button>
      </div>`;
    } else if (sel?.type === 'topcorner') {
      const i = sel.vertex ?? sel.index;
      body = `<div class="ce-block"><b>Угол столешницы ${Number.isFinite(i) ? i + 1 : ''}</b>${Number.isFinite(i) ? cornerPanelHtml(c, i) : ''}</div>`;
    } else if (sel?.type === 'pair') {
      const info = pairInfo(pts(), sel.a);
      const pairs = c?.countertop?.pairs ?? [];
      const pairIdx = pairs.findIndex(pr => Number(pr[0]) === sel.a && Number(pr[1]) === sel.b);
      const R = Number(c?.countertop?.radii?.[sel.a] ?? 0);
      body = `<div class="ce-block"><b>Закругление ${sel.a + 1}–${sel.b + 1}</b> «как один»
        ${(info.convex || c.countertop?.roundingMode === 'tangent')
          ? `<div class="ce-hintline">Дуга сопряжения касается сторон строго в вершинах: радиус ≈ ${Number.isFinite(info.pinnedR) ? Math.round(info.pinnedR) : '—'} мм — он задаётся расстоянием между вершинами. Тяните вершины мышью: чем дальше друг от друга, тем больше радиус. Катеты скоса сейчас ${Math.round(info.legA || 0)} и ${Math.round(info.legB || 0)} мм.</div>
             <label class="ce-row">Радиус, мм<input type="number" data-ce-role="pairRadiusFit" value="${Number.isFinite(info.pinnedR) ? Math.round(info.pinnedR) : ''}" min="10" step="5"></label>
             <button type="button" class="ce-add" data-ce-pair-fit="${sel.a}">Подогнать скос под радиус</button>`
          : `<div class="ce-hintline">Скос через внутренний угол: дуга-галтель. Дуга обязана покрывать диагональ, иначе линия между вершинами будет видна из-под столешницы — минимальный радиус ≈ ${Number.isFinite(info.minR) ? Math.round(info.minR) : '—'} мм (правило 1.71 × скоса).</div>
             <label class="ce-row">Радиус, мм<input type="number" data-ce-role="pairRadiusApply" value="${R > 0 ? Math.round(R) : Math.round(info.minR) || ''}" min="10" step="5"></label>
             <button type="button" class="ce-add" data-ce-pair-apply="${sel.a}">Применить радиус</button>`}
        ${!info.convex?`<label class="ce-row">Дно и полки у внутренних углов<select data-ce-role="innerHorizontal"><option value="square" ${(c.countertop?.innerHorizontal??'square')==='square'?'selected':''}>Без скоса — острый угол</option><option value="bevel" ${c.countertop?.innerHorizontal==='bevel'?'selected':''}>Повторять скос корпуса</option></select></label>`:''}
        ${pairIdx >= 0 ? `<button type="button" class="ce-add" data-ce-pair-drop="${pairIdx}">Снять закругление</button>` : ''}
      </div>`;
    } else if (sel?.type === 'shelfzone') {
      const zone = (c?.shelves ?? [])[sel.index];
      body = zone
        ? `<div class="ce-block"><b>Полки отсека</b><div class="ce-hintline">Каждая полка настраивается отдельно в своём пункте ниже. Высота — от пола до верха полки.</div></div>`
        : `<div class="ce-block ce-empty">Зона полок не найдена.</div>`;
    } else {
      body = `<div class="ce-block ce-empty">${state.tool === 'draw' ? 'Нарисуйте контур: клик — вершина, замыкание — кликом по первой точке или Enter.' : 'Кликните по ребру или вершине, чтобы увидеть свойства.'}</div>`;
    }
    const cards=shelfItems(c?.shelves).map(({zone,zi,item,height,number})=>{
      const removable=zone.itemSettings?.[item]?.removable??zone.removable??zone.gap>0;
      return `<details class="shelf-item" open data-shelf-item="${number}" data-zone="${zi}" data-item="${item}"><summary>Полка ${number}</summary>
        <label class="ce-row">Высота, мм<input type="number" data-ce-role="shelfHeight" data-zone="${zi}" data-item="${item}" value="${height}" min="1" step="1">${stepperHtml(10)}</label>
        <label class="ce-row">Тип полки<select data-ce-role="shelfType" data-zone="${zi}" data-item="${item}"><option value="fixed" ${!removable?'selected':''}>Встроенная — впритык</option><option value="removable" ${removable?'selected':''}>Съёмная — зазор 2 мм</option></select></label>
        <button type="button" class="ce-add" data-ce-shelf-item-remove="${zi}" data-item="${item}">Удалить полку ${number}</button>
      </details>`;
    }).join('');
    panelHost.innerHTML = `${err}${note}${body}${cards?'<div class="ce-sub">Полки — индивидуальные настройки</div>'+cards:''}`;
  }

  function onPanelInput(e) {
    const role = e.target?.dataset?.ceRole;
    if (!role) return;
    const c = structuredClone(contour());
    c.countertop ??= { overhang: 0, radii: {}, pairs: [] };
    if(role==='edgeOverhang'){
      const idx=Number(e.target.dataset.edge);c.countertop.edgeOverhangs??={};
      if(e.target.value==='')delete c.countertop.edgeOverhangs[idx];
      else c.countertop.edgeOverhangs[idx]=Math.max(0,Number(e.target.value)||0);
      apply(c,state.sel);return;
    }
    if(role==='innerHorizontal'){c.countertop.innerHorizontal=e.target.value==='bevel'?'bevel':'square';apply(c,state.sel);return;}
    if (role === 'edgeLength') {
      const res = solveEdgeLength(c.points, Number(e.target.dataset.edge), Number(e.target.value));
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      if (res.unchanged) return;
      state.panelError = '';
      apply({ ...c, points: res.points }, state.sel, { refit: true });
      return;
    }
    if (role === 'frontEdge') {
      const idx = Number(e.target.dataset.edge);
      const set = new Set(c.frontEdges ?? []);
      if (e.target.checked) { set.add(idx); c.openEdges = (c.openEdges ?? []).filter(x => x !== idx); }
      else set.delete(idx);
      c.frontEdges = [...set].sort((a, b) => a - b);
      apply(c, state.sel);
      return;
    }
    if (role === 'openEdge') {
      const idx = Number(e.target.dataset.edge);
      const set = new Set(c.openEdges ?? []);
      if (e.target.checked) { set.add(idx); c.frontEdges = (c.frontEdges ?? []).filter(x => x !== idx); }
      else set.delete(idx);
      c.openEdges = [...set].sort((a, b) => a - b);
      apply(c, state.sel);
      return;
    }
    if (role === 'doorStart') {
      const idx = Number(e.target.dataset.door);
      const want = Number(e.target.value);
      const res = moveDoor(contour(), idx, want);
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      const got = res.contour.doors[idx].start;
      state.panelError = '';
      apply(res.contour, state.sel, { note: Number.isFinite(want) && Math.abs(got - want) > 0.5
        ? `Положение ограничено: начало стало ${Math.round(got)} мм (мешает край ребра или соседняя дверь).`
        : '' });
      return;
    }
    if (role === 'doorWidth') {
      const idx = Number(e.target.dataset.door);
      const d = contour()?.doors?.[idx];
      if (!d) return;
      const want = Number(e.target.value);
      const res = resizeDoor(contour(), idx, 'end', d.start + want);
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      const got = res.contour.doors[idx].end - res.contour.doors[idx].start;
      state.panelError = '';
      apply(res.contour, state.sel, { note: Number.isFinite(want) && Math.abs(got - want) > 0.5
        ? `Ширина ограничена до ${Math.round(got)} мм: мешает край ребра или соседняя дверь. Двери не могут наезжать друг на друга.`
        : '' });
      return;
    }
    if (role === 'doorHinge') {
      const idx = Number(e.target.dataset.door);
      const res = setDoorHinge(contour(), idx, e.target.value);
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      state.panelError = '';
      apply(res.contour, state.sel);
      return;
    }
    if (role === 'doorMount') {
      const idx = Number(e.target.dataset.door);
      if (c.doors?.[idx] && c.doors[idx].kind === 'fixed') { c.doors[idx].mount = e.target.value === 'inset' ? 'inset' : 'overlay'; apply(c, state.sel); }
      return;
    }
    if (role === 'wallMount') {
      const idx = Number(e.target.dataset.edge);
      c.backWallMounts ??= {};
      if (e.target.value === 'default') delete c.backWallMounts[idx];
      else c.backWallMounts[idx] = e.target.value === 'inset' ? 'inset' : 'overlay';
      apply(c, state.sel);
      return;
    }
    if (role === 'cornerRadius' || role === 'cornerLegA' || role === 'cornerLegB') {
      const idx = Number(e.target.dataset.vertex);
      const current = cornerEditOf(c, idx);
      let edit;
      if (role === 'cornerRadius') {
        edit = { type: 'round', radius: Math.max(1, Number(e.target.value) || 0) };
      } else {
        const base = current?.type === 'cut' ? current : { type: 'cut', legA: 50, legB: 50 };
        edit = {
          type: 'cut',
          legA: Math.max(1, Number(role === 'cornerLegA' ? e.target.value : base.legA) || 0),
          legB: Math.max(1, Number(role === 'cornerLegB' ? e.target.value : base.legB) || 0)
        };
      }
      const res = setTopCorner(c, idx, edit);
      apply(res.contour, state.sel);
      return;
    }
    if (role === 'vertexRadius') {
      const idx = Number(e.target.dataset.vertex);
      const v = Number(e.target.value);
      c.countertop.radii ??= {};
      if (Number.isFinite(v) && v > 0) c.countertop.radii[idx] = v; else delete c.countertop.radii[idx];
      apply(c, state.sel);
      return;
    }
    if(role==='partitionCrossing'){
      const q=c.partitions?.[Number(e.target.dataset.part)];if(!q)return;
      q.crossingMode=e.target.value==='split'?'split':'stop';apply(c,state.sel);return;
    }
    if (role === 'partOffset') {
      const idx = Number(e.target.dataset.part);
      if (!c.partitions?.[idx]) return;
      const want = Number(e.target.value);
      const res = movePartition(c, idx, want, thickness());
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      state.panelError = '';
      apply(res.contour, state.sel, { note: Number.isFinite(want) && Math.abs(res.offset - want) > 0.5
        ? `Позиция ограничена: перегородка встала на ${Math.round(res.offset)} мм (мешают двери или другие перегородки).`
        : '' });
      return;
    }
    if(role==='shelfHeight'){
      const zi=Number(e.target.dataset.zone),item=Number(e.target.dataset.item),zone=c.shelves?.[zi];
      if(!zone)return;
      zone.heights[item]=Number(e.target.value);apply(c,state.sel);return;
    }
    if (role === 'shelfType') {
      const zi=Number(e.target.dataset.zone),zone=c.shelves?.[zi];
      if(!zone)return;
      const rawSpans=shelfSpans(c,zone.edge,c.points,thickness(),0);
      const mid=((zone.s0??0)+(zone.s1??0))/2;
      const sectionIndex=rawSpans.findIndex(s=>mid>=s.s0 && mid<=s.s1);
      const item=Number(e.target.dataset.item);
      zone.itemSettings??=[];zone.itemSettings[item]={...(zone.itemSettings[item]??{}),removable:e.target.value==='removable'};
      // Совместимость одноэлементных зон со старыми проектами.
      if(zone.heights.length===1){zone.removable=e.target.value==='removable';zone.gap=zone.removable?2:0;}
      zone.sectionFit=true;zone.sectionIndex=Math.max(0,sectionIndex);
      apply(c,state.sel);return;
    }
    if (role === 'shelfHeights') {
      const idx = Number(e.target.dataset.edge);
      const heights = e.target.value.split(',').map(s => Number(s.trim())).filter(v => Number.isFinite(v) && v > 0);
      c.shelves ??= [];
      // Зону можно править по индексу (выбранная зона) или по ребру (первая зона ребра;
      // новая зона встаёт в первый свободный промежуток — секцию).
      const zi = e.target.dataset.zone !== undefined
        ? Number(e.target.dataset.zone)
        : c.shelves.findIndex(z => z.edge === idx);
      if (heights.length) {
        if (zi >= 0 && c.shelves[zi]) c.shelves[zi] = { ...c.shelves[zi], heights };
        else {
          const spans = shelfSpans(c, idx, pts(), thickness(), 0);
          const span = spans[0] ?? { s0: 0, s1: (edgesOf(pts())[idx]?.length ?? 0) };
          c.shelves.push({ edge: idx, s0: span.s0, s1: span.s1, sectionFit:true, sectionIndex:0, removable:false, gap:0, heights });
        }
      } else if (zi >= 0) c.shelves.splice(zi, 1);
      apply(c, state.sel);
    }
  }

  // Крупные кнопки ± у числовых полей: попадать мышью легко, полки и позиции
  // двигаются без клавиатуры. Шаг — из атрибута step поля (или переданный явно).
  const stepperHtml = (step = 1) => `<span class="stp" data-stp="${step}"><button type="button" class="stp-btn" data-step="-1" tabindex="-1" aria-label="Меньше">−</button><button type="button" class="stp-btn" data-step="1" tabindex="-1" aria-label="Больше">+</button></span>`;

  // Степперы: клик — один шаг, УДЕРЖАНИЕ — автоповтор (как у высоты полки).
  // Логика на pointerdown, чтобы удержание работало безSeries кликов.
  panelHost?.addEventListener('pointerdown', e => {
    const stpBtn = e.target.closest?.('.stp-btn');
    if (!stpBtn || e.button !== 0) return;
    const wrap = stpBtn.closest('.stp');
    const input = wrap?.parentElement?.querySelector('input[type=number]') ?? wrap?.previousElementSibling;
    if (!input || input.type !== 'number') return;
    const applyStep = () => {
      const step = Number(wrap.dataset.stp) || Number(input.step) || 1;
      const dir = Number(stpBtn.dataset.step);
      const cur = Number(input.value);
      let v = (Number.isFinite(cur) ? cur : 0) + dir * step;
      if (Number.isFinite(Number(input.min)) && input.min !== '') v = Math.max(Number(input.min), v);
      if (Number.isFinite(Number(input.max)) && input.max !== '' && input.max) v = Math.min(Number(input.max), v);
      input.value = String(Math.round(v * 100) / 100);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    applyStep();
    e.preventDefault();
    let repeat = null;
    const timer = setTimeout(() => { repeat = setInterval(applyStep, 80); }, 420);
    const stop = () => { clearTimeout(timer); if (repeat) clearInterval(repeat); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });

  function onPanelClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const c = structuredClone(contour());
    c.countertop ??= { overhang: 0, radii: {}, pairs: [] };
    if (btn.dataset.ceCornerRound !== undefined) {
      const i = Number(btn.dataset.ceCornerRound);
      const room = topCornerRoom(contour(), i);
      const leg = Math.max(20, Math.min(100, Math.min(room.prevLen, room.nextLen) / 3));
      const R = Math.round(topCornerRadiusForLeg(contour(), i, leg) * 10) / 10;
      const res = setTopCorner(contour(), i, { type: 'round', radius: R });
      state.panelNote = `Скругление столешницы R${Math.round(R)}: тяните ручки на дуге — радиус растёт, корпус остаётся острым.`;
      apply(res.contour, { type: 'topcorner', vertex: i });
      return;
    }
    if (btn.dataset.ceCornerCut !== undefined) {
      const i = Number(btn.dataset.ceCornerCut);
      const c0 = contour();
      if ((c0?.countertop?.pairs ?? []).some(pr => Number(pr[0]) === i || Number(pr[1]) === i)) {
        state.panelError = 'Угол уже в паре «как один» — снимите закругление, затем ставьте срез.';
        renderPanel(); return;
      }
      const leg = Math.max(20, Number(btn.dataset.leg) || 50);
      const res = setTopCorner(c0, i, { type: 'cut', legA: leg, legB: leg });
      state.panelNote = `Срез 2×45°: катеты по ${leg} мм — тяните два кругляша независимо, углы среза меняются.`;
      apply(res.contour, { type: 'topcorner', vertex: i });
      return;
    }
    if (btn.dataset.ceCornerRemove !== undefined) {
      const i = Number(btn.dataset.ceCornerRemove);
      const res = setTopCorner(contour(), i, null);
      apply(res.contour, { type: 'vertex', index: i });
      return;
    }
    if(btn.dataset.ceOverhangReset!==undefined){delete c.countertop.edgeOverhangs?.[Number(btn.dataset.ceOverhangReset)];apply(c,state.sel);return;}
    if(btn.dataset.ceChamferBack!==undefined){toggleAutoChamfer(Number(btn.dataset.ceChamferBack));return;}
    if(btn.dataset.ceShelfItemRemove!==undefined){
      const zi=Number(btn.dataset.ceShelfItemRemove),item=Number(btn.dataset.item),zone=c.shelves?.[zi];
      if(!zone)return;zone.heights.splice(item,1);zone.itemSettings?.splice(item,1);
      if(!zone.heights.length)c.shelves.splice(zi,1);
      apply(c,null);return;
    }
    if (btn.dataset.ceDoorRemove !== undefined) {
      const res = removeDoor(contour(), Number(btn.dataset.ceDoorRemove));
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      apply(res.contour, null);
      return;
    }
    if (btn.dataset.ceShelfzoneRemove !== undefined) {
      const res = removeShelfZone(contour(), Number(btn.dataset.ceShelfzoneRemove));
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      apply(res.contour, null);
      return;
    }
    if (btn.dataset.ceDoorAdd !== undefined || btn.dataset.ceFacadeAdd !== undefined) {
      const edge = state.sel?.type === 'edge' ? state.sel.index : 0;
      const edges = edgesOf(pts());
      const res = placeDoor(contour(), edge, (edges[edge]?.length ?? 0) / 2, DOOR_DEFAULT, thickness());
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      if(btn.dataset.ceFacadeAdd!==undefined){res.contour.doors[res.index].kind='fixed';res.contour.frontPanels=false;}
      apply(res.contour, { type: 'door', index: res.index });
      return;
    }
    // Пресет «2 двери»: две одинаковые двери заполняют ребро; если ребро поделено
    // перегородками — по одной двери в каждый промежуток (считать руками не нужно).
    if (btn.dataset.ceDoorAdd2 !== undefined) {
      const edge = state.sel?.type === 'edge' ? state.sel.index : 0;
      const edges = edgesOf(pts());
      const edgeObj = edges[edge];
      if (!edgeObj) { state.panelError = 'Выберите ребро — пресет ставит двери на него.'; renderPanel(); return; }
      const faces = partitionFacesOnEdge(c, edge, thickness());
      const bounds = [0, ...faces.map(f => f.min), ...faces.map(f => f.max), edgeObj.length].sort((a, b) => a - b);
      const spans = [];
      for (let k = 0; k < bounds.length - 1; k++) {
        if (bounds[k + 1] - bounds[k] > DOOR_MIN * 2) spans.push([bounds[k], bounds[k + 1]]);
      }
      if (!spans.length) spans.push([0, edgeObj.length]);
      let next = contour(), lastIdx = -1;
      const targets = spans.length >= 2 ? spans.slice(0, 2) : [[spans[0][0], (spans[0][0] + spans[0][1]) / 2], [(spans[0][0] + spans[0][1]) / 2, spans[0][1]]];
      for (const [s0, s1] of targets) {
        const res = placeDoor(next, edge, (s0 + s1) / 2, Math.round(s1 - s0), thickness());
        if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
        next = res.contour;
        lastIdx = res.index;
      }
      state.panelNote = 'Поставлены 2 двери с зазорами по правилам (2 мм до корпуса, 2 мм между полотнами).';
      apply(next, lastIdx >= 0 ? { type: 'door', index: lastIdx } : null);
      return;
    }
    if (btn.dataset.cePartAdd !== undefined) {
      const edge = state.sel?.type === 'edge' ? state.sel.index : 0;
      const edges = edgesOf(pts());
      const res = placePartition(contour(), edge, Math.round(edges[edge]?.length / 2 ?? 100), thickness());
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      apply(res.contour, { type: 'partition', index: res.index });
      return;
    }
    if (btn.dataset.cePartRemove !== undefined) {
      const res = removePartition(contour(), Number(btn.dataset.cePartRemove));
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      apply(res.contour, null);
      return;
    }
    if (btn.dataset.ceVertexDelete !== undefined) {
      const res = deleteVertex(contour(), Number(btn.dataset.ceVertexDelete));
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      apply(res.contour, null, { refit: true });
      return;
    }
    if (btn.dataset.cePairDrop !== undefined) {
      const idx = Number(btn.dataset.cePairDrop);
      const pair = c.countertop.pairs?.[idx];
      if (pair) {
        c.countertop.pairs.splice(idx, 1);
        delete c.countertop.radii?.[Number(pair[0])];
        delete c.countertop.radii?.[Number(pair[1])];
      }
      apply(c, null);
      return;
    }
    if (btn.dataset.cePairFit !== undefined) {
      const a = Number(btn.dataset.cePairFit);
      const input = panelHost.querySelector('[data-ce-role="pairRadiusFit"]');
      const R = Number(input?.value);
      if (!Number.isFinite(R) || R <= 0) { state.panelError = 'Введите радиус.'; renderPanel(); return; }
      const res = fitPairToRadius(contour(), a, R);
      if (!res.ok) { state.panelError = res.reason; renderPanel(); return; }
      const next = res.contour;
      next.countertop ??= { overhang: 0, radii: {}, pairs: [] };
      next.countertop.radii ??= {};
      next.countertop.radii[a] = R;
      next.countertop.radii[(a + 1) % next.points.length] = R;
      const pairs = (next.countertop.pairs ?? []).filter(pr => !(Number(pr[0]) === a || Number(pr[1]) === a));
      pairs.push([a, (a + 1) % next.points.length]);
      next.countertop.pairs = pairs;
      apply(next, { type: 'pair', a, b: (a + 1) % next.points.length }, { refit: true });
      return;
    }
    if (btn.dataset.cePairApply !== undefined) {
      const a = Number(btn.dataset.cePairApply);
      const input = panelHost.querySelector('[data-ce-role="pairRadiusApply"]');
      const R = Number(input?.value);
      if (!Number.isFinite(R) || R <= 0) { state.panelError = 'Введите радиус.'; renderPanel(); return; }
      const min = minPairRadius(c.points, a);
      if (Number.isFinite(min) && R < min - 0.5) {
        state.panelError = `Радиус ${Math.round(R)} мм не покрывает скос: минимум ≈ ${Math.round(min)} мм (1.71 × скоса). Увеличьте радиус или укоротите скос.`;
        renderPanel(); return;
      }
      const n = c.points.length;
      c.countertop.radii ??= {};
      c.countertop.radii[a] = R;
      c.countertop.radii[(a + 1) % n] = R;
      const pairs = (c.countertop.pairs ?? []).filter(pr => !(Number(pr[0]) === a || Number(pr[1]) === a));
      pairs.push([a, (a + 1) % n]);
      c.countertop.pairs = pairs;
      apply(c, { type: 'pair', a, b: (a + 1) % n });
    }
  }

  return { render, renderPanel, setTool, state, worldToClient, clientToWorld, fit: () => { fitView(); render(); renderPanel(); } };
}
