import{chromium}from'playwright';
import assert from'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
 const tool=t=>page.evaluate(t=>window.__parametrix.editor().setTool(t),t);
 const click=async(x,y)=>{const p=await page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});await page.mouse.click(p.x,p.y);};
 const fixture=async(contour)=>page.evaluate(c=>{const p=window.__parametrix.getProject();p.contour=c;p.parameters.height=1600;p.parameters.backPanel='none';p.parameters.doorMount='overlay';document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-param="height"]').value=1600;window.__parametrix.editor().fit();},contour);
 const calc=()=>page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
 const project=()=>page.evaluate(()=>window.__parametrix.getProject());
 const l=()=>({points:[{x:0,y:0},{x:900,y:0},{x:900,y:450},{x:450,y:450},{x:450,y:900},{x:0,y:900}],edgeRoles:{0:'back',1:'side',2:'front',3:'front',4:'side',5:'back'},countertop:{overhang:0},partitions:[],doors:[],shelves:[]});
 await fixture(l());await tool('shelf');await click(700,250);
 let r=await calc();assert(r.valid);let i=r.assembly.instances.find(i=>i.name==='Полка'),p=r.parts.find(p=>p.id===i.partId);assert.equal(p.polygon.length,6);assert.equal((await page.locator('[data-ce-shelffloor]').first().getAttribute('d')).match(/L/g).length,5,'plan really draws both branches, not bounding rectangle');
 // Repeat from a DIFFERENT front edge: add height in same compartment, not duplicate cell.
 await click(250,700);assert.equal((await project()).contour.shelves.length,1);assert.equal((await project()).contour.shelves[0].heights.length,2);
 await tool('edit');await click(700,250);await page.screenshot({path:'/home/user/parametrix-v4-full-compartment-plan.png'});
 await page.locator('#viewToggle').click();await page.locator('[data-view="top"]').click();await page.waitForTimeout(500);await page.screenshot({path:'/home/user/parametrix-v4-full-compartment-3d.png'});await page.locator('#viewToggle').click();
 // Cut one branch: remaining chosen cell is still L-shaped, shelf does not pass partition.
 const q=l();q.partitions=[{edge:2,offset:200}];await fixture(q);await tool('shelf');await click(200,250);r=await calc();assert(r.valid);i=r.assembly.instances.find(i=>i.name==='Полка');p=r.parts.find(p=>p.id===i.partId);assert(p.polygon.length>=6);
 await page.screenshot({path:'/home/user/parametrix-v4-partition-plan.png'});
 // Transverse stop partition makes 3 cells; click behind it must select the right one.
 await fixture({points:[{x:0,y:0},{x:800,y:0},{x:800,y:450},{x:0,y:450}],edgeRoles:{0:'back',1:'side',2:'front',3:'side'},countertop:{overhang:0},doors:[],shelves:[],partitions:[{edge:2,offset:400},{edge:3,offset:225,crossingMode:'stop'}]});
 await tool('shelf');await click(200,100);r=await calc();assert(r.valid);i=r.assembly.instances.find(i=>i.name==='Полка');assert(i.position.z<0);assert(Math.abs(Math.sin(i.rotation.y))*i.size.x+Math.abs(Math.cos(i.rotation.y))*i.size.z<225);
 await click(200,350);assert.equal((await project()).contour.shelves.length,2);r=await calc();assert(r.valid);assert(r.assembly.instances.filter(i=>i.name==='Полка').some(i=>i.position.z>0));
 // Selected side persists even after support crosses old click, and after reload.
 await tool('edit');await click(400,100);await page.locator('[data-ce-role="partOffset"]').fill('650');await page.locator('[data-ce-role="partOffset"]').dispatchEvent('input');r=await calc();assert(r.valid);assert(r.assembly.instances.filter(i=>i.name==='Полка').every(i=>i.position.x< -240));
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert((await project()).contour.shelves[0].pickSides.length===2);
 // Calculation notice lasts 7sec despite rerender; detailed report remains available.
 await page.locator('[data-param="height"]').fill('100');await page.locator('[data-param="height"]').dispatchEvent('input');await page.waitForFunction(()=>!document.querySelector('#headerNotice').hidden);assert((await page.locator('#headerNotice').textContent()).length>10);
 await page.screenshot({path:'/home/user/parametrix-v4-header-notice.png'});
 await page.waitForTimeout(4000);await page.evaluate(()=>window.__parametrix.editor().renderPanel());await page.waitForTimeout(3300);assert(await page.locator('#headerNotice').isHidden());await page.locator('#reportOpen').click();assert((await page.locator('#warnings').textContent()).length>10);await page.locator('[data-report-close]').last().click();
 // Genuine editor error routes to header too.
 await tool('draw');await click(100,100);await page.keyboard.press('Enter');assert(await page.locator('#headerNotice').isVisible());assert.match(await page.locator('#headerNotice').textContent(),/минимум три точки/);
 const size=await page.locator('#saveProject').evaluate(e=>({font:getComputedStyle(e).fontSize,padding:getComputedStyle(e).padding}));assert.equal(size.font,'11px');assert.equal(size.padding,'5px 8px');
 assert.deepEqual(errors,[]);console.log('PASS V4 browser: full L shelf in plan/3D; same-cell dedup; real partition cells including behind transverse wall; moving support/reload; transient header calculation/editor errors; compact actions.');
}finally{await browser.close();}
