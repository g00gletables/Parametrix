import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {calculate,DEFAULT_PROJECT} from '../src/engine.js';
import {verticalFootprint} from '../src/edge-exposure.js';
import {polygonDistance,fitDoorContacts} from '../src/front-contact.js';
import {buildScene} from '../src/viewer.js';
const sample=JSON.parse(readFileSync(new URL('./fixtures/user-overlay-corner.json',import.meta.url)));
const near=(a,b,msg='')=>assert(Math.abs(a-b)<0.0001,`${msg}: ${a} ≠ ${b}`);
const inst=(r,name)=>r.assembly.instances.find(i=>i.name===name);
const fp=(r,i)=>r.parts.find(p=>p.id===i.partId)?.footprint??verticalFootprint(i);
const distance=(r,a,b)=>polygonDistance(fp(r,a),fp(r,b));
const valid=r=>assert(r.valid,r.warnings.map(w=>w.message).join('; '));
const rectangle=()=>({...structuredClone(DEFAULT_PROJECT),contour:{points:[{x:0,y:0},{x:800,y:0},{x:800,y:450},{x:0,y:450}],edgeRoles:{0:'back',1:'side',2:'front',3:'side'},countertop:{overhang:0},doors:[],partitions:[],shelves:[],frontPanels:false}});
test('V7: точный пользовательский проект — 2 мм между реальными дверью и фасадом, без роста габаритов',()=>{
 const r=calculate(sample);valid(r);assert.deepEqual(r.overall,{width:900,height:700,depth:900});
 const door=inst(r,'Дверь'),fixed=inst(r,'Фасад неподвижный'),partition=inst(r,'Перегородка');
 near(distance(r,door,fixed),2);assert(distance(r,door,partition)>=2-1e-5);near(door.size.x,448);
 // Независимая осевая проверка: ближайшие пласти разделены вдоль Z ровно на 2 мм.
 near(Math.min(...fp(r,door).map(p=>p.z))-Math.max(...fp(r,fixed).map(p=>p.z)),2);
 near(fixed.position.y-fixed.size.y/2,16);near(fixed.position.y+fixed.size.y/2,684);near(fixed.size.y,668);
 near(Math.min(...fp(r,fixed).map(p=>p.z)),-16,'тыльная пласть фасада совпадает с линией переднего торца дна');
 const bottom=r.parts.find(p=>p.id==='bottom');assert(bottom.polygon.some(p=>Math.abs(p.z+16)<1e-5&&p.x>0));
 assert(r.trace.some(t=>t.id==='RC-009'&&t.applied));
 const scene=buildScene(r,{showEdgeBand:true}),mesh=scene.items.find(i=>i.instanceId===door.id&&i.kind==='panel');
 assert(mesh);near(mesh.size.x,448);assert.deepEqual(mesh.polygon,fp(r,door));
 near(r.parts.find(p=>p.id===door.partId).length,444,'раскрой также изменён с учётом кромки');
});
test('V7: тот же угол БЕЗ глухого фасада — 2 мм непосредственно до копланарного торца перегородки',()=>{
 const p=structuredClone(sample);p.contour.doors.shift();const r=calculate(p);valid(r);
 const d=inst(r,'Дверь'),q=inst(r,'Перегородка');near(distance(r,d,q),2);
 near(Math.min(...fp(r,d).map(p=>p.z))-Math.max(...fp(r,q).map(p=>p.z)),2);
});
for(const degrees of [17,30,45,90,137])test(`V7: физические стыки не зависят от поворота плана на ${degrees}°`,()=>{
 for(const noFixed of [false,true]){
  const p=structuredClone(sample),a=degrees*Math.PI/180;
  p.contour.points=p.contour.points.map(p=>({x:p.x*Math.cos(a)-p.y*Math.sin(a)+1321,y:p.x*Math.sin(a)+p.y*Math.cos(a)-451}));
  if(noFixed)p.contour.doors.shift();const r=calculate(p);valid(r);const d=inst(r,'Дверь');near(d.size.x,448);
  near(distance(r,d,inst(r,noFixed?'Перегородка':'Фасад неподвижный')),2);
  for(const other of r.assembly.instances.filter(i=>i!==d&&i.thicknessAxis==='z'))assert(distance(r,d,other)>=2-0.0001);
 }
});
for(const mount of ['overlay','inset'])test(`V7: глухой фасад всегда накладной и прилегающий, режим дверей ${mount}`,()=>{
 const p=rectangle();p.parameters.doorMount=mount;p.contour.doors=[{edge:2,start:0,end:800,kind:'fixed'}];
 const r=calculate(p);valid(r);const f=inst(r,'Фасад неподвижный'),bottom=r.parts.find(p=>p.id==='bottom');
 near(f.size.x,800);near(f.position.y-f.size.y/2,16);near(f.position.y+f.size.y/2,684);near(f.position.z-f.size.z/2,209);
 near(Math.max(...bottom.polygon.map(p=>p.z)),209);assert.equal(f.doorMount,'overlay');assert.equal(r.hardware.length,0);
 near(distance(r,f,inst(r,'Панель корпуса')),0,'фасад прилегает к боковине');
 assert(!r.parts.find(p=>p.id===f.partId).edge.includes('top'));assert.deepEqual(r.overall,{width:800,height:700,depth:450});
});
for(const angle of [45,90,135])test(`V7: дверь/глухой фасад на углу ${angle}° — зазор за счёт двери, неподвижный профиль не съедается`,async()=>{
 const {joinVerticalStrips,stripFootprint}=await import('../src/joinery.js');
 const t=angle*Math.PI/180;
 const make=(gap)=>{
  const a={edge:{index:0,a:{x:0,y:0},dir:{x:1,y:0},inward:{x:0,y:1}},center:-10,thickness:16,kind:'door',atEnd:true,loOuter:-500,loInner:-500,hiOuter:0,hiInner:0};
  const b={edge:{index:1,a:{x:0,y:0},dir:{x:Math.cos(t),y:Math.sin(t)},inward:{x:-Math.sin(t),y:Math.cos(t)}},center:-8,thickness:16,kind:'facade',atStart:true,loOuter:0,loInner:0,hiOuter:500,hiInner:500};
  joinVerticalStrips([a,b],3,{gap});return [a,b];
 };
 const [d,f]=make(2),[,f0]=make(0);near(f.loOuter,f0.loOuter);near(f.loInner,f0.loInner);
 const coords=s=>stripFootprint(s).map(p=>({x:p.x,z:p.y}));near(polygonDistance(coords(d),coords(f)),2);
});
test('V7: дверь и неподвижный фасад на одном ребре — весь зазор у двери, фасад без дверных отступов',()=>{
 const p=rectangle();p.contour.doors=[{edge:2,start:0,end:400,kind:'fixed'},{edge:2,start:400,end:800}];const r=calculate(p);valid(r);
 near(inst(r,'Фасад неподвижный').size.x,400);near(distance(r,inst(r,'Дверь'),inst(r,'Фасад неподвижный')),2);
});
test('V7: две накладные двери продолжают делить опору пополам, общий зазор 2 мм',()=>{
 const p=rectangle();p.contour.partitions=[{edge:2,offset:400}];p.contour.doors=[{edge:2,start:0,end:392,anchors:{end:{type:'partition',partition:0,side:'before'}}},{edge:2,start:408,end:800,anchors:{start:{type:'partition',partition:0,side:'after'}}}];
 const r=calculate(p);valid(r);const [a,b]=r.assembly.instances.filter(i=>i.name==='Дверь');near(distance(r,a,b),2);near(a.size.x,b.size.x);
});
test('V7: вкладная дверь не пересекает новый прилегающий фасад в пользовательском углу',()=>{
 const p=structuredClone(sample);p.parameters.doorMount='inset';const r=calculate(p);valid(r);near(distance(r,inst(r,'Дверь'),inst(r,'Фасад неподвижный')),2);
});
const leaf=(id,x,z,w,angle=0)=>({id,name:id,joinKind:id==='door'?'door':'panel',frontIndex:0,thicknessAxis:'z',size:{x:w,y:600,z:16},position:{x,y:350,z},rotation:{y:angle},aabbMin:{x:0,z:0},aabbMax:{x:0,z:0}});
test('V7: при пересечении середины полотна расчёт сообщает ошибку вместо незаметного пересечения',()=>{
 const a=leaf('door',0,0,500),b=leaf('partition',0,0,100,Math.PI/2);const result=fitDoorContacts([a,b]);assert.equal(result.errors[0]?.code,'DOOR_INTERSECTS_PANEL');
});
test('V7: от слишком узкой двери нельзя молча отрезать минимально допустимую ширину',()=>{
 const a=leaf('door',0,0,100),b=leaf('partition',-58,0,16);const result=fitDoorContacts([a,b]);assert.equal(result.errors[0]?.code,'DOOR_CONTACT_NO_SPACE');near(a.size.x,100);
});
test('V7: непересекающиеся по высоте детали не влияют на ширину двери',()=>{
 const a=leaf('door',0,0,500),b=leaf('partition',-250,0,100);b.position.y=1000;assert.equal(fitDoorContacts([a,b]).contacts.length,0);near(a.size.x,500);
});

test('V7: за прилегающим глухим фасадом нет ложного дверного отступа полки/перегородки при inset',()=>{
 const results=['overlay','inset'].map(mount=>{const p=rectangle();p.parameters.doorMount=mount;p.contour.doors=[{edge:2,start:0,end:800,kind:'fixed'}];p.contour.partitions=[{edge:2,offset:400}];p.contour.shelves=[{edge:2,heights:[350]}];const r=calculate(p);valid(r);return r;});
 near(inst(results[0],'Перегородка').size.x,inst(results[1],'Перегородка').size.x);
 assert.deepEqual(results[0].parts.filter(p=>p.name==='Полка').map(p=>[p.length,p.width]),results[1].parts.filter(p=>p.name==='Полка').map(p=>[p.length,p.width]));
 for(const r of results)near(distance(r,inst(r,'Перегородка'),inst(r,'Фасад неподвижный')),0);
});

for(const angle of [15,30,45,75])test(`V7: длинная косая панель ${angle}° проходит в проекции через центр, но касается только торца`,()=>{
 const t=angle*Math.PI/180;for(const sign of [-1,1]){
  const a=leaf('door',0,0,500),b=leaf('panel',sign*(-250+500*Math.cos(t)),500*Math.sin(t),1000,sign===1?-t:-(Math.PI-t));
  const result=fitDoorContacts([a,b]);assert.equal(result.errors.length,0,JSON.stringify(result.errors));
  near(polygonDistance(verticalFootprint(a),verticalFootprint(b)),2);assert(a.size.x>400);
 }
});
