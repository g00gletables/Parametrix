import{chromium}from'playwright';
import assert from'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
 const tool=t=>page.locator(`[data-ce-tool="${t}"]`).click();
 const click=async(x,y)=>{const p=await page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});await page.mouse.click(p.x,p.y);};
 const calc=()=>page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
 const fixture=async()=>page.evaluate(()=>{const p=window.__parametrix.getProject();p.parameters.backPanel='body';p.parameters.backPanelMount='inset';p.contour={points:[{x:0,y:0},{x:800,y:0},{x:800,y:450},{x:0,y:450}],edgeRoles:{0:'back',1:'side',2:'front',3:'side'},countertop:{overhang:0},partitions:[{edge:2,offset:400}],shelves:[{edge:2,sectionFit:true,sectionIndex:0,s0:408,s1:784,heights:[350]}],doors:[{edge:2,start:30,end:300}]};document.querySelector('#backWallMount').value='inset';document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));window.__parametrix.editor().fit();});
 await fixture();let r=await calc();assert(r.valid);
 const bands=await page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');const{buildScene}=await import('/src/viewer.js');const r=calculate(window.__parametrix.getProject()),s=r.assembly.instances.find(i=>i.name==='Полка');return buildScene(r,{showEdgeBand:true}).items.filter(i=>i.kind==='edge'&&i.instanceId===s.id);});assert(bands.some(b=>b.side==='front'&&b.position.z>200));assert(!bands.some(b=>b.side==='back'));
 await tool('edit');await click(650,450);assert(await page.locator('[data-ce-role="doorWidth"]').count());
 const doorHint=page.locator('#contourPanel .ce-hintline').filter({hasText:'Полотно ='});assert.equal(await doorHint.count(),1);assert(await doorHint.isVisible());
 await page.locator('#hideHints').check();
 const visibleHints=()=>page.evaluate(()=>[...document.querySelectorAll('.hint,.ce-hintline,.ce-hint,.ce-empty')].filter(e=>getComputedStyle(e).display!=='none').map(e=>e.className));assert.deepEqual(await visibleHints(),[]);
 assert(await page.locator('[data-ce-role="doorWidth"]').isVisible());await page.screenshot({path:'/home/user/parametrix-v6-door-hints-hidden.png'});
 await tool('partition');await click(400,0);assert.deepEqual(await visibleHints(),[]);
 // Internal rounding: same tabletop arc, sharp horizontal parts by default.
 await page.locator('[data-ce-preset="lshape"]').click();await tool('pair');await click(450,450);
 const select=page.locator('[data-ce-role="innerHorizontal"]');assert.equal(await select.inputValue(),'square');assert(await select.isVisible());assert.deepEqual(await visibleHints(),[]);
 await tool('shelf');await click(200,250);await tool('pair');await click(600,450);
 r=await calc();assert(r.valid);let bottom=r.parts.find(p=>p.id==='bottom'),shelf=r.parts.find(p=>p.name==='Полка'),top=r.parts.find(p=>p.id==='countertop');assert.equal(bottom.polygon.length,6);assert.equal(shelf.polygon.length,6);const originalTop=top.polygon;
 await page.locator('[data-ce-role="innerHorizontal"]').scrollIntoViewIfNeeded();await page.screenshot({path:'/home/user/parametrix-v6-inner-square.png'});
 await select.selectOption('bevel');r=await calc();assert(r.valid);assert.equal(r.parts.find(p=>p.id==='bottom').polygon.length,7);assert.equal(r.parts.find(p=>p.name==='Полка').polygon.length,7);assert.deepEqual(r.parts.find(p=>p.id==='countertop').polygon,originalTop);
 await select.selectOption('square');await page.locator('#viewToggle').click();await page.waitForTimeout(400);await page.screenshot({path:'/home/user/parametrix-v6-inner-square-3d.png'});await page.locator('#viewToggle').click();
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert(await page.locator('#hideHints').isChecked());assert.deepEqual(await visibleHints(),[]);r=await calc();assert.equal(r.parts.find(p=>p.id==='bottom').polygon.length,6);
 await tool('pair');await click(600,450);assert.equal(await select.inputValue(),'square');await page.locator('#hideHints').uncheck();assert((await visibleHints()).length>0);assert(await page.locator('[data-ce-role="innerHorizontal"]').isVisible());
 // Hiding instructions must never hide errors or the header warning.
 await page.locator('#hideHints').check();await tool('draw');await click(100,100);await page.keyboard.press('Enter');assert(await page.locator('#headerNotice').isVisible());assert(await page.locator('#contourPanel .ce-error').isVisible());assert.deepEqual(await visibleHints(),[]);
 assert.deepEqual(errors,[]);console.log('PASS V6 browser: physical shelf edging at facade; all static/dynamic hints hide and persist while controls/errors remain; default sharp bottom/shelf at concave rounding; real mode selector changes both shapes without changing tabletop; 3D/reload.');
}finally{await browser.close();}
