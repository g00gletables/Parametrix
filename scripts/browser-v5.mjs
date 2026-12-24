import{chromium}from'playwright';
import assert from'node:assert/strict';
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
 const tool=t=>page.locator(`[data-ce-tool="${t}"]`).click();
 const click=async(x,y)=>{const p=await page.evaluate(p=>window.__parametrix.editor().worldToClient(p),{x,y});await page.mouse.click(p.x,p.y);};
 const project=()=>page.evaluate(()=>window.__parametrix.getProject());
 const calc=()=>page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');return calculate(window.__parametrix.getProject());});
 const fixture=async(c,parameters={})=>page.evaluate(({c,parameters})=>{const p=window.__parametrix.getProject();p.contour=c;p.parameters.height=1600;p.parameters.backPanel='none';Object.assign(p.parameters,parameters);document.querySelector('[data-param="height"]').value=p.parameters.height;document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));window.__parametrix.editor().fit();}, {c,parameters});
 const base=()=>({points:[{x:0,y:0},{x:800,y:0},{x:800,y:450},{x:0,y:450}],edgeRoles:{0:'back',1:'side',2:'front',3:'side'},countertop:{overhang:0,radii:{}},partitions:[],doors:[],shelves:[]});
 const height=n=>page.locator(`[data-shelf-item="${n}"] [data-ce-role="shelfHeight"]`);
 const type=n=>page.locator(`[data-shelf-item="${n}"] [data-ce-role="shelfType"]`);
 const setHeight=async(n,v)=>{await height(n).fill(String(v));await height(n).dispatchEvent('input');};
 await fixture(base());await tool('shelf');await click(200,200);await page.waitForTimeout(400);assert.equal(await page.locator('[data-shelf-item]').count(),1);
 await click(200,200);await page.waitForTimeout(400);assert.equal(await page.locator('[data-shelf-item]').count(),2);assert.equal(await page.locator('[data-shelf-item="2"] summary').textContent(),'Полка 2');
 await setHeight(1,300);await setHeight(2,600);await type(1).selectOption('removable');
 let r=await calc();assert(r.valid);let a=r.assembly.instances.find(i=>i.shelfNumber===1),b=r.assembly.instances.find(i=>i.shelfNumber===2);assert(a.shelfRemovable);assert(!b.shelfRemovable);assert.equal(a.position.y,292);assert.equal(b.position.y,592);assert.equal(b.size.x-a.size.x,4);
 await type(2).selectOption('removable');await type(1).selectOption('fixed');r=await calc();assert(!r.assembly.instances.find(i=>i.shelfNumber===1).shelfRemovable);assert(r.assembly.instances.find(i=>i.shelfNumber===2).shelfRemovable);
 await page.screenshot({path:'/home/user/parametrix-v5-shelf-settings.png'});
 // Real form error appears in a sticky banner even if the property panel and page are scrolled down.
 await setHeight(2,5000);assert(await page.locator('#headerNotice').isVisible());assert.match(await page.locator('#headerNotice').textContent(),/Полка 2/);
 await page.evaluate(()=>{const p=document.querySelector('.left-panel');p.scrollTop=p.scrollHeight;window.scrollTo(0,document.body.scrollHeight);});
 const rect=await page.locator('#headerNotice').boundingBox();assert(rect&&rect.y>=0&&rect.y<80,'banner remains in viewport while page scrolls');
 await page.locator('#headerNotice').click();await page.waitForFunction(()=>document.querySelector('.left-panel').scrollTop<5&&window.scrollY<5);assert(await page.locator('#inlineWarnings').isVisible());assert.match(await page.locator('#inlineWarnings').textContent(),/Полка 2/);assert.equal(await page.locator('#inlineWarnings').evaluate(e=>document.activeElement===e),true);
 await page.screenshot({path:'/home/user/parametrix-v5-notification-click.png'});
 await page.waitForTimeout(7400);assert(await page.locator('#headerNotice').isHidden());assert.match(await page.locator('#inlineWarnings').textContent(),/Полка 2/);
 await setHeight(2,600);await page.locator('[data-ce-shelf-item-remove="0"][data-item="0"]').click();assert.equal(await page.locator('[data-shelf-item]').count(),1);assert.equal(await height(1).inputValue(),'600');assert.equal(await type(1).inputValue(),'removable');
 await page.waitForTimeout(250);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert.equal(await type(1).inputValue(),'removable');assert.equal(await height(1).inputValue(),'600');
 // Numbering follows creation order across compartments: A1, B2, A3.
 const divided=base();divided.partitions=[{edge:2,offset:400}];await fixture(divided);await tool('shelf');
 await click(200,200);await page.waitForTimeout(400);await click(600,200);await page.waitForTimeout(400);await click(200,200);await page.waitForTimeout(400);
 assert.deepEqual(await page.locator('[data-shelf-item]').evaluateAll(es=>es.map(e=>[e.dataset.zone,e.dataset.item])),[['0','0'],['1','0'],['0','1']]);
 assert.deepEqual(await page.locator('[data-shelf-item] summary').allTextContents(),['Полка 1','Полка 2','Полка 3']);
 // Paired bevel under the actual rounded countertop: click on the chord, not an ordinary rear edge.
 const pair=await page.evaluate(async c=>{const{createCornerRounding}=await import('/src/contour-editor.js');return createCornerRounding(c,0,150).contour;},base());
 await fixture(pair);await tool('backwall');await click(75,75);let q=await project();assert.deepEqual(q.contour.bevelBackEdges,[0]);r=await calc();assert(r.valid);assert.equal(r.assembly.instances.filter(i=>i.partId.startsWith('back')).length,1);assert.equal(r.overall.width,800);assert.equal(r.overall.depth,450);
 await page.locator('#backWallMaterial').selectOption('body');await page.locator('#backWallMount').selectOption('inset');r=await calc();assert(r.valid);assert.equal(r.overall.width,800);
 await page.screenshot({path:'/home/user/parametrix-v5-rounded-bevel-back.png'});
 await page.locator('#viewToggle').click();await page.waitForTimeout(400);await page.screenshot({path:'/home/user/parametrix-v5-rounded-bevel-back-3d.png'});await page.locator('#viewToggle').click();
 await tool('backwall');await click(75,75);q=await project();assert.deepEqual(q.contour.bevelBackEdges,[]);r=await calc();assert(r.valid);assert.equal(r.assembly.instances.filter(i=>i.partId.startsWith('back')).length,0);
 // Numeric radius creates a virtual auto-bevel with NO drawn edge. Hit the real panel body.
 const auto=base();auto.countertop.radii={0:120};await fixture(auto);await tool('backwall');
 let target=await page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');const r=calculate(window.__parametrix.getProject()),i=r.assembly.instances.find(i=>i.chamferVertex===0);return{x:i.position.x+400,y:i.position.z+225};});
 await click(target.x,target.y);q=await project();assert.deepEqual(q.contour.backWallChamfers,[0]);r=await calc();assert(r.valid);assert.equal(r.assembly.instances.filter(i=>i.partId.startsWith('back')).length,1);assert.equal(r.overall.width,800);assert.equal(r.overall.depth,450);
 await page.locator('#backWallMaterial').selectOption('body');await page.locator('#backWallMount').selectOption('overlay');r=await calc();assert(r.valid);assert.equal(r.overall.width,800);assert.equal(r.overall.depth,450);
 await page.waitForTimeout(250);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);assert.deepEqual((await project()).contour.backWallChamfers,[0]);
 await tool('backwall');target=await page.evaluate(async()=>{const{calculate}=await import('/src/engine.js');const r=calculate(window.__parametrix.getProject()),i=r.assembly.instances.find(i=>i.chamferVertex===0);return{x:i.position.x+400,y:i.position.z+225};});await click(target.x,target.y);assert.deepEqual((await project()).contour.backWallChamfers,[]);
 assert.deepEqual(errors,[]);console.log('PASS V5 browser: independent shelf cards, heights/types/removal/reload; sticky clickable timed banner and actual panel scroll/focus; real mouse placement/removal of rear wall on paired and virtual auto bevels; fixed outer dimensions; 3D; reload.');
}finally{await browser.close();}
