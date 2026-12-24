import test from 'node:test';
import assert from 'node:assert/strict';
import{calculate,DEFAULT_PROJECT}from'../src/engine.js';
import{PRESETS,presetRoles,createCornerRounding,insertVertexOnEdge,deleteVertex}from'../src/contour-editor.js';
import{signedArea}from'../src/contour.js';
const c=(kind='rectangle')=>({points:PRESETS[kind](),edgeRoles:presetRoles(kind),countertop:{overhang:0,radii:{}},doors:[],partitions:[],shelves:[{edge:2,heights:[300,500]}],backWallEdges:[]});
const calc=(contour,p={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...p},contour});
const shelves=r=>r.assembly.instances.filter(i=>i.name==='Полка');
const part=(r,i)=>r.parts.find(p=>p.id===i.partId);
test('V5-01: тип и геометрия каждой полки независимы, номера не зависят от группировки',()=>{
 const q=c();q.shelves[0].itemSettings=[{removable:true},{removable:false}];const r=calc(q);assert(r.valid);
 const a=shelves(r).find(i=>i.shelfNumber===1),b=shelves(r).find(i=>i.shelfNumber===2);
 assert(a.shelfRemovable);assert(!b.shelfRemovable);assert.equal(a.position.y,292);assert.equal(b.position.y,492);assert.equal(b.size.x-a.size.x,4);
});
test('V5-02: встроенная и съёмная Г-полки используют разные полигоны и раскрой',()=>{
 const q=c('lshape');q.shelves[0].itemSettings=[{removable:false},{removable:true}];const r=calc(q);assert(r.valid);
 const a=shelves(r).find(i=>i.shelfNumber===1),b=shelves(r).find(i=>i.shelfNumber===2);assert.notEqual(a.partId,b.partId);
 const area=i=>Math.abs(signedArea(part(r,i).polygon.map(p=>({x:p.x,y:p.z}))));assert(area(a)>area(b));assert(part(r,b).cutContour);assert.equal(part(r,a).polygon.length,6);
});
test('V5-03: проверка столкновения высот работает между полками разных типов',()=>{
 const q=c();q.shelves[0].heights=[300,310];q.shelves[0].itemSettings=[{removable:true},{removable:false}];
 const r=calc(q);assert(!r.valid);assert.equal(r.warnings.filter(w=>w.code==='SHELVES_OVERLAP').length,1);
});
test('V5-04: старые зоны с несколькими высотами и одним типом сохраняют геометрию',()=>{
 const q=c(),old=calc(q);q.shelves[0].itemSettings=[{removable:false},{removable:false}];const r=calc(q);
 assert.deepEqual(shelves(r).map(i=>[i.size,i.position]),shelves(old).map(i=>[i.size,i.position]));
});
for(const mode of ['auto','pair'])for(const backPanel of ['body','hardboard'])for(const mount of ['overlay','inset'])test(`V5-скос: ${mode}, ${backPanel}, ${mount} — отдельный задник без роста габарита`,()=>{
 let q=c();q.shelves[0].heights=[350];
 if(mode==='auto'){q.countertop.radii={0:120};q.backWallChamfers=[0];}
 else{q=createCornerRounding(q,0,120).contour;q.bevelBackEdges=[0];q.backWallEdges=[0];}
 const r=calc(q,{backPanel,backPanelMount:mount});assert(r.valid,r.warnings.map(w=>w.message).join(';'));
 const walls=r.assembly.instances.filter(i=>i.partId.startsWith('back'));assert.equal(walls.length,1);
 assert.equal(walls[0].size.z,backPanel==='body'?16:5);assert.equal(r.overall.width,800);assert.equal(r.overall.depth,450);
 assert(part(r,walls[0]).footprint.every(p=>p.x>=-400-0.001&&p.x<=400.001&&p.z>=-225.001&&p.z<=225.001));
 assert.equal(shelves(r).length,1);if(mode==='auto')assert.equal(walls[0].chamferVertex,0);
});
test('V5-13: установка задника на скос не меняет внешний контур столешницы',()=>{
 for(const mode of ['auto','pair']){
  let q=c();if(mode==='auto')q.countertop.radii={0:120};else q=createCornerRounding(q,0,120).contour;
  const top=calc(q).parts.find(p=>p.id==='countertop');
  if(mode==='auto')q.backWallChamfers=[0];else{q.bevelBackEdges=[0];q.backWallEdges=[0];}
  const r=calc(q,{backPanel:'body',backPanelMount:'overlay'}),after=r.parts.find(p=>p.id==='countertop');assert(r.valid);
  const area=p=>Math.abs(signedArea(p.polygon.map(p=>({x:p.x,y:p.z}))));assert(Math.abs(area(top)-area(after))<0.01);
 }
});
test('V5-14: ссылки скоса переносятся при вставке/удалении вершины и превращении автоскоса в пару',()=>{
 const q=c();q.backWallChamfers=[0,2];q.bevelBackEdges=[1];
 const inserted=insertVertexOnEdge(q,0,400).contour;assert.deepEqual(inserted.backWallChamfers,[0,3]);assert.deepEqual(inserted.bevelBackEdges,[2]);
 const removed=deleteVertex(inserted,1).contour;assert.deepEqual(removed.backWallChamfers,[0,2]);assert.deepEqual(removed.bevelBackEdges,[1]);
 const pair=createCornerRounding(q,0,100).contour;assert(pair.bevelBackEdges.includes(0));assert.deepEqual(pair.backWallChamfers,[3]);
});

test('V5-15: вкладной задник на косом стыке прилегает обеими пластями без треугольной щели',()=>{
 let q=createCornerRounding(c(),0,150).contour;q.bevelBackEdges=[0];q.backWallEdges=[0];
 const r=calc(q,{backPanel:'body',backPanelMount:'inset'});assert(r.valid);const w=r.assembly.instances.find(i=>i.partId.startsWith('back')),foot=part(r,w).footprint;
 assert.equal(foot.filter(p=>Math.abs(p.x+384)<0.001).length,2,'оба конца пластей лежат на внутренней грани левой боковины');
 assert(part(r,w).edges.some(e=>Math.abs(e.cutAngle-45)<0.001));
});

test('V5-16: номера сохраняют последовательность добавления A1,B2,A3 между разными отсеками',()=>{
 const q=c();q.partitions=[{edge:2,offset:400}];q.shelves=[
 {edge:2,sectionFit:true,sectionIndex:0,heights:[300,500],itemSettings:[{order:0},{order:2,removable:true}]},
 {edge:2,sectionFit:true,sectionIndex:1,heights:[400],itemSettings:[{order:1}]}
 ];const r=calc(q);assert(r.valid);const ss=shelves(r);assert.equal(ss.find(i=>i.shelfNumber===2).position.y,392);assert.equal(ss.find(i=>i.shelfNumber===3).position.y,492);assert(ss.find(i=>i.shelfNumber===3).shelfRemovable);
});
