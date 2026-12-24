// Внутреннее сопряжение столешницы не обязывает скрытые горизонтальные детали
// повторять его диагональ. Индексы исходных рёбер сохраняются для кромления дна.
import {lineIntersect,sub} from './contour.js';
export function squareInnerCorners(poly,pairs=[]){
 const replacements=new Map(),skip=new Set(),n=poly.length;
 for(const {first,last} of pairs){
  const A=poly[first],B=poly[last],P=poly[(first-1+n)%n],Q=poly[(last+1)%n];
  const hit=lineIntersect(A,sub(A,P),B,sub(Q,B));
  if(!hit)continue;
  replacements.set(first,{point:hit.point,edge:last});skip.add(last);
 }
 const result=[],sourceEdges=[];
 poly.forEach((p,i)=>{if(skip.has(i))return;const r=replacements.get(i);result.push(r?.point??p);sourceEdges.push(r?.edge??i);});
 return {poly:result,sourceEdges};
}
