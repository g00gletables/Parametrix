import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1500,height:1000}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto(process.env.BASE_URL || 'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
const run=async fn=>page.evaluate(fn);
const project=()=>run(()=>window.__parametrix.getProject());
const tool=async t=>page.evaluate(t=>window.__parametrix.editor().setTool(t),t);
const at=async(x,y)=>page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});
const click=async(x,y)=>{const p=await at(x,y);await page.mouse.click(p.x,p.y);};
const preset=async k=>{await page.locator(`[data-ce-preset="${k}"]`).click();};
const calc=()=>page.evaluate(async()=>{const {calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
await preset('rectangle');assert.equal(await page.locator('#inlineWarnings').innerText(),'');
assert(await page.locator('#countertopOverhang').isVisible());
assert.equal(await page.locator('[data-ce-tool="partition"]').count(),1);
assert.equal(await page.locator('[data-ce-tool="backwall"]').count(),1,'v5: задник доступен и у прямоугольника для выбора скоса');
await tool('edit');await click(400,450);await page.locator('[data-ce-door-add2]').click();
assert.equal((await project()).contour.doors.length,2);
const r=await calc();assert.equal(r.overall.depth,450);
const ds=r.assembly.instances.filter(i=>i.name==='Дверь');assert.equal(Math.abs(ds[0].position.x-ds[1].position.x)-(ds[0].size.x+ds[1].size.x)/2,2);
await page.locator('#newProject').click();assert.equal(await page.locator('.part-card').count(),0);
await preset('rectangle');await tool('partition');await click(400,0);
// Passive guide: no added partition/door.
const guide=page.locator('[data-ce-gap]').first();const box=await guide.boundingBox();await page.mouse.click(box.x+box.width/2,box.y+box.height/2);assert.equal((await project()).contour.partitions.length,1);assert.equal((await project()).contour.doors.length,0);
await tool('shelf');await click(200,200);let p=await project();assert.equal(p.contour.shelves.length,1);
let sr=await calc();assert.equal(sr.assembly.instances.filter(i=>i.name==='Полка').length,1,'one shelf, not both sides');
let sh=sr.assembly.instances.find(i=>i.name==='Полка');assert(Math.abs(sh.position.x+sh.size.x/2+8)<1e-6,'fixed shelf touches the left face of the partition');
// Undo survives a real reload.
await page.waitForTimeout(400);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);
assert.equal((await project()).contour.shelves.length,1);await page.locator('#undoBtn').click();assert.equal((await project()).contour.shelves.length,0);
await page.locator('#redoBtn').click();assert.equal((await project()).contour.shelves.length,1);
await preset('lshape');await tool('backwall');await click(450,0);p=await project();assert.deepEqual(p.contour.backWallEdges,[0]);assert.notEqual(p.parameters.backPanel,'none');let lr=await calc();assert.equal(lr.assembly.instances.filter(i=>i.name.startsWith('Задняя стенка')).length,1);
// Tangent concave rounding and symmetric dragging.
await preset('lshape');await tool('pair');await click(450,450);p=await project();assert.deepEqual(p.contour.countertop.pairs,[[3,4]]);assert.equal(p.contour.countertop.radii[5],undefined);
assert((await calc()).valid);assert.equal(await run(()=>window.__parametrix.editor().state.tool),'edit');
const start=await at(600,450), end=await at(650,450);await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:6});await page.mouse.up();p=await project();assert.equal(Math.round(p.contour.countertop.radii[3]),200);assert.equal(p.contour.points[4].y,650);assert((await calc()).valid);
// Single selected card: one face polygon, no duplicate bottom/top.
await page.locator('.part-card[data-part-id="bottom"]').first().click();assert.equal(await page.locator('.part-detail .part-card').count(),1);assert.equal(await page.locator('.part-detail svg > polygon').count(),1);
// Door drag in Edit (not just in Doors), then keyboard Delete.
await preset('rectangle');await tool('doors');await click(300,450);
let before=(await project()).contour.doors[0];
let grab=await at(800-(before.start+before.end)/2,450);let dest=await at(800-(before.start+before.end)/2+50,450);
await page.mouse.move(grab.x,grab.y);await page.mouse.down();await page.mouse.move(dest.x,dest.y,{steps:5});await page.mouse.up();
let after=(await project()).contour.doors[0];assert.equal(after.start,before.start-50); // front edge points right-to-left
assert.equal(after.end-after.start,before.end-before.start);
await page.keyboard.press('Delete');assert.equal((await project()).contour.doors.length,0);
await preset('lshape');await tool('pair');await click(450,450);
await page.screenshot({path:'/home/user/parametrix-verified.png'});
assert.deepEqual(errors,[]);console.log('PASS: real browser — presets, 2 doors, fixed bounds, passive guides, shelf section+gap, reload undo/redo, L backwall, tangent rounding+drag, isolated detail');
await browser.close();
