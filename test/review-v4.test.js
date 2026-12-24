import test from 'node:test';
import assert from 'node:assert/strict';
import{calculate,DEFAULT_PROJECT}from'../src/engine.js';
import{PRESETS,presetRoles,createCornerRounding,removePartition}from'../src/contour-editor.js';
import{signedArea,selfIntersects}from'../src/contour.js';
import{shelfCompartments,pointInShape}from'../src/shelf-compartments.js';
import{createHeaderNotices}from'../src/header-notices.js';
const c=(k='lshape')=>({points:PRESETS[k](),edgeRoles:presetRoles(k),countertop:{overhang:0},partitions:[],doors:[],shelves:[{edge:2,heights:[350,500]}]});
const calc=(contour,p={})=>calculate({...structuredClone(DEFAULT_PROJECT),parameters:{...DEFAULT_PROJECT.parameters,...p},contour});
const shelves=r=>r.assembly.instances.filter(i=>i.name==='Полка');
const shape=(r,i)=>{const poly=r.parts.find(p=>p.id===i.partId).polygon;if(poly)return poly.map(p=>({x:p.x,y:p.z}));const a=-i.rotation.y,d={x:Math.cos(a),y:Math.sin(a)};return[[-1,-1],[1,-1],[1,1],[-1,1]].map(([s,n])=>({x:i.position.x+s*d.x*i.size.x/2-n*d.y*i.size.z/2,y:i.position.z+s*d.y*i.size.x/2+n*d.x*i.size.z/2}));};
test('V4-01: Г-полка заполняет обе ветви целиком, не прямоугольную полосу ребра',()=>{
 const r=calc(c());assert(r.valid);assert.equal(shelves(r).length,2);
 const p=shape(r,shelves(r)[0]);assert.equal(p.length,6);assert(!selfIntersects(p));
 assert(pointInShape({x:200,y:-200},p));assert(pointInShape({x:-200,y:200},p));assert(!pointInShape({x:200,y:200},p));
 assert.equal(Math.abs(signedArea(p)),900*900-450*450-2*16*450);
});
test('V4-02: любая исходная грань выбирает тот же связный Г-отсек',()=>{
 const a=c(),b=c();a.shelves[0].edge=2;b.shelves[0].edge=3;
 assert.deepEqual(shape(calc(a),shelves(calc(a))[0]),shape(calc(b),shelves(calc(b))[0]));
});
test('V4-03: Г-полка за перегородкой сохраняет обе ветви оставшегося отсека',()=>{
 const a=c();a.partitions=[{edge:2,offset:200}];a.shelves=[{edge:2,sectionFit:true,sectionIndex:1,s0:208,s1:450,heights:[400],pick:{x:200,y:250}}];
 const r=calc(a);assert(r.valid);const p=shape(r,shelves(r)[0]);assert(p.length>=6);assert(!pointInShape({x:300,y:-200},p));assert(pointInShape({x:-200,y:300},p));
});
test('V4-04: реальные stop/split создают3/4 отсека, а не бесконечные полуплоскости',()=>{
 const cavity=PRESETS.rectangle();
 const a={start:{x:400,y:0},dir:{x:0,y:1},t0:0,t1:450};
 const b={start:{x:0,y:225},dir:{x:1,y:0},t0:0,t1:392};
 const stop=shelfCompartments(cavity,[a,b],16),split=shelfCompartments(cavity,[a,b,{...b,t0:408,t1:800}],16);
 assert.equal(stop.length,3);assert.equal(split.length,4);
 assert.equal(stop.reduce((n,c)=>n+Math.abs(signedArea(c.poly)),0),800*450-16*450-392*16);
});
test('V4-05: повторные полосы старой зоны не дублируют одну связную полку',()=>{
 const a=c();a.shelves=[{edge:0,heights:[400]}];
 // Г-контур — один связный отсек независимо от исходного ребра.
 const r=calc(a);assert(r.valid);assert.equal(shelves(r).length,1);
});
test('V4-06: съёмная Г-полка имеет зазор2мм у стен и перегородок, встроенная0',()=>{
 const a=c(),built=calc(a);a.shelves[0].removable=true;const removable=calc(a);assert(removable.valid);
 const p=shape(built,shelves(built)[0]),q=shape(removable,shelves(removable)[0]);assert(Math.abs(signedArea(q))<Math.abs(signedArea(p)));
 assert.equal(Math.max(...p.map(p=>p.x))-Math.max(...q.map(p=>p.x)),2);
 assert(removable.parts.find(p=>p.id===shelves(removable)[0].partId).edges.every(e=>e.banded));
});
test('V4-07: выбранная сторона опоры сохраняется при переносе перегородки через старую точку клика',()=>{
 const a=c('rectangle');a.partitions=[{edge:2,offset:400}];a.shelves=[{edge:2,s0:408,s1:800,sectionFit:true,sectionIndex:1,heights:[400],pick:{x:300,y:200},pickSides:[{index:0,edge:2,side:-1}]}];
 a.partitions[0].offset=600;const r=calc(a);assert(r.valid);const p=shape(r,shelves(r)[0]);assert(Math.max(...p.map(p=>p.x))<=-208+0.01);
});
test('V4-08: автоскос под скруглением даёт фигурную полку без самопересечений',()=>{
 const a=createCornerRounding(c('rectangle'),0,120).contour;const r=calc(a);assert(r.valid);const p=shape(r,shelves(r)[0]);assert(p.length>=5);assert(!selfIntersects(p));
});
test('V4-09: уведомление скрывается через7с, повторный render не перезапускает таймер, текст безопасен',()=>{
 const e={hidden:true,dataset:{},removeAttribute(k){delete this[k];}},timers=[],cleared=[];
 const notify=createHeaderNotices(e,{setTimer:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimer:id=>cleared.push(id)});
 notify('editor','<img onerror=alert(1)>');assert.equal(e.textContent,'<img onerror=alert(1)>');assert(!e.hidden);assert.equal(timers[0].ms,7000);
 notify('editor','<img onerror=alert(1)>');assert.equal(timers.length,1);
 timers[0].fn();assert(e.hidden);notify('editor','<img onerror=alert(1)>');assert.equal(timers.length,1);
 notify('editor','');notify('editor','Повторная ошибка');assert.equal(timers.length,2);
 notify('calculation','Ошибка расчёта');assert.deepEqual(cleared,[2]);assert.equal(e.textContent,'Ошибка расчёта');
});

test('V4-10: удаление перегородки расширяет полку на весь отсек, обновляет ссылки сторон',()=>{
 const a=c('rectangle');a.partitions=[{edge:2,offset:400}];a.shelves=[{edge:2,sectionFit:true,sectionIndex:1,heights:[400],pick:{x:100,y:100},pickSides:[{index:0,edge:2,side:-1}]}];
 const q=removePartition(a,0).contour;assert.deepEqual(q.shelves[0].pickSides,[]);const r=calc(q);assert(r.valid);assert.equal(shelves(r).length,1);assert.equal(shelves(r)[0].size.x,768);
});
