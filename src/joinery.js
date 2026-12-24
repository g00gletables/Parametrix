// Стыки вертикальных панелей в плане. Геометрия едина для спецификации и 3D.
import { EPS, add, sub, mul, dot, lineIntersect, norm, segmentsIntersect, pointInPolygon } from './contour.js';
const along = (p,e) => dot(sub(p,e.a),e.dir);
const lineAt = (s,offset) => add(s.edge.a,mul(s.edge.inward,offset));

// ── Истинный ус на косом стыке ─────────────────────────────────────────────────
// Панели с торцами под 45° (диагональные задние стенки и смежные с ними) обязаны
// сходиться по ОДНОЙ плоскости запила — биссектрисе угла между рёбрами. Старый
// односторонний нахлёст (приёмник пилен по плоскости владельца, владелец — с
// квадратным торцом) оставлял щель у наружного угла и копланарные грани, которые
// «накладывались» друг на друга в 3D.

// Наложение полигонов: строгое пересечение границ или вершина одного внутри другого.
// Вершины слегка стягиваются к центроиду, чтобы касание по общей грани (сам ус)
// не считалось наложением.
const polyOverlaps = (A,B) => {
  if (!A?.length || !B?.length) return true; // посчитать не удалось — консервативно «да»
  const segs = P => P.map((p,i) => [p, P[(i+1)%P.length]]);
  const shrink = P => {
    const cx = P.reduce((s,p) => s+p.x, 0)/P.length, cy = P.reduce((s,p) => s+p.y, 0)/P.length;
    return P.map(p => ({ x: cx+(p.x-cx)*0.985, y: cy+(p.y-cy)*0.985 }));
  };
  for (const [P,Q] of [[shrink(A),B],[shrink(B),A]])
    for (const [p1,p2] of segs(P))
      for (const [q1,q2] of segs(Q))
        if (segmentsIntersect(p1,p2,q1,q2) || pointInPolygon(p1,Q)) return true;
  return false;
};

// Торец панели по плоскости запила (V, m): наружная и внутренняя грани получают свои
// s-координаты — прямой запил с углом относительно квадратного торца. atEnd — какой
// конец пилится (у задних панелей оба конца участвуют в разных стыках).
function cutStripAtMiter(s,V,m,atEnd) {
  const oldEnd = atEnd ? Math.max(s.hiOuter,s.hiInner) : Math.min(s.loOuter,s.loInner);
  const pOut = lineIntersect(lineAt(s,s.center-s.thickness/2),s.edge.dir,V,m);
  const pIn = lineIntersect(lineAt(s,s.center+s.thickness/2),s.edge.dir,V,m);
  if (!pOut || !pIn) return false;
  const sOut = along(pOut.point,s.edge), sIn = along(pIn.point,s.edge);
  if (!Number.isFinite(sOut) || !Number.isFinite(sIn)) return false;
  // Запил обязан лежать у самого торца и быть соразмерен толщине — иначе рез
  // пришёлся бы не с той стороны (проверяется и контролем наложения).
  if (Math.abs(sOut-sIn) > s.thickness*3+1) return false;
  if (Math.abs((sOut+sIn)/2-oldEnd) > s.thickness*2+1) return false;
  const keys = atEnd ? ['hiOuter','hiInner'] : ['loOuter','loInner'];
  s[keys[0]] = sOut; s[keys[1]] = sIn;
  const bevel = Math.acos(Math.min(1,Math.abs(dot(s.edge.dir,{x:-m.y,y:m.x}))))*180/Math.PI;
  if (atEnd) { s.rightBevel = bevel; s.rightClosed = true; }
  else { s.leftBevel = bevel; s.leftClosed = true; }
  return true;
}

// Попытка истинного уса: обе панели равной толщины, кроятся вровень со своими
// нарисованными рёбрами (одинаковая подрезка) — тогда кончики запила ложатся ровно
// на угол контура и не подрезаются внешним габаритом. Хотя бы одна — задняя/корпусная
// (двери и фасады стыкуются своими правилами). При неудаче — прежняя логика.
function miterObliqueStrips(a,b) {
  const joinable = s => s.kind === 'back' || s.kind === 'panel';
  if (!joinable(a) || !joinable(b)) return false;
  if (a.kind !== 'back' && b.kind !== 'back') return false; // панель×панель ведёт общая ветка
  if (Math.abs(a.thickness-b.thickness) > 0.01) return false;
  if (!!a.outside !== !!b.outside) return false; // разные плоскости установки — ус не построить
  // Равная подрезка: обе панели либо вровень с контуром (подрезаны), либо обе утоплены.
  // Нахлёст на неподрезанном ребре (панель снаружи контура) исключает ус — кончик
  // вылезет за габарит и его срежет внешний контур, сломав стык.
  if (a.trim !== b.trim || (a.trim <= 0 && (a.outside || b.outside))) return false;
  const V = lineIntersect(a.edge.a,a.edge.dir,b.edge.a,b.edge.dir);
  if (!V) return false;
  const m = norm(sub(a.edge.dir,b.edge.dir)); // биссектриса клина между панелями
  if (!m.x && !m.y) return false;
  const save = s => ({ loOuter:s.loOuter, loInner:s.loInner, hiOuter:s.hiOuter, hiInner:s.hiInner,
    leftBevel:s.leftBevel, rightBevel:s.rightBevel, leftClosed:s.leftClosed, rightClosed:s.rightClosed });
  const sa = save(a), sb = save(b);
  // a — панель «до» вершины (пилим её конец hi), b — «после» (конец lo).
  if (!cutStripAtMiter(a,V.point,m,true) || !cutStripAtMiter(b,V.point,m,false)
    || polyOverlaps(stripFootprint(a),stripFootprint(b))) {
    Object.assign(a,sa); Object.assign(b,sb);
    return false;
  }
  return true;
}

export function joinVerticalStrips(strips, edgeCount, { gap=2, backPriority=[] }={}) {
  const rank = s => { const k=backPriority.indexOf(s.drawnEdge);return k<0?1e6:k; };
  for(let v=0;v<edgeCount;v++) {
    const before=strips.find(s=>s.edge.index===(v-1+edgeCount)%edgeCount && s.atEnd);
    const after=strips.find(s=>s.edge.index===v && s.atStart);
    if(!before || !after || before.skipJoin || after.skipJoin) continue;
    // Фасад не является продолжением боковины корпуса: вкладной ставится в проём,
    // накладной закрывает торец боковины. Между ними не делаем усовой рез.
    const body=s=>s.kind==='panel';
    const facade=s=>s.kind==='door'||s.kind==='facade';
    if((body(before)&&facade(after)) || (body(after)&&facade(before)))continue;
    // Неподвижная стеновая панель и дверь: усовой рез запрещён. Дверь обязана не
    // доходить до панели 2 мм (doorGapBetween) — иначе её полотно упирается в торец
    // панели и не открывается. Зазор обычно уже оставлен системой опор (gapL/gapR);
    // здесь добираем его по факту, если разметка двери всё же дошла до вершины.
    const fixedPanel=s=>s.kind==='facade';
    const movable=s=>s.kind==='door';
    if((fixedPanel(before)&&movable(after))||(fixedPanel(after)&&movable(before))){
      const door=fixedPanel(before)?after:before,doorAtStart=door===after;
      if(doorAtStart&&door.loOuter<=EPS){door.loOuter+=gap;door.loInner+=gap;}
      else if(!doorAtStart&&door.hiOuter>=door.edge.length-EPS){door.hiOuter-=gap;door.hiInner-=gap;}
      continue;
    }
    const a=before,b=after;
    const cross=a.edge.dir.x*b.edge.dir.y-a.edge.dir.y*b.edge.dir.x;
    if(Math.abs(cross)<1e-6) continue;
    const backA=a.kind==='back',backB=b.kind==='back';
    // Косой стык (45°-скосы, диагональные задние панели): сначала пробуем истинный ус —
    // обе панели пилятся по одной плоскости без щелей и наложений.
    if(Math.abs(dot(a.edge.dir,b.edge.dir))>EPS && miterObliqueStrips(a,b)) continue;
    if(backA || backB) {
      // Накладная стенка накрывает боковину; утопленная помещается МЕЖДУ боковинами.
      // У пары задних стенок победитель задаётся оператором, а не порядком индексов.
      let owner;
      if(backA && backB) owner=rank(a)<=rank(b)?a:b;
      else {const back=backA?a:b;owner=back.outside?back:(backA?b:a);}
      const receiver=owner===a?b:a;
      const receiverStart=receiver===b,ownerStart=owner===b;
      const ownerFace=owner.center+owner.thickness/2;
      const hits=[-1,1].map(sign=>lineIntersect(lineAt(receiver,receiver.center+sign*receiver.thickness/2),receiver.edge.dir,lineAt(owner,ownerFace),owner.edge.dir));
      if(hits.some(h=>!h))continue;
      const ss=hits.map(h=>along(h.point,receiver.edge));
      const end=receiverStart?Math.max(...ss):Math.min(...ss);
      const keys=receiverStart?['loOuter','loInner']:['hiOuter','hiInner'];
      // На косом стыке обе пласти должны доходить до одной плоскости опоры.
      // Один общий s оставлял треугольную щель у вкладного диагонального задника.
      const oblique=Math.abs(dot(a.edge.dir,b.edge.dir))>EPS;
      if(oblique){
        receiver[keys[0]]=ss[0];receiver[keys[1]]=ss[1];
        receiver[receiverStart?'leftBevel':'rightBevel']=Math.acos(Math.min(1,Math.abs(dot(receiver.edge.dir,owner.edge.inward))))*180/Math.PI;
      }else for(const k of keys)receiver[k]=end;
      receiver[receiverStart?'leftClosed':'rightClosed']=true;
      owner[ownerStart?'leftClosed':'rightClosed']=false;
      // Через другой задник накладная панель доходит до его наружной грани.
      if(backA&&backB) {
        const line=lineAt(receiver,receiver.center-receiver.thickness/2);
        const hit=lineIntersect(lineAt(owner,owner.center),owner.edge.dir,line,receiver.edge.dir);
        if(hit) {const s=along(hit.point,owner.edge);owner[ownerStart?'loOuter':'hiOuter']=s;owner[ownerStart?'loInner':'hiInner']=s;}
      }
      continue;
    }
    // Сопряжение лицевых/корпусных панелей: две грани сходятся на общем усовом
    // резе. Зазор задаётся ПО НОРМАЛИ к стыку (не по длине ребра).
    const intersection = sign => lineIntersect(lineAt(a,a.center+sign*a.thickness/2),a.edge.dir,lineAt(b,b.center+sign*b.thickness/2),b.edge.dir)?.point;
    const outer=intersection(-1),inner=intersection(1);
    if(!outer||!inner)continue;
    const cut=norm(sub(inner,outer)),normal={x:-cut.y,y:cut.x};
    const reveal=a.kind==='door'||b.kind==='door'?gap:0;
    const bothDoors=a.kind==='door'&&b.kind==='door';
    const shiftA=(a.kind==='door'?(bothDoors?reveal/2:reveal):0)/Math.max(0.01,Math.abs(dot(a.edge.dir,normal)));
    const shiftB=(b.kind==='door'?(bothDoors?reveal/2:reveal):0)/Math.max(0.01,Math.abs(dot(b.edge.dir,normal)));
    a.hiOuter=along(outer,a.edge)-shiftA;a.hiInner=along(inner,a.edge)-shiftA;
    b.loOuter=along(outer,b.edge)+shiftB;b.loInner=along(inner,b.edge)+shiftB;
    a.rightClosed=reveal===0;b.leftClosed=reveal===0;
    a.rightBevel=Math.acos(Math.min(1,Math.abs(dot(a.edge.dir,normal))))*180/Math.PI;
    b.leftBevel=Math.acos(Math.min(1,Math.abs(dot(b.edge.dir,normal))))*180/Math.PI;
  }
  return strips;
}

export function stripFootprint(strip) {
  const s=strip;
  return [[s.loOuter,s.center-s.thickness/2],[s.hiOuter,s.center-s.thickness/2],
    [s.hiInner,s.center+s.thickness/2],[s.loInner,s.center+s.thickness/2]]
    .map(([d,n])=>add(add(s.edge.a,mul(s.edge.dir,d)),mul(s.edge.inward,n)));
}
