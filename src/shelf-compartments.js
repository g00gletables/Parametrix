// Реальные связные отсеки: внутренний полигон минус объёмы перегородок.
// Не пересечение с полосой выбранного ребра: Г-полка должна заполнять обе ветви.
import boolean from './lib/polygon-clipping.js';
import {ensureCCW,signedArea,edgesOf,dot,sub} from './contour.js';
const ring=poly=>poly.map(p=>[p.x,p.y]);
export function pointInShape(p,poly){
 let inside=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){
  const a=poly[j],b=poly[i],dx=b.x-a.x,dy=b.y-a.y,dd=dx*dx+dy*dy;
  const u=dd?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/dd)):0;
  if(Math.hypot(p.x-a.x-u*dx,p.y-a.y-u*dy)<0.001)return true;
  if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
 }
 return inside;
}
export function shelfCompartments(cavity,pieces,T,gap=0){
 const obstacles=pieces.map(p=>{
  const n={x:-p.dir.y,y:p.dir.x},half=T/2+gap;
  return [[p.t0-gap,-half],[p.t1+gap,-half],[p.t1+gap,half],[p.t0-gap,half]].map(([t,w])=>({x:p.start.x+p.dir.x*t+n.x*w,y:p.start.y+p.dir.y*t+n.y*w}));
 });
 const multi=obstacles.length?boolean.difference([ring(cavity)],...obstacles.map(o=>[ring(o)])):[[ring(cavity)]];
 return multi.map(p=>({poly:ensureCCW((p[0].length>1&&p[0][0][0]===p[0].at(-1)[0]&&p[0][0][1]===p[0].at(-1)[1]?p[0].slice(0,-1):p[0]).map(([x,y])=>({x,y}))),holes:p.slice(1)}))
 .filter(c=>c.poly.length>=3&&Math.abs(signedArea(c.poly))>1);
}
export function nearestCompartment(cells,seed){
 const inside=cells.find(c=>pointInShape(seed,c.poly));if(inside)return inside;
 let best=null,dist=Infinity;
 for(const cell of cells)for(const e of edgesOf(cell.poly)){
  const s=Math.max(0,Math.min(e.length,dot(sub(seed,e.a),e.dir))),d=Math.hypot(seed.x-e.a.x-e.dir.x*s,seed.y-e.a.y-e.dir.y*s);
  if(d<dist){dist=d;best=cell;}
 }
 return best;
}
