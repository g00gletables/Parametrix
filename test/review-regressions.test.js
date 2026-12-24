import test from 'node:test';
import assert from 'node:assert/strict';
import {calculate,DEFAULT_PROJECT} from '../src/engine.js';
import {PRESETS,presetRoles,createCornerRounding,setPairLegs,shelfSpans,placeShelfZone,countertopOutline} from '../src/contour-editor.js';
import {roundVertexGroup,edgesOf,dot,sub} from '../src/contour.js';
import {estimateHinges} from '../src/hinges.js';
const c=(kind='lshape')=>({points:kind==='rectangle'?PRESETS.rectangle(800,450):PRESETS.lshape(900,900,450),edgeRoles:presetRoles(kind),countertop:{overhang:0,radii:{},pairs:[]},doors:[],partitions:[],shelves:[]});
const project=(contour,parameters={},edgeOverrides={})=>({...structuredClone(DEFAULT_PROJECT),contour,parameters:{...DEFAULT_PROJECT.parameters,...parameters},edgeOverrides});

test('REV-01: новый внутренний угол — строго одна пара, без повторного сдвига индексов',()=>{
 const r=createCornerRounding(c(),3,150);assert(r.ok);assert.deepEqual(r.contour.countertop.pairs,[[3,4]]);
 assert.deepEqual(r.contour.countertop.radii,{'3':150,'4':150});
 assert.deepEqual(r.contour.edgeRoles,{'0':'back','1':'side','2':'front','4':'front','5':'side','6':'back'});
 assert(calculate(project(r.contour)).valid);
});

test('REV-02: касательная дуга строго A–B, корпусный скос скрыт за ней',()=>{
 const q=createCornerRounding(c(),3,150).contour;
 q.countertop.innerHorizontal='bevel'; // v6: прежняя диагональ теперь опциональна для дна/полок.
 const arc=roundVertexGroup(q.points,3,4,150);
 const r=calculate(project(q));assert(r.valid);
 const body=r.parts.find(i=>i.id==='bottom').polygon.map(pt=>({x:pt.x,y:pt.z}));
 const top=r.parts.find(i=>i.id==='countertop').polygon.map(pt=>({x:pt.x,y:pt.z}));
 assert(top.length>7); // дуга, а не хорда
 const A=body[3],B=body[4];
 // Модель центрирована на450/450; центр дуги исходно600/600.
 const center={x:arc.center.x-450,y:arc.center.y-450};
 const d=sub(B,A),u=Math.max(0,Math.min(1,dot(sub(center,A),d)/dot(d,d)));
 assert(Math.hypot(A.x+u*d.x-center.x,A.y+u*d.y-center.y)>=150-0.01);
 assert(Math.abs(A.x-(2-Math.SQRT2)*150)<0.02);
});

test('REV-03: симметричная правка пересчитывает обе вершины и радиусы',()=>{
 const q=createCornerRounding(c(),3,150).contour;
 const moved=setPairLegs(q,3,225);assert(moved.ok);
 assert.deepEqual(moved.contour.points[3],{x:675,y:450});assert.deepEqual(moved.contour.points[4],{x:450,y:675});
 assert.equal(moved.contour.countertop.radii[3],225);assert.equal(moved.contour.countertop.radii[4],225);
 assert(calculate(project(moved.contour)).valid);
});

test('REV-04: закругление переносит привязки элементов и прежние радиусы',()=>{
 const q=c();q.partitions=[{edge:4,offset:200}];q.shelves=[{edge:5,s0:100,s1:800,heights:[200]}];q.backWallEdges=[0,5];q.countertop.radii={5:10};
 const r=createCornerRounding(q,3,100);assert(r.ok);
 assert.equal(r.contour.partitions[0].edge,5);assert.equal(r.contour.shelves[0].edge,6);assert.deepEqual(r.contour.backWallEdges,[0,6]);assert.equal(r.contour.countertop.radii[6],10);
});

test('REV-05: промежуток внутри перегородки не является секцией; зазор по2мм',()=>{
 const q=c('rectangle');q.partitions=[{edge:2,offset:400}];
 const spans=shelfSpans(q,2,q.points,16,2);assert.equal(spans.length,2);
 assert.deepEqual(spans.map(s=>[s.s0,s.s1]),[[18,390],[410,782]]);
 const z=placeShelfZone(q,2,200,16,2);assert(z.ok);assert.equal(z.contour.shelves.length,1);
 const r=calculate(project(z.contour));assert(r.valid);assert.equal(r.assembly.instances.filter(i=>i.name==='Полка').length,1);
});

test('REV-06: закрытый задний торец дна без кромки; открытые всегда окромлены',()=>{
 const q=c('rectangle');const r=calculate(project(q,{backPanel:'hardboard',backPanelMount:'overlay'}));assert(r.valid);
 const bottom=r.parts.find(p=>p.id==='bottom'), top=r.parts.find(p=>p.id==='countertop');
 assert.deepEqual(bottom.edges[0].segments.map(s=>s.banded),[false,true,true,true]);
 assert(top.edges[0].segments.every(s=>s.banded));
 // 450−5 задняя стенка−2мм передней кромки, не минус4.
 assert.equal(bottom.width,443);assert.equal(top.width,446);
});

test('REV-07: ручное снятие кромки меняет компенсацию раскроя',()=>{
 const q=c('rectangle');const r=calculate(project(q,{}, {bottom:{perimeter:false}}));assert(r.valid);
 const bottom=r.parts.find(p=>p.id==='bottom');assert.deepEqual([bottom.length,bottom.width],[800,450]);assert.equal(bottom.edges[0].overridden,true);
});

test('REV-08: предварительный подбор петель учитывает массу, не только высоту',()=>{
 assert.equal(estimateHinges(650,400,16).count,2);
 assert.equal(estimateHinges(1500,600,24).count,4);
 assert(estimateHinges(2500,800,24).checkRequired);
 assert(estimateHinges(500,400,16).estimated);
});
