import test from 'node:test';
import assert from 'node:assert/strict';
import {calculate,DEFAULT_PROJECT} from '../src/engine.js';
import {PRESETS,presetRoles,createCornerRounding,countertopOutline,insertVertexOnEdge,deleteVertex} from '../src/contour-editor.js';
import {edgeOverhangsOf} from '../src/countertop-overhang.js';
import {edgesOf,polygonBBox,signedArea,selfIntersects} from '../src/contour.js';
import {buildScene} from '../src/viewer.js';
const contour=(kind='rectangle')=>({points:PRESETS[kind](),edgeRoles:presetRoles(kind),countertop:{overhang:0},doors:[],partitions:[],shelves:[],frontPanels:false});
const calc=(c,parameters={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...parameters},contour:c});
const valid=r=>assert(r.valid,r.warnings.map(w=>w.message).join('; '));
const part=(r,id)=>r.parts.find(p=>p.id===id);
const near=(a,b)=>assert(Math.abs(a-b)<1e-5,`${a} ≠ ${b}`);
for(const shape of ['square','bevel'])test(`V8: внутреннее закругление не меняет цоколь; дно ${shape}`,()=>{
 const c=contour('lshape'),a=calc(c);valid(a);
 const q=createCornerRounding(c,3,150).contour;q.countertop.innerHorizontal=shape;const b=calc(q);valid(b);
 assert.deepEqual(part(a,'plinth').polygon,part(b,'plinth').polygon);
 assert.deepEqual(part(a,'plinth').cutContour,part(b,'plinth').cutContour);
 assert.equal(part(b,'plinth').polygon.length,6);assert(part(b,'countertop').polygon.length>10);
});
test('V8: изменение радиуса внутренней пары не меняет цоколь',()=>{
 const c=contour('lshape');let previous;
 for(const size of [70,150,250]){const q=createCornerRounding(c,3,size).contour,r=calc(q);valid(r);if(previous)assert.deepEqual(part(r,'plinth').polygon,previous);previous=part(r,'plinth').polygon;}
});
test('V8: внешнее парное скругление продолжает менять цоколь',()=>{
 const c=contour(),a=calc(c),b=calc(createCornerRounding(c,0,120).contour);valid(b);assert.notDeepEqual(part(a,'plinth').polygon,part(b,'plinth').polygon);assert.equal(part(b,'plinth').polygon.length,5);
});
test('V8: внутреннее закругление не отменяет уже существующий внешний скос цоколя',()=>{
 const a=createCornerRounding(contour('lshape'),0,120).contour;
 const b=createCornerRounding(a,4,150).contour;const x=calc(a),y=calc(b);valid(x);valid(y);assert.deepEqual(part(x,'plinth').polygon,part(y,'plinth').polygon);
});
test('V8: числовое внешнее скругление по-прежнему скашивает цоколь',()=>{
 const c=contour();c.countertop.radii={0:100};const r=calc(c);valid(r);assert.equal(part(r,'plinth').polygon.length,5);
});
test('V8: четыре разных свеса — точные размеры и положение столешницы, корпус не раздувается',()=>{
 const c=contour();c.countertop.edgeOverhangs={0:10,1:20,2:30,3:40};const r=calc(c);valid(r);
 const p=part(r,'countertop'),bb=polygonBBox(p.polygon.map(p=>({x:p.x,y:p.z})));
 assert.deepEqual(bb,{minX:-440,maxX:420,minY:-235,maxY:255});assert.deepEqual(r.overall,{width:860,height:700,depth:490});
 assert.deepEqual(part(r,'bottom').polygon,part(calc(contour()),'bottom').polygon);
 const scene=buildScene(r),top=scene.items.find(i=>i.instanceId==='countertop-1'&&i.kind==='polygon');assert(top);assert.deepEqual(top.polygon,p.polygon);
});
test('V8: индивидуальный ноль отменяет общий свес только на одном ребре',()=>{
 const c=contour();c.countertop.overhang=25;c.countertop.edgeOverhangs={0:0,2:60};assert.deepEqual(edgeOverhangsOf(c),[0,25,60,25]);const r=calc(c);valid(r);assert.deepEqual(r.overall,{width:850,height:700,depth:510});
});
test('V8: старый общий свес и одинаковые индивидуальные значения полностью совместимы',()=>{
 const c=contour();c.countertop.overhang=30;const a=calc(c);c.countertop.edgeOverhangs={0:30,1:30,2:30,3:30};const b=calc(c);valid(b);assert.deepEqual(a.parts,b.parts);assert.deepEqual(a.assembly,b.assembly);
});
for(const degrees of [0,31,90])test(`V8: свес задаётся по нормали конкретного ребра, поворот ${degrees}°`,()=>{
 const c=contour('nookDiagonal'),angle=degrees*Math.PI/180;c.points=c.points.map(p=>({x:p.x*Math.cos(angle)-p.y*Math.sin(angle)+100,y:p.x*Math.sin(angle)+p.y*Math.cos(angle)-600}));
 c.countertop.overhang=5;c.countertop.edgeOverhangs={0:10,2:20,3:30,5:40};
 const outline=countertopOutline(c),values=edgeOverhangsOf(c),es=edgesOf(c.points);assert(!selfIntersects(outline.poly));
 for(let i=0;i<es.length;i++)near((outline.poly[i].x-es[i].a.x)*es[i].inward.x+(outline.poly[i].y-es[i].a.y)*es[i].inward.y,-values[i]);
 const r=calc(c);valid(r);const shift=polygonBBox(c.points),ox=(shift.minX+shift.maxX)/2,oy=(shift.minY+shift.maxY)/2;
 const top=part(r,'countertop').polygon;assert.equal(top.length,outline.poly.length);for(let i=0;i<top.length;i++){near(top[i].x,outline.poly[i].x-ox);near(top[i].z,outline.poly[i].y-oy);}
});
test('V8: свес на одном фасадном ребре покрывает дверь, свес сзади не прикрывает дверь спереди',()=>{
 const c=contour();c.doors=[{edge:2,start:0,end:800}];c.countertop.edgeOverhangs={2:30};const front=calc(c,{backPanel:'hardboard'});valid(front);
 c.countertop.edgeOverhangs={0:30};const back=calc(c,{backPanel:'hardboard'});valid(back);
 near(Math.max(...part(front,'bottom').polygon.map(p=>p.z)),225);
 near(Math.max(...part(back,'bottom').polygon.map(p=>p.z)),207);
 near(Math.min(...part(back,'bottom').polygon.map(p=>p.z)),-225);
 near(Math.min(...part(front,'bottom').polygon.map(p=>p.z)),-220);
});
test('V8: индивидуальные свесы работают с внутренним и внешним парным закруглением',()=>{
 for(const inner of [false,true]){const c=createCornerRounding(contour(inner?'lshape':'rectangle'),inner?3:0,150).contour;c.countertop.overhang=10;c.countertop.edgeOverhangs={0:25,2:30,4:0};const r=calc(c);valid(r);assert(part(r,'countertop').arcs.length);assert(Math.abs(signedArea(countertopOutline(c).poly))>1);}
});
test('V8: асимметричный свес способен полностью накрыть внешний острый угол',()=>{
 const c=contour();c.countertop.radii={0:100};c.countertop.edgeOverhangs={0:100,3:0};const r=calc(c);valid(r);assert.equal(part(r,'plinth').polygon.length,4);
 c.countertop.edgeOverhangs={0:10,3:0};const cut=calc(c);valid(cut);assert.equal(part(cut,'plinth').polygon.length,5);
});
test('V8: вставка вершины переносит свес на обе части разделённого ребра',()=>{
 const c=contour();c.countertop.edgeOverhangs={0:10,1:20,3:40};const r=insertVertexOnEdge(c,0,300);assert(r.ok);assert.deepEqual(r.contour.countertop.edgeOverhangs,{0:10,1:10,2:20,4:40});assert.deepEqual(c.countertop.edgeOverhangs,{0:10,1:20,3:40});
});
test('V8: удаление вершины не переносит индивидуальные свесы на чужие рёбра',()=>{
 const c=contour();c.countertop.edgeOverhangs={0:10,1:20,2:30,3:40};const inserted=insertVertexOnEdge(c,0,300).contour;const r=deleteVertex(inserted,1);assert(r.ok);assert.deepEqual(r.contour.countertop.edgeOverhangs,c.countertop.edgeOverhangs);
});
test('V8: новое закругление сдвигает индексы свесов, новый скос наследует общий',()=>{
 const c=contour();c.countertop.overhang=5;c.countertop.edgeOverhangs={0:10,1:20,2:30,3:40};const r=createCornerRounding(c,0,120);assert(r.ok);assert.deepEqual(r.contour.countertop.edgeOverhangs,{1:10,2:20,3:30,4:40});assert.deepEqual(edgeOverhangsOf(r.contour),[5,10,20,30,40]);
});
test('V8: некорректные сохранённые значения не дают NaN геометрии',()=>{
 const c=contour();c.countertop.overhang=12;c.countertop.edgeOverhangs={0:'oops',1:-5,2:null,3:0};assert.deepEqual(edgeOverhangsOf(c),[12,0,12,0]);valid(calc(c));
});

test('V8: разные свесы на коллинеарных частях прямой дают явную ошибку, одинаковые остаются допустимыми',()=>{
 const c=insertVertexOnEdge(contour(),0,300).contour;c.countertop.edgeOverhangs={0:10,1:30};const bad=calc(c);assert(!bad.valid);assert(bad.warnings.some(w=>w.code==='OVERHANG_COLLINEAR_CONFLICT'));
 c.countertop.edgeOverhangs[1]=10;valid(calc(c));
});
