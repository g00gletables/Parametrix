import test from 'node:test';
import assert from 'node:assert/strict';
import{calculate,DEFAULT_PROJECT}from'../src/engine.js';
import{PRESETS,presetRoles,createCornerRounding}from'../src/contour-editor.js';
import{signedArea,selfIntersects}from'../src/contour.js';
import{buildScene}from'../src/viewer.js';
import{squareInnerCorners}from'../src/inner-horizontal.js';
const c=(k='rectangle')=>({points:PRESETS[k](),edgeRoles:presetRoles(k),countertop:{overhang:0},partitions:[],doors:[],shelves:[{edge:2,heights:[350]}]});
const calc=(q,p={},edgeOverrides={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...p},contour:q,edgeOverrides});
const area=p=>Math.abs(signedArea(p.polygon.map(p=>({x:p.x,y:p.z}))));
for(const mount of ['inset','overlay'])test(`V6: кромка полки между стенкой и перегородкой физически со стороны фасада, задник ${mount}`,()=>{
 const q=c();q.partitions=[{edge:2,offset:400}];q.shelves[0]={edge:2,sectionFit:true,sectionIndex:0,heights:[350]};
 const r=calc(q,{backPanel:'body',backPanelMount:mount});assert(r.valid);const sh=r.assembly.instances.find(i=>i.name==='Полка'),p=r.parts.find(p=>p.id===sh.partId);
 assert.deepEqual(p.edge,['front']);const e=p.edges.find(e=>e.side==='front');assert.equal(e.direction,'-z');assert(!p.edges.find(e=>e.side==='back').banded);
 const band=buildScene(r,{showEdgeBand:true}).items.find(i=>i.kind==='edge'&&i.instanceId===sh.id);assert(band);assert(band.position.z>200,'полоса лежит у фасада, а не у задней стенки');
});
test('V6: съёмная полка и ручное снятие кромки сохраняют прежнюю компенсацию размеров',()=>{
 const q=c();q.partitions=[{edge:2,offset:400}];q.shelves[0]={edge:2,sectionFit:true,sectionIndex:0,heights:[350]};
 const r=calc(q,{backPanel:'body',backPanelMount:'inset'}),sh=r.assembly.instances.find(i=>i.name==='Полка'),p=r.parts.find(p=>p.id===sh.partId);
 const manual=calc(q,{backPanel:'body',backPanelMount:'inset'},{[p.id]:{front:false}});assert(manual.valid);const mp=manual.parts.find(x=>x.id===p.id);assert.equal(mp.width,p.width+2);assert(!buildScene(manual,{showEdgeBand:true}).items.some(i=>i.kind==='edge'&&i.instanceId===sh.id));
 q.shelves[0].removable=true;const rem=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(rem.valid);assert.equal(rem.parts.find(p=>p.id===rem.assembly.instances.find(i=>i.name==='Полка').partId).edge.length,4);
});
test('V6: внутреннее закругление по умолчанию оставляет острый угол дна и всей Г-полки',()=>{
 const q=createCornerRounding(c('lshape'),3,150).contour,r=calc(q);assert(r.valid);
 const bottom=r.parts.find(p=>p.id==='bottom'),shelf=r.parts.find(p=>p.name==='Полка'),top=r.parts.find(p=>p.id==='countertop');
 assert.equal(bottom.polygon.length,6);assert.equal(shelf.polygon.length,6);assert.equal(area(bottom),607500);assert(top.polygon.length>10);assert(area(top)>area(bottom));
 for(const p of [bottom,shelf])assert(!selfIntersects(p.polygon.map(p=>({x:p.x,y:p.z}))));
});
test('V6: переключение скоса меняет только дно/полки, не дугу столешницы и не вертикальные детали',()=>{
 const q=createCornerRounding(c('lshape'),3,150).contour,a=calc(q);q.countertop.innerHorizontal='bevel';const b=calc(q);assert(b.valid);
 assert.deepEqual(a.parts.find(p=>p.id==='countertop').polygon,b.parts.find(p=>p.id==='countertop').polygon);
 for(const name of ['Дно','Полка']){const x=a.parts.find(p=>p.name===name),y=b.parts.find(p=>p.name===name);assert.equal(x.polygon.length,6);assert.equal(y.polygon.length,7);assert(area(y)>area(x));}
 assert.deepEqual(a.assembly.instances.filter(i=>i.thicknessAxis==='z'),b.assembly.instances.filter(i=>i.thicknessAxis==='z'));
});
test('V6: внешний скос под выпуклым закруглением не снимается',()=>{
 const q=createCornerRounding(c(),0,120).contour;const a=calc(q);q.countertop.innerHorizontal='bevel';const b=calc(q);assert(a.valid&&b.valid);assert.deepEqual(a.parts.find(p=>p.id==='bottom').polygon,b.parts.find(p=>p.id==='bottom').polygon);
});
test('V6: восстановление угла работает через замыкающее ребро и сохраняет карту исходных рёбер',()=>{
 const p=[{x:450,y:600},{x:450,y:900},{x:0,y:900},{x:0,y:0},{x:900,y:0},{x:900,y:450},{x:600,y:450}];
 const r=squareInnerCorners(p,[{first:6,last:0}]);assert.equal(r.poly.length,6);assert.deepEqual(r.poly.at(-1),{x:450,y:450});assert.equal(r.sourceEdges.at(-1),0);assert(!selfIntersects(r.poly));
});
