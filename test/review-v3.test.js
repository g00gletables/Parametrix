import test from 'node:test';
import assert from 'node:assert/strict';
import{calculate,DEFAULT_PROJECT}from'../src/engine.js';
import{PRESETS,presetRoles,createCornerRounding,countertopOutline,placeDoor,movePartition,removePartition}from'../src/contour-editor.js';
import{frontAnchors,magnetFront,resolveFronts}from'../src/front-anchors.js';
import{signedArea,selfIntersects,applyRounding,arcLength}from'../src/contour.js';
import{verticalEndClosed}from'../src/edge-exposure.js';
const c=()=>({points:PRESETS.rectangle(800,450),edgeRoles:presetRoles('rectangle'),countertop:{overhang:0},doors:[],partitions:[],shelves:[]});
const calc=(contour,p={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...p},contour});
const worldPoly=p=>p.map(v=>({x:v.x,y:v.z}));
const part=(r,i)=>r.parts.find(p=>p.id===i.partId);

test('V3-01: внешний левый верхний угол — план и3D имеют одинаковый контур, не хорду',()=>{
 const q=createCornerRounding(c(),0,150).contour,r=calc(q);assert(r.valid);
 const top=r.parts.find(p=>p.id==='countertop'),outline=countertopOutline(q);
 assert(outline.poly.length>10);assert(!selfIntersects(outline.poly));
 assert(Math.abs(signedArea(outline.poly)-signedArea(worldPoly(top.polygon)))<1e-6);
 assert(Math.abs(800*450-signedArea(outline.poly)-150**2*(1-Math.PI/4))<60);
 assert(Math.abs(top.arcs[0].length-Math.PI*75)<0.1);
});

test('V3-02: пары через замыкающее ребро не зацикливают сборку и не создают270°',()=>{
 const q=createCornerRounding(c(),0,150).contour;
 const rotated=[...q.points.slice(1),q.points[0]];
 const result=applyRounding(rotated,[{first:4,last:0,R:150}]);assert(result);assert(!selfIntersects(result.poly));
 assert(Math.abs(arcLength(result.arcs[0])-Math.PI*75)<1e-6);
});

test('V3-03: накладная дверь закрывает дно до цоколя без нижнего просвета',()=>{
 const q=c();q.doors=[{edge:2,start:0,end:800}];const r=calc(q),d=r.assembly.instances.find(i=>i.name==='Дверь'),b=r.assembly.instances.find(i=>i.partId==='bottom');
 assert.equal(d.position.y-d.size.y/2,b.position.y-b.size.y/2);assert.equal(d.position.y+d.size.y/2,682);
 assert.equal(d.size.x,800,'накладная закрывает боковины до наружных краёв');
});

test('V3-04: одна накладная дверь полностью перекрывает перегородку, вкладная оставляет2мм',()=>{
 const q=c();q.partitions=[{edge:2,offset:400}];q.doors=[{edge:2,start:0,end:392,anchors:{end:{type:'partition',partition:0,side:'before'}}}];
 const overlay=calc(q),inset=calc(q,{doorMount:'inset'});
 const od=overlay.assembly.instances.find(i=>i.name==='Дверь'),id=inset.assembly.instances.find(i=>i.name==='Дверь');
 assert.equal(od.position.x-od.size.x/2,-8,'до дальней грани перегородки');
 assert.equal(id.position.x-id.size.x/2,10,'до ближней грани перегородки8 плюс2мм');
});

test('V3-05: две накладные двери делят общую перегородку без наложения, между ними2мм',()=>{
 const q=c();q.partitions=[{edge:2,offset:400}];q.doors=[{edge:2,start:0,end:392},{edge:2,start:408,end:800}];const r=calc(q);
 const ds=r.assembly.instances.filter(i=>i.name==='Дверь').sort((a,b)=>a.position.x-b.position.x);
 assert.equal(ds[1].position.x-ds[1].size.x/2-(ds[0].position.x+ds[0].size.x/2),2);
});

test('V3-06: магнит хранит ссылку на перегородку и сохраняет её после перемещения',()=>{
 let q=c();q.partitions=[{edge:2,offset:400}];q.doors=[{edge:2,start:0,end:300}];
 const m=magnetFront(q,0,'end',389,16,10);assert.equal(m.s,392);assert.deepEqual(m.anchor,{type:'partition',partition:0,side:'before'});
 q.doors[0].end=m.s;q.doors[0].anchors={end:m.anchor};
 const moved=movePartition(q,0,450);assert(moved.ok);assert.equal(moved.contour.doors[0].end,442);
 const removed=removePartition(moved.contour,0);assert(removed.ok);assert.equal(removed.contour.doors[0].anchors.end,undefined);
});

test('V3-07: неподвижные фасады отдельными диапазонами, без автоматического заполнения и петель',()=>{
 const q=c();q.doors=[{edge:2,start:100,end:300,kind:'fixed'},{edge:2,start:500,end:700,kind:'fixed'}];
 const r=calc(q);assert(r.valid);assert.equal(r.assembly.instances.filter(i=>i.name==='Фасад неподвижный').length,2);assert.equal(r.hardware.length,0);
 assert(!r.assembly.instances.some(i=>i.name.includes('Панель фасада')));
});

for(const mode of ['stop','split'])test(`V3-08-${mode}: поздняя поперечная перегородка не пересекает первую`,()=>{
 const q=c();q.partitions=[{edge:2,offset:400},{edge:1,offset:225,crossingMode:mode}];
 const r=calc(q);assert(r.valid);const later=r.assembly.instances.filter(i=>i.partitionIndex===1);
 assert.equal(later.length,mode==='stop'?1:2);
 assert(later.every(i=>i.size.x===376));
 if(mode==='stop')assert(later[0].position.x>0);
 else assert.deepEqual(later.map(i=>i.position.x).sort((a,b)=>a-b),[-196,196]);
 const farAnchors=frontAnchors(q,3,16).filter(a=>a.type==='partition'&&a.partition===1);
 assert.equal(farAnchors.length,mode==='stop'?0:2,'нет магнитов фантомного продолжения');
});

test('V3-09: открытость вертикальных торцов после утопленного задника вычисляется геометрически',()=>{
 for(const explicit of [true,false]){
  const q=c();if(!explicit)delete q.edgeRoles;
  const r=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(r.valid);
  const sides=r.assembly.instances.filter(i=>i.name==='Панель корпуса');assert.equal(sides.length,2);
  for(const side of sides){const rearEnd=side.edge===1?'left':'right';assert.equal(verticalEndClosed(side,rearEnd,r.assembly.instances),false);assert(part(r,side).edges.find(e=>e.side===rearEnd).banded);}
 }
});
