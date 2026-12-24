// Реальные расстояния между материалом деталей в плане, а не между осевыми линиями.
import {verticalFootprint} from './edge-exposure.js';
const EPS=1e-7;
const cross=(a,b,c)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
function pointSegment(p,a,b){
 const x=b.x-a.x,z=b.z-a.z,len=x*x+z*z;
 const t=len?Math.max(0,Math.min(1,((p.x-a.x)*x+(p.z-a.z)*z)/len)):0;
 return Math.hypot(p.x-a.x-t*x,p.z-a.z-t*z);
}
function inside(p,poly){
 let pos=false,neg=false;
 for(let i=0;i<poly.length;i++){const v=cross(poly[i],poly[(i+1)%poly.length],p);if(v>EPS)pos=true;if(v< -EPS)neg=true;}
 return !(pos&&neg);
}
// Выпуклые профили: пересечение даёт 0, иначе минимум по всем парам рёбер.
export function polygonDistance(a,b){
 if(a.some(p=>inside(p,b))||b.some(p=>inside(p,a)))return 0;
 let best=Infinity;
 for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++){
  const A=a[i],B=a[(i+1)%a.length],C=b[j],D=b[(j+1)%b.length];
  if(cross(A,B,C)*cross(A,B,D)<-EPS&&cross(C,D,A)*cross(C,D,B)<-EPS)return 0;
  best=Math.min(best,pointSegment(A,C,D),pointSegment(B,C,D),pointSegment(C,A,B),pointSegment(D,A,B));
 }
 return best;
}
const verticalOverlap=(a,b)=>Math.min(a.position.y+a.size.y/2,b.position.y+b.size.y/2)-Math.max(a.position.y-a.size.y/2,b.position.y-b.size.y/2)>EPS;
// Укорочение торцов сохраняет скос существующего профиля и обе пласти детали.
function profileOf(inst){
 const dir={x:Math.cos(-(inst.rotation?.y??0)),z:Math.sin(-(inst.rotation?.y??0))},n={x:-dir.z,z:dir.x};
 const local=verticalFootprint(inst).map(p=>({s:(p.x-inst.position.x)*dir.x+(p.z-inst.position.z)*dir.z,n:(p.x-inst.position.x)*n.x+(p.z-inst.position.z)*n.z}));
 const low=Math.min(...local.map(p=>p.n)),high=Math.max(...local.map(p=>p.n));
 const outer=local.filter(p=>Math.abs(p.n-low)<0.001).map(p=>p.s),inner=local.filter(p=>Math.abs(p.n-high)<0.001).map(p=>p.s);
 const bounds={loOuter:Math.min(...outer),hiOuter:Math.max(...outer),loInner:Math.min(...inner),hiInner:Math.max(...inner)};
 return {dir,n,low,high,...bounds,center:{...inst.position}};
}
function polygon(p,left=0,right=0){
 return [[p.loOuter+left,p.low],[p.hiOuter-right,p.low],[p.hiInner-right,p.high],[p.loInner+left,p.high]].map(([s,n])=>({x:p.center.x+p.dir.x*s+p.n.x*n,z:p.center.z+p.dir.z*s+p.n.z*n}));
}
export function fitDoorContacts(instances,{gap=2,minWidth=100}={}){
 const errors=[],contacts=[];
 for(const inst of instances.filter(i=>i.joinKind==='door')){
  const p=profileOf(inst);let left=0,right=0;
  const obstacles=instances.filter(o=>o!==inst&&o.thicknessAxis==='z'&&verticalOverlap(inst,o));
  for(const other of obstacles){
   const target=verticalFootprint(other),current=polygon(p,left,right);
   if(polygonDistance(current,target)>=gap-0.00001)continue;
   // Проекция ДЛИННОЙ косой панели может пересекать середину двери, хотя
   // материал соприкасается лишь у торца. Проверяем сами половины профиля,
   // а не центр/габарит препятствия. Сечение в середине отделяет торцевой
   // контакт от пересечения внутри полотна, которое нельзя исправлять молча.
   const lerp=(a,b,t)=>({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});
   const slice=(lo,hi)=>[lerp(current[0],current[1],lo),lerp(current[0],current[1],hi),lerp(current[3],current[2],hi),lerp(current[3],current[2],lo)];
   if(polygonDistance(slice(0.499999,0.500001),target)<gap-0.00001){errors.push({code:'DOOR_INTERSECTS_PANEL',frontIndex:inst.frontIndex,other:other.id,message:`Дверь ${inst.frontIndex+1} пересекается с деталью «${other.name}» внутри полотна. Измените положение или ширину двери.`});break;}
   const side=polygonDistance(slice(0,0.5),target)<gap-0.00001?'left':'right';
   const maxTrim=Math.min(p.hiOuter-p.loOuter,p.hiInner-p.loInner)-minWidth-left-right;
   if(maxTrim<=EPS){errors.push({code:'DOOR_CONTACT_NO_SPACE',frontIndex:inst.frontIndex,message:`Двери ${inst.frontIndex+1} не хватает места для зазора ${gap} мм до детали «${other.name}».`});break;}
   const at=t=>polygon(p,left+(side==='left'?t:0),right+(side==='right'?t:0));
   if(polygonDistance(at(maxTrim),target)<gap-0.00001){errors.push({code:'DOOR_CONTACT_NO_SPACE',frontIndex:inst.frontIndex,message:`Зазор ${gap} мм до детали «${other.name}» делает дверь ${inst.frontIndex+1} уже допустимых ${minWidth} мм.`});break;}
   // Отсечение параллельной торцевой плоскостью даёт вложенные профили:
   // расстояние до препятствия не убывает, поэтому годится бисекция.
   let a=0,b=maxTrim;
   for(let k=0;k<48;k++){const m=(a+b)/2;if(polygonDistance(at(m),target)<gap)a=m;else b=m;}
   if(side==='left')left+=b;else right+=b;
   contacts.push({door:inst.id,frontIndex:inst.frontIndex,other:other.id,side,trim:b,gap});
  }
  if(left+right>EPS){
   const shape=polygon(p,left,right),sMin=Math.min(p.loOuter+left,p.loInner+left),sMax=Math.max(p.hiOuter-right,p.hiInner-right),s=(sMin+sMax)/2;
   inst.footprint=shape;inst.size.x=sMax-sMin;
   inst.position.x=p.center.x+p.dir.x*s;inst.position.z=p.center.z+p.dir.z*s;
   inst.aabbMin.x=Math.min(...shape.map(v=>v.x));inst.aabbMax.x=Math.max(...shape.map(v=>v.x));inst.aabbMin.z=Math.min(...shape.map(v=>v.z));inst.aabbMax.z=Math.max(...shape.map(v=>v.z));
   inst.contactTrim={left,right};
  }
 }
 // Независимая финальная проверка: последующие подрезки не должны оставлять пересечения.
 for(const a of instances.filter(i=>i.joinKind==='door'))for(const b of instances){
  if(a===b||b.thicknessAxis!=='z'||!verticalOverlap(a,b))continue;
  if(polygonDistance(verticalFootprint(a),verticalFootprint(b))<gap-0.0001&&!errors.some(e=>e.frontIndex===a.frontIndex))errors.push({code:'DOOR_CONTACT_INVALID',frontIndex:a.frontIndex,message:`Не удалось выдержать зазор ${gap} мм между дверью ${a.frontIndex+1} и деталью «${b.name}».`});
 }
 return {errors,contacts};
}
