import {EPS,dot,sub,add,mul,lineIntersect} from './contour.js';
// Поздняя перегородка не проходит сквозь материал уже поставленных деталей.
// Возвращает реальные отдельные детали; stop — только до ближайшей опоры.
export function partitionLayout(segments,T) {
  const result=[];
  for(const source of segments) {
    const hits=[];
    for(const older of result) {
      const hit=lineIntersect(source.start,source.dir,older.start,older.dir);
      if(!hit)continue;
      const t=dot(sub(hit.point,source.start),source.dir),u=dot(sub(hit.point,older.start),older.dir);
      const sin=Math.abs(source.dir.x*older.dir.y-source.dir.y*older.dir.x);
      if(sin<1e-6 || u<older.t0-EPS || u>older.t1+EPS || t<=source.t0+EPS || t>=source.t1-EPS)continue;
      const half=T/2/sin;hits.push([t-half,t+half]);
    }
    hits.sort((a,b)=>a[0]-b[0]);
    let ranges=[{t0:source.t0,t1:source.t1,nearClosed:source.nearClosed,farClosed:source.farClosed}];
    if(source.mode==='stop' && hits.length)ranges=[{...ranges[0],t1:Math.max(source.t0,hits[0][0]),farClosed:true}];
    else for(const [lo,hi] of hits)ranges=ranges.flatMap(r=>{
      if(lo>=r.t1-EPS||hi<=r.t0+EPS)return [r];
      const out=[];
      if(lo>r.t0+EPS)out.push({...r,t1:lo,farClosed:true});
      if(hi<r.t1-EPS)out.push({...r,t0:hi,nearClosed:true});
      return out;
    });
    for(const [piece,r] of ranges.entries())if(r.t1-r.t0>EPS)result.push({...source,...r,piece});
  }
  return result;
}
