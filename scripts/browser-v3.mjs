import{chromium}from'playwright';
import assert from'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
const project=()=>page.evaluate(()=>window.__parametrix.getProject());
const calc=()=>page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
const tool=t=>page.evaluate(t=>window.__parametrix.editor().setTool(t),t);
const at=(x,y)=>page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});
const click=async(x,y)=>{const p=await at(x,y);await page.mouse.click(p.x,p.y);};
const preset=()=>page.locator('[data-ce-preset="rectangle"]').click();
const fixture=async(c)=>page.evaluate(c=>{const p=window.__parametrix.getProject();p.contour=c;p.parameters.backPanel='none';p.parameters.doorMount='overlay';document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));window.__parametrix.editor().fit();},c);
// Exactly the reported corner, not a different vertex.
await preset();await tool('pair');await click(0,0);let r=await calc();assert(r.valid);let top=r.parts.find(p=>p.id==='countertop');assert.equal(top.arcs[0].vertex,0);assert(top.polygon.length>10);
const topPath=await page.locator('[data-ce-top-outline]').getAttribute('d');assert((topPath.match(/L/g)||[]).length>10,'filled 2D outline is really rounded, not a chord plus a separate arc');
await page.screenshot({path:'/home/user/parametrix-v3-upper-left-plan.png'});
await page.locator('#viewToggle').click();await page.locator('[data-view="top"]').click();await page.waitForTimeout(700);await page.screenshot({path:'/home/user/parametrix-v3-upper-left-3d.png'});await page.locator('#viewToggle').click();
// Actual circle drag to a partition guide, not a synthetic numeric resize.
await fixture({points:[{x:0,y:0},{x:800,y:0},{x:800,y:450},{x:0,y:450}],edgeRoles:{0:'back',1:'side',2:'front',3:'side'},countertop:{overhang:0},partitions:[{edge:2,offset:400}],doors:[{edge:2,start:100,end:300}],shelves:[]});
await tool('edit');
const handle=page.locator('circle[data-ce-door="0"]').nth(1),box=await handle.boundingBox();assert(box);
const target=await at(408,450);const scale=await page.evaluate(()=>window.__parametrix.editor().state.view.s);
await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(target.x,target.y+7,{steps:12});
assert(await page.locator('[data-ce-magnet]').count()>0);await page.mouse.up();
let p=await project();assert.equal(p.contour.doors[0].end,392);assert.deepEqual(p.contour.doors[0].anchors.end,{type:'partition',partition:0,side:'before'});
// A bound circle remains draggable: guides must not swallow pointerdown.
let bound=await page.locator('circle[data-ce-door="0"]').nth(1).boundingBox();let away=await at(450,450);
await page.mouse.move(bound.x+bound.width/2,bound.y+bound.height/2);await page.mouse.down();await page.mouse.move(away.x,away.y+7,{steps:8});await page.mouse.up();
assert.equal((await project()).contour.doors[0].anchors.end,undefined);
bound=await page.locator('circle[data-ce-door="0"]').nth(1).boundingBox();
await page.mouse.move(bound.x+bound.width/2,bound.y+bound.height/2);await page.mouse.down();await page.mouse.move(target.x,target.y+7,{steps:8});await page.mouse.up();
assert.equal((await project()).contour.doors[0].end,392);
// The other handle also binds to a cabinet vertex (not only partition guides).
let wallHandle=await page.locator('circle[data-ce-door="0"]').nth(0).boundingBox();const wall=await at(800,450);
await page.mouse.move(wallHandle.x+wallHandle.width/2,wallHandle.y+wallHandle.height/2);await page.mouse.down();await page.mouse.move(wall.x,wall.y+6,{steps:10});await page.mouse.up();
assert.deepEqual((await project()).contour.doors[0].anchors.start,{type:'wall',end:'start'});
await page.waitForTimeout(350);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);
assert.deepEqual((await project()).contour.doors[0].anchors.end,{type:'partition',partition:0,side:'before'});
r=await calc();let door=r.assembly.instances.find(i=>i.name==='Дверь');assert.equal(door.position.x-door.size.x/2,-8);assert.equal(door.position.y-door.size.y/2,16);
await page.locator('[data-param="doorMount"]').selectOption('inset');r=await calc();door=r.assembly.instances.find(i=>i.name==='Дверь');assert.equal(door.position.x-door.size.x/2,10);
await page.locator('[data-param="doorMount"]').selectOption('overlay');
await tool('edit');await click(400,200);await page.locator('[data-ce-role="partOffset"]').fill('450');await page.locator('[data-ce-role="partOffset"]').dispatchEvent('input');p=await project();assert.equal(p.contour.doors[0].end,442,'door follows its bound support');
// Add ONE fixed facade, edit its width, then deliberately add a second.
await preset();await tool('facade');await click(400,450);p=await project();assert.equal(p.contour.doors.length,1);assert.equal(p.contour.doors[0].kind,'fixed');
assert.equal(await page.locator('[data-ce-role="doorHinge"]').count(),0);await page.locator('[data-ce-role="doorWidth"]').fill('300');await page.locator('[data-ce-role="doorWidth"]').dispatchEvent('input');r=await calc();assert.equal(r.assembly.instances.filter(i=>i.name==='Фасад неподвижный').length,1);assert.equal(r.hardware.length,0);
await tool('facade');await click(100,450);r=await calc();assert.equal(r.assembly.instances.filter(i=>i.name==='Фасад неподвижный').length,2);
// Two real, non-overlapping details or one stopping detail: both menu choices.
await preset();await tool('partition');await click(400,450);await click(800,225);r=await calc();assert.equal(r.assembly.instances.filter(i=>i.partitionIndex===1).length,1);
await page.locator('[data-ce-role="partitionCrossing"]').selectOption('split');r=await calc();assert.equal(r.assembly.instances.filter(i=>i.partitionIndex===1).length,2);assert.equal(await page.locator('[data-ce-partition="1"]').count(),2);
await page.locator('[data-ce-role="partitionCrossing"]').selectOption('stop');r=await calc();assert.equal(r.assembly.instances.filter(i=>i.partitionIndex===1).length,1);assert.equal(await page.locator('[data-ce-partition="1"]').count(),1);
// Physical vertical end exposure after adding an inset rear panel.
await page.locator('#backWallToggle').check();await page.locator('#backWallMaterial').selectOption('body');await page.locator('#backWallMount').selectOption('inset');r=await calc();
for(const side of r.assembly.instances.filter(i=>i.name==='Панель корпуса')){const part=r.parts.find(p=>p.id===side.partId);assert(part.edges.find(e=>e.side===(side.edge===1?'left':'right')).banded);}
await page.screenshot({path:'/home/user/parametrix-v3-cross-stop.png'});
await page.waitForTimeout(400);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert.equal((await project()).contour.partitions[1].crossingMode,'stop');
assert.deepEqual(errors,[]);console.log('PASS V3 browser: reported upper-left rounding in plan/3D; true handle magnet and support-following; overlay down to plinth; one/two fixed facades; cross stop/split menu and actual pieces; exposed vertical ends with inset back; reload.');
}finally{await browser.close();}
