import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const sample=JSON.parse(readFileSync(new URL('../test/fixtures/user-overlay-corner.json',import.meta.url)));
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1050}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(process.env.BASE_URL||'http://localhost:3000/');await page.waitForFunction(()=>!!window.__parametrix);
 const load=async p=>page.evaluate(p=>{
  const q=window.__parametrix.getProject();Object.assign(q,structuredClone(p));
  for(const field of document.querySelectorAll('[data-param]'))if(q.parameters[field.dataset.param]!==undefined)field.value=q.parameters[field.dataset.param];
  document.querySelector('#backWallMount').value=q.parameters.backPanelMount;
  document.querySelector('#backWallMount').dispatchEvent(new Event('change',{bubbles:true}));window.__parametrix.editor().fit();
 },p);
 const measure=()=>page.evaluate(async()=>{
  const {calculate}=await import('/src/engine.js'),{verticalFootprint}=await import('/src/edge-exposure.js'),{polygonDistance}=await import('/src/front-contact.js');
  const r=calculate(window.__parametrix.getProject());if(!r.valid)return {valid:false,errors:r.warnings};
  const door=r.assembly.instances.find(i=>i.name==='Дверь'),fixed=r.assembly.instances.find(i=>i.name==='Фасад неподвижный'),part=r.assembly.instances.find(i=>i.name==='Перегородка');
  const fp=i=>r.parts.find(p=>p.id===i.partId)?.footprint??verticalFootprint(i);
  const svg=document.querySelector('[data-ce-svg]'),rect=svg.getBoundingClientRect(),box=svg.viewBox.baseVal;
  const shape=fp(door).map(p=>{const c=window.__parametrix.editor().worldToClient({x:p.x+450,y:p.z+450});return {x:(c.x-rect.left)*box.width/rect.width,y:(c.y-rect.top)*box.height/rect.height};});
  return {valid:true,overall:r.overall,door:door.size,fixed:fixed&&{height:fixed.size.y,bottom:fixed.position.y-fixed.size.y/2,top:fixed.position.y+fixed.size.y/2},toFixed:fixed&&polygonDistance(fp(door),fp(fixed)),toPartition:polygonDistance(fp(door),fp(part)),doorId:door.id,shape};
 });
 const near=(a,b)=>assert(Math.abs(a-b)<0.0001,`${a} ≠ ${b}`);
 await load(sample);await page.locator('[data-ce-tool="edit"]').click();let m=await measure();assert(m.valid,JSON.stringify(m.errors));near(m.toFixed,2);near(m.door.x,448);near(m.fixed.bottom,16);near(m.fixed.top,684);assert.deepEqual(m.overall,{width:900,height:700,depth:900});
 assert.match(await page.locator('#status').textContent(),/Расчёт корректен/);assert.match(await page.locator('footer').textContent(),/исправления v(?:7|8)/);
 // Не только импорт calculate: SVG материального профиля доски использует исправленный контур.
 const path=await page.locator(`[data-ce-panelbody="${m.doorId}"]`).getAttribute('d');
 const f=v=>Math.round(v*10)/10;assert(path.startsWith(`M${f(m.shape[0].x)} ${f(m.shape[0].y)}`),JSON.stringify({path,shape:m.shape}));
 await page.locator('[data-ce-door="0"]').nth(1).click();assert.match(await page.locator('#contourPanel').textContent(),/Глухой фасад накладной/);assert.equal(await page.locator('[data-ce-role="doorHinge"]').count(),0);assert(!/Полотно =/.test(await page.locator('#contourPanel').textContent()));
 await page.screenshot({path:'docs/verification-v7/user-fixed-plan.png'});
 await page.locator('[data-ce-door="1"]').nth(2).click();assert.match(await page.locator('#contourPanel').textContent(),/физического зазора 2 мм/);assert.equal(await page.locator('[data-ce-role="doorHinge"]').count(),1);
 await page.locator('#viewToggle').click();await page.waitForTimeout(400);await page.screenshot({path:'docs/verification-v7/user-fixed-3d.png'});await page.locator('#viewToggle').click();
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);m=await measure();assert(m.valid);near(m.toFixed,2);near(m.fixed.height,668);
 // Копланарный торец перегородки без маскирующего его фасада: удаляем фасад реальной кнопкой.
 await page.locator('[data-ce-tool="edit"]').click();
 await page.locator('[data-ce-door="0"]').nth(1).click();await page.locator('[data-ce-door-remove="0"]').click();m=await measure();assert(m.valid);assert.equal(m.fixed,undefined);near(m.toPartition,2);near(m.door.x,448);
 await page.screenshot({path:'docs/verification-v7/coplanar-partition-plan.png'});
 await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>!!window.__parametrix);m=await measure();near(m.toPartition,2);
 assert.deepEqual(errors,[]);console.log('PASS V7 browser: exact supplied project; physical 2 mm door/fixed and door/coplanar partition clearances; full-height contact facade; consistent corrected SVG/spec/3D; facade-specific hints/no hinges; real facade removal; persistence/reload; unchanged 900×700×900 overall.');
}finally{await browser.close();}
