import {partitionLayout} from './partition-layout.js';
import {edgesOf,dot,sub,add,mul,lineIntersect,EPS} from './contour.js';

// Точки привязки разметки. Две грани перегородки различаются: накладное
// полотно одного проёма накрывает её целиком, вкладное останавливается до грани.
export function frontAnchors(contour,edgeIndex,T=16) {
  const edges=edgesOf(contour.points??[]),edge=edges[edgeIndex];if(!edge)return [];
  const n=edges.length;
  const out=[];
  // Неподвижные стеновые панели на СМЕЖНЫХ рёбрах: их торец у общей вершины — полноценная
  // опора для ручки двери (кругляш панели). Перечисляем ПЕРЕД стенками, чтобы при равной
  // дистанции дверь примагнитилась к панели, а не к «голому» углу корпуса.
  (contour.doors??[]).forEach((f,fi)=>{
    if(f.kind!=='fixed')return;
    const fe=Number(f.edge);
    if(!Number.isFinite(fe)||fe===Number(edgeIndex))return; // соседство на своём ребре считается отдельно
    const feEdge=edges[fe];if(!feEdge)return;
    const touchesStart=Math.abs(Number(f.start))<=0.2;        // панель доходит до вершины fe
    const touchesEnd=Math.abs(Number(f.end)-feEdge.length)<=0.2; // панель доходит до вершины fe+1
    // Наше ребро начинается в вершине edgeIndex и заканчивается в вершине edgeIndex+1.
    // Конец панели у нашей начальной вершины → якорь в s=0; начало панели у нашей
    // конечной вершины → якорь в s=edge.length.
    if(touchesEnd&&(fe+1)%n===Number(edgeIndex))out.push({type:'facade',facade:fi,side:'end',s:0});
    if(touchesStart&&fe===(Number(edgeIndex)+1)%n)out.push({type:'facade',facade:fi,side:'start',s:edge.length});
  });
  out.push({s:0,type:'wall',end:'start'},{s:edge.length,type:'wall',end:'end'});
  const sources=(contour.partitions??[]).flatMap((q,index)=>{
    const e=edges[q.edge];if(!e)return [];
    const start=add(e.a,mul(e.dir,q.offset));let far=Infinity;
    for(const wall of edges){const h=lineIntersect(start,e.inward,wall.a,wall.dir);if(!h)continue;const t=dot(sub(h.point,start),e.inward),u=dot(sub(h.point,wall.a),wall.dir);if(t>EPS&&u>=-EPS&&u<=wall.length+EPS)far=Math.min(far,t);}
    return Number.isFinite(far)?[{start,dir:e.inward,t0:0,t1:far,mode:q.crossingMode??'stop',index}]:[];
  });
  const pieces=partitionLayout(sources,T);
  for(const [index,q] of (contour.partitions??[]).entries()) {
    const pe=edges[q.edge];if(!pe)continue;
    const start=add(pe.a,mul(pe.dir,q.offset));
    let pos=null;
    if(q.edge===edgeIndex)pos=q.offset;
    else {
      let nearest=Infinity,target=-1;
      for(const e of edges) {
        const hit=lineIntersect(start,pe.inward,e.a,e.dir);if(!hit)continue;
        const t=dot(sub(hit.point,start),pe.inward),s=dot(sub(hit.point,e.a),e.dir);
        if(t>EPS && s>=-EPS && s<=e.length+EPS && t<nearest){nearest=t;target=e.index;}
      }
      const reaches=pieces.filter(p=>p.index===index).some(p=>p.t1>=nearest-0.01);
      if(target===edgeIndex && reaches) {
        const hit=lineIntersect(start,pe.inward,edge.a,edge.dir);
        if(hit)pos=dot(sub(hit.point,edge.a),edge.dir);
      }
    }
    if(pos===null)continue;
    const projection=Math.abs(dot(edge.dir,pe.dir));if(projection<1e-5)continue;
    const half=T/2/projection;
    for(const side of ['before','after'])out.push({type:'partition',partition:index,side,s:pos+(side==='before'?-half:half),center:pos,half});
  }
  return out;
}
export function matchingFrontAnchor(contour,edge,s,T=16,tolerance=0.15) {
  return frontAnchors(contour,edge,T).filter(a=>Math.abs(a.s-s)<=tolerance).sort((a,b)=>Math.abs(a.s-s)-Math.abs(b.s-s))[0]??null;
}
export function resolveFronts(contour,T=16) {
  return (contour.doors??[]).map(d=>{
    const out={...d,anchors:{...d.anchors}};
    for(const side of ['start','end']) {
      const anchor=d.anchors?.[side];if(!anchor)continue;
      const target=frontAnchors(contour,d.edge,T).find(a=>a.type===anchor.type && (a.type==='wall'?a.end===anchor.end:a.type==='facade'?(a.facade===anchor.facade&&a.side===anchor.side):a.partition===anchor.partition&&a.side===anchor.side));
      if(target)out[side]=target.s;
      else delete out.anchors[side];
    }
    return out;
  });
}
export function magnetFront(contour,index,side,s,T=16,tolerance=10) {
  const d=contour.doors?.[index];if(!d)return {s,anchor:null};
  const target=matchingFrontAnchor(contour,d.edge,s,T,tolerance);
  return {s:target?.s??s,anchor:target?Object.fromEntries(Object.entries(target).filter(([key])=>!['s','center','half'].includes(key))):null};
}
