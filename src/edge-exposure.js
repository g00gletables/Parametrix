// Проверка реальной закрытости ВЕРТИКАЛЬНЫХ торцов по геометрии деталей,
// а не по роли смежного ребра ('back' само по себе не закрывает торец).
export function verticalFootprint(inst) {
  if(inst.footprint)return inst.footprint;
  const a=-(inst.rotation?.y??0),dx=Math.cos(a),dz=Math.sin(a);
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([s,n])=>({
    x:inst.position.x+s*dx*inst.size.x/2-n*dz*inst.size.z/2,
    z:inst.position.z+s*dz*inst.size.x/2+n*dx*inst.size.z/2
  }));
}
function inside(p,poly) {
  let pos=false,neg=false;
  for(let i=0;i<poly.length;i++){
    const a=poly[i],b=poly[(i+1)%poly.length],c=(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x);
    if(c>0.001)pos=true;if(c< -0.001)neg=true;
  }
  return !(pos&&neg);
}
export function verticalEndClosed(inst,side,instances) {
  const f=verticalFootprint(inst),angle=-(inst.rotation?.y??0),dx=Math.cos(angle),dz=Math.sin(angle);
  const ends=f.map((a,k)=>{const b=f[(k+1)%f.length],len=Math.hypot(b.x-a.x,b.z-a.z);return {a,b,parallel:len?Math.abs(((b.x-a.x)*dx+(b.z-a.z)*dz)/len):1,s:((a.x+b.x)/2-inst.position.x)*dx+((a.z+b.z)/2-inst.position.z)*dz};})
    .filter(e=>e.parallel<0.99999).sort((a,b)=>a.s-b.s);
  const {a,b}=side==='left'?ends[0]:ends.at(-1);
  const lo=inst.position.y-inst.size.y/2,hi=inst.position.y+inst.size.y/2;
  const candidates=instances.filter(o=>o!==inst&&o.thicknessAxis==='z' && o.position.y-o.size.y/2<=lo+0.01&&o.position.y+o.size.y/2>=hi-0.01);
  return [0.1,0.5,0.9].every(t=>{
    const p={x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t};
    return candidates.some(o=>inside(p,verticalFootprint(o)));
  });
}
