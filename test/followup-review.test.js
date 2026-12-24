import test from 'node:test';
import assert from 'node:assert/strict';
import {calculate,DEFAULT_PROJECT} from '../src/engine.js';
import {PRESETS,presetRoles,createCornerRounding,placeShelfZone,resizeDoor,moveDoor} from '../src/contour-editor.js';
import {roundVertexGroup,arcPoints,arcLength,applyRounding,signedArea,selfIntersects,edgesOf,sub,dot} from '../src/contour.js';
import {joinVerticalStrips,stripFootprint} from '../src/joinery.js';
import {buildScene} from '../src/viewer.js';
const rect=()=>({points:PRESETS.rectangle(800,450),edgeRoles:presetRoles('rectangle'),countertop:{overhang:0},doors:[],partitions:[],shelves:[]});
const calc=(contour,params={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...params},contour});
const part=(r,i)=>r.parts.find(p=>p.id===i.partId);

test('FU-01: накладная дверь закрывает дно, вкладная остаётся над дном',()=>{
 const c=rect();c.doors=[{edge:2,start:0,end:800}];
 for(const mount of ['overlay','inset']){
  const r=calc(c,{doorMount:mount});assert(r.valid);
  const door=r.assembly.instances.find(i=>i.name==='Дверь');
  const bottom=r.assembly.instances.find(i=>i.partId==='bottom');
  assert.equal(door.position.y+door.size.y/2,682,'под столешницей 2мм');
  assert.equal(door.position.y-door.size.y/2,mount==='overlay'?16:34);
  if(mount==='overlay')assert(door.position.y-door.size.y/2 < bottom.position.y+bottom.size.y/2);
 }
});

test('FU-02: утопленная задняя стенка между боковинами; их задние торцы открыты',()=>{
 const r=calc(rect(),{backPanel:'body',backPanelMount:'inset'});assert(r.valid);
 const rear=r.assembly.instances.find(i=>i.name==='Задняя стенка');assert.equal(rear.size.x,768);
 assert(part(r,rear).edges.filter(e=>e.side==='left'||e.side==='right').every(e=>!e.banded));
 for(const side of r.assembly.instances.filter(i=>i.name==='Панель корпуса')) {
  const rearEnd=side.edge===1?'left':'right';
  assert(part(r,side).edges.find(e=>e.side===rearEnd).banded,'видимый вертикальный торец кромится');
 }
});

test('FU-03: выпуклая пара — малая дуга90°, снимает материал; вогнутая заполняет вырез',()=>{
 for(const kind of ['rectangle','lshape']) {
  const pts=kind==='rectangle'?PRESETS.rectangle(800,450):PRESETS.lshape(900,900,450),idx=kind==='rectangle'?2:3;
  const q=createCornerRounding({points:pts,countertop:{overhang:0,radii:{},pairs:[]}},idx,150).contour;
  const arc=roundVertexGroup(q.points,idx,idx+1,150);
  assert(Math.abs(arcLength(arc)-Math.PI*75)<1e-6,'четверть круга, не270°');
  const rounded=applyRounding(q.points,[{first:idx,last:idx+1,R:150}]);assert(!selfIntersects(rounded.poly));
  const area=signedArea(rounded.poly),original=signedArea(pts);
  const delta=150**2*(1-Math.PI/4);
  assert(Math.abs((area-original)-(kind==='rectangle'?-delta:delta))<60);
  assert(arcPoints(arc).length<30);
 }
});

test('FU-04: встроенная полка касается опор и задней стенки, кромка только спереди',()=>{
 const c=rect();c.partitions=[{edge:2,offset:400}];
 const q=placeShelfZone(c,2,200,16,0).contour;
 const r=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(r.valid);
 const s=r.assembly.instances.find(i=>i.name==='Полка');const p=part(r,s);
 assert.equal(s.shelfRemovable,false);assert.deepEqual(p.edge,['front']);
 assert.equal(s.position.x-s.size.x/2,8,'впритык к перегородке');
 assert.equal(s.position.x+s.size.x/2,384,'впритык к правой боковине');
 assert.equal(s.position.z-s.size.z/2,-209,'впритык к внутренней пласти задней стенки');
 // Переставляем перегородку: секция должна перерассчитаться.
 q.partitions[0].offset=350;const moved=calc(q,{backPanel:'body',backPanelMount:'inset'});
 const ms=moved.assembly.instances.find(i=>i.name==='Полка');assert.equal(ms.size.x,s.size.x-50);
});

test('FU-05: съёмность задаётся каждой зоне независимо, зазоры и все открытые кромки',()=>{
 const c=rect();c.partitions=[{edge:2,offset:400}];
 let q=placeShelfZone(c,2,200,16,0).contour;q=placeShelfZone(q,2,600,16,2).contour;
 const r=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(r.valid);
 const fixed=r.assembly.instances.find(i=>i.name==='Полка'&&!i.shelfRemovable),loose=r.assembly.instances.find(i=>i.shelfRemovable);
 assert.equal(fixed.size.x-loose.size.x,4);assert.equal(fixed.size.z-loose.size.z,2);
 assert.deepEqual(part(r,fixed).edge,['front']);assert.deepEqual(part(r,loose).edge,['left','right','front','back']);
});

const strip=(edge,kind='door')=>({edge,kind,center:-10,thickness:16,atStart:true,atEnd:true,loOuter:2,loInner:2,hiOuter:edge.length-2,hiInner:edge.length-2});
const distSeg=(a,b,p)=>{const d=sub(b,a),u=Math.max(0,Math.min(1,dot(sub(p,a),d)/dot(d,d)));return Math.hypot(a.x+u*d.x-p.x,a.y+u*d.y-p.y);};
for(const [label,pts,corner] of [
 ['90',[{x:0,y:0},{x:800,y:0},{x:800,y:500},{x:0,y:500}],1],
 ['45',[{x:0,y:0},{x:600,y:0},{x:800,y:200},{x:800,y:500},{x:0,y:500}],1],
 ['внутренний90',PRESETS.lshape(900,900,450),3]
])test(`FU-06-${label}: угловые полотна с усовым резом и физическим зазором2мм`,()=>{
 const edges=edgesOf(pts),a=strip(edges[corner-1]),b=strip(edges[corner],'facade');
 joinVerticalStrips([a,b],edges.length,{gap:2});
 const fa=stripFootprint(a),fb=stripFootprint(b);
 const distance=Math.min(...[fa[1],fa[2]].map(p=>distSeg(fb[3],fb[0],p)),...[fb[3],fb[0]].map(p=>distSeg(fa[1],fa[2],p)));
 assert(Math.abs(distance-2)<1e-6,`реальный зазор ${distance}`);assert(a.rightBevel>0);assert(b.leftBevel>0);
});

test('FU-07: две задние стенки Г — выбранная накрывает торец другой, без пересечения',()=>{
 for(const first of [0,5]) {
  const c={points:PRESETS.lshape(900,900,450),edgeRoles:presetRoles('lshape'),countertop:{overhang:0},backWallEdges:[0,5],backWallOrder:[first,first===0?5:0]};
  const r=calc(c,{backPanel:'body',backPanelMount:'overlay'});assert(r.valid);
  const walls=r.assembly.instances.filter(i=>i.name==='Задняя стенка');
  assert.equal(walls.find(i=>i.edge===first).size.x,900);
  assert.equal(walls.find(i=>i.edge!==first).size.x,884);
  const covering=part(r,walls.find(i=>i.edge===first));assert(covering.edges.some(e=>e.side===(first===0?'left':'right')&&e.banded));
  assert.deepEqual(r.overall,{width:900,height:700,depth:900});
 }
});

test('FU-08: профиль стыка передан в 3D, не заменён прямоугольным боксом',()=>{
 const c={points:PRESETS.nookDiagonal(900,900,450,150),frontPanels:true,countertop:{overhang:0},doors:[{edge:2,start:0,end:300}]};
 const r=calc(c);assert(r.valid,JSON.stringify(r.warnings));
 const joined=r.assembly.instances.filter(i=>part(r,i).footprint);assert(joined.length>=2);
 const scene=buildScene(r,{showEdgeBand:true});
 for(const inst of joined)assert(scene.items.some(i=>i.instanceId===inst.id&&i.kind==='panel'&&i.polygon?.length===4));
});

test('FU-09: встроенная фигурная полка следует корпусу Г, а не оставляет пустой клин',()=>{
 const points=PRESETS.nookDiagonal(900,900,450,150);
 const c={points,edgeRoles:{0:'back',1:'side',2:'front',3:'front',4:'front',5:'side',6:'back'},countertop:{overhang:0},partitions:[],shelves:[]};
 const q=placeShelfZone(c,3,100,16,0).contour;
 const r=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(r.valid,JSON.stringify(r.warnings));
 const p=r.parts.find(p=>p.name==='Полка');assert(p.polygon?.length>=4);assert(p.cutContour?.points.length>=4);
 const shape=p.polygon.map(v=>({x:v.x,y:v.z}));assert(!selfIntersects(shape));
 assert(p.edges[0].segments.some(e=>!e.banded),'торцы у опор без кромки');
 const inst=r.assembly.instances.find(i=>i.partId===p.id);assert.equal(inst.rotation.y,0,'глобальная геометрия фигурной полки');
});


test('FU-10: тяга примагничивает границу к углу/соседу в пределах экранного допуска',()=>{
 const c=rect();c.doors=[{edge:2,start:100,end:700}];
 const a=resizeDoor(c,0,'end',795,16,10);assert.equal(a.contour.doors[0].end,800);
 const b=moveDoor(c,0,3,16,10);assert.deepEqual([b.contour.doors[0].start,b.contour.doors[0].end],[0,600]);
 const manual=resizeDoor(c,0,'end',795);assert.equal(manual.contour.doors[0].end,795,'точный числовой ввод не примагничивается');
});
