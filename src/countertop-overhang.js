// Свес задаётся по нарисованным рёбрам, а не по сторонам ограничивающего прямоугольника.
export function edgeOverhangsOf(contour){
 const common=Number(contour?.countertop?.overhang??0),fallback=Number.isFinite(common)?Math.max(0,common):0;
 const values=contour?.countertop?.edgeOverhangs??{};
 return (contour?.points??[]).map((_,i)=>{
  const raw=values[i];if(raw===undefined||raw===null||raw==='')return fallback;
  const n=Number(raw);return Number.isFinite(n)?Math.max(0,n):fallback;
 });
}
export function remapEdgeOverhangs(countertop,mapEdge,duplicate){
 if(!countertop?.edgeOverhangs)return;
 const next={};
 for(const [key,value] of Object.entries(countertop.edgeOverhangs)){
  const old=Number(key),j=mapEdge(old);if(j!==null&&j!==undefined)next[j]=value;
  if(duplicate&&old===duplicate.from)next[duplicate.to]=value;
 }
 countertop.edgeOverhangs=next;
}
