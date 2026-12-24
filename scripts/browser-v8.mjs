import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
 const tool=t=>page.locator(`[data-ce-tool="${t}"]`).click();
 const click=async(x,y)=>{const p=await page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});await page.mouse.click(p.x,p.y);};
 const project=()=>page.evaluate(()=>window.__parametrix.getProject());
 const calc=()=>page.evaluate(async()=>{const {calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
 const near=(a,b)=>assert(Math.abs(a-b)<0.6,`${a} ≠ ${b}`);
 const clear=async()=>page.evaluate(()=>{const p=window.__parametrix.getProject();p.parameters.backPanel='none';p.parameters.floorGap=16;p.parameters.doorMount='overlay';document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));});
 await page.locator('[data-ce-preset="rectangle"]').click();await clear();
 // A single button keeps exactly the same right edge in plan, 3D, and every camera view.
 for(const width of [1540,1100]){
  await page.setViewportSize({width,height:1050});await page.waitForTimeout(100);
  const plan=await page.locator('#viewToggle').boundingBox();assert.equal(await page.locator('#viewToggle').textContent(),'3D');
  await page.locator('#viewToggle').click();const model=await page.locator('#viewToggle').boundingBox();assert.equal(await page.locator('#viewToggle').textContent(),'2D');near(model.x,plan.x);near(model.y,plan.y);near(model.width,plan.width);
  for(const camera of ['front','side','top']){await page.locator(`[data-view="${camera}"]`).click();const view=await page.locator('#viewToggle').boundingBox();near(view.x,plan.x);}
  await page.locator('#viewToggle').click();near((await page.locator('#viewToggle').boundingBox()).x,plan.x);
 }
 await page.setViewportSize({width:1540,height:1050});
 // Real common input plus independent edge input: blank inherits, zero explicitly disables.
 await page.locator('#countertopOverhang').fill('10');await page.locator('#countertopOverhang').dispatchEvent('input');
 await tool('edit');await click(800,200);
 const individual=()=>page.locator('[data-ce-role="edgeOverhang"]');assert.equal(await individual().inputValue(),'');assert.equal(await individual().getAttribute('placeholder'),'Общий: 10');
 const inherited=await page.locator('[data-ce-top-outline]').getAttribute('d');
 await individual().fill('30');await individual().dispatchEvent('input');let r=await calc();assert(r.valid);assert.equal(r.overall.width,840);assert.equal(r.overall.depth,470);assert.equal((await project()).contour.countertop.edgeOverhangs[1],30);
 assert.notEqual(await page.locator('[data-ce-top-outline]').getAttribute('d'),inherited);
 await page.locator('#undoBtn').click();assert.equal((await project()).contour.countertop.edgeOverhangs?.[1],undefined);await page.locator('#redoBtn').click();assert.equal((await project()).contour.countertop.edgeOverhangs[1],30);
 await tool('edit');await click(800,200);await individual().fill('0');await individual().dispatchEvent('input');r=await calc();assert(r.valid);assert.equal(r.overall.width,810);
 await page.locator('[data-ce-overhang-reset="1"]').click();assert.equal((await project()).contour.countertop.edgeOverhangs?.[1],undefined);r=await calc();assert.equal(r.overall.width,820);
 await individual().fill('35');await individual().dispatchEvent('input');await page.locator('[data-ce-fit]').click();
 await page.screenshot({path:'docs/verification-v8/individual-overhang-plan.png'});
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert.equal((await project()).contour.countertop.edgeOverhangs[1],35);r=await calc();assert(r.valid);assert.equal(r.overall.width,845);
 await page.locator('#countertopOverhangAll').click();assert.deepEqual((await project()).contour.countertop.edgeOverhangs,{});r=await calc();assert.equal(r.overall.width,820);
 // Round an actual concave corner, compare calculated plinth polygon before/after and in 3D.
 await page.locator('[data-ce-preset="lshape"]').click();r=await calc();assert(r.valid);const before=r.parts.find(p=>p.id==='plinth').polygon;
 await tool('pair');await click(450,450);r=await calc();assert(r.valid);assert.deepEqual(r.parts.find(p=>p.id==='plinth').polygon,before);assert(r.parts.find(p=>p.id==='countertop').polygon.length>10);
 await page.locator('[data-ce-role="innerHorizontal"]').selectOption('bevel');r=await calc();assert.deepEqual(r.parts.find(p=>p.id==='plinth').polygon,before);
 await page.screenshot({path:'docs/verification-v8/inner-rounding-sharp-plinth-plan.png'});
 await page.locator('#viewToggle').click();await page.waitForTimeout(400);await page.screenshot({path:'docs/verification-v8/inner-rounding-sharp-plinth-3d.png'});await page.locator('#viewToggle').click();
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);r=await calc();assert(r.valid);assert.deepEqual(r.parts.find(p=>p.id==='plinth').polygon,before);
 // External rounding must still affect the plinth.
 await page.locator('[data-ce-preset="rectangle"]').click();r=await calc();const square=r.parts.find(p=>p.id==='plinth').polygon;await tool('pair');await click(0,0);r=await calc();assert(r.valid);assert.notDeepEqual(r.parts.find(p=>p.id==='plinth').polygon,square);assert.equal(r.parts.find(p=>p.id==='plinth').polygon.length,5);
 assert.deepEqual(errors,[]);console.log('PASS V8 browser: same right-aligned 2D/3D button at two viewport widths and all cameras; common and per-edge overhang fields; actual outline/spec changes; explicit zero/inheritance/reset-all; undo/redo/reload; actual internal rounding leaves plinth unchanged for both bottom modes; external rounding still changes plinth; 3D.');
}finally{await browser.close();}
