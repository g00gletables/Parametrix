import { DEFAULT_PROJECT, PRODUCT_TEMPLATES, getTemplate, calculate, exportCsv } from '/src/engine.js';
import { canCalculate } from '/src/license.js';

let project = structuredClone(DEFAULT_PROJECT);
let result = calculate(project);
const $ = selector => document.querySelector(selector);
const inputs = [...document.querySelectorAll('[data-param]')];
let selectedPartId = null;
let THREE = null, scene = null, camera = null, renderer = null, group = null;

function renderInputs() {
  inputs.forEach(input => {
    const key = input.dataset.param;
    if (key === 'template') input.value = project.template;
    else if (input.type === 'checkbox') input.checked = Boolean(project.parameters[key]);
    else input.value = project.parameters[key] ?? '';
  });
}
function syncTemplateRule() {
  const template = getTemplate(project.template);
  if (template.status === 'ready') {
    project.parameters.floorGap = template.rules.floorGap;
    if (!Number.isFinite(project.parameters.edgeThickness)) project.parameters.edgeThickness = template.rules.edgeThickness;
  }
}
function renderResult() {
  const status = $('#status');
  status.textContent = result.stub ? `ℹ ${result.templateName}: шаблон в разработке` : (result.valid ? '✓ Расчёт корректен' : '✕ Требуется исправление');
  status.classList.toggle('error', !result.valid && !result.stub);
  $('#modelStatus').textContent = result.stub ? 'Шаблон не реализован' : (result.valid ? 'Модель актуальна' : 'Модель не подтверждена');
  $('#summary').innerHTML = result.bounds ? `<div><span>Изделие</span><b>${result.templateName}</b></div><div><span>Внешний габарит</span><b>${result.bounds.width} × ${result.bounds.height} × ${result.bounds.depth} мм</b></div>` + (result.rules ? `<div><span>Нижний зазор</span><b>${result.rules.floorGap} мм · правило ${result.rules.floorGapRule}</b></div><div><span>Высота корпуса</span><b>${result.bodyHeight} мм</b></div>` : '') + `<div><span>Деталей</span><b>${result.parts.length}</b></div>` : '';
  $('#warnings').innerHTML = result.warnings.length ? result.warnings.map(w => `<div class="${w.level}">${w.message}</div>`).join('') : '<span style="color:#7a8188;font-size:11px">Нет предупреждений.</span>';
  $('#trace').innerHTML = result.trace.map(t => `<div class="trace-item"><b>${t.target}</b><code>${t.formula}</code><span>${t.explanation}</span></div>`).join('');
  $('#parts').innerHTML = result.parts.map(p => `<tr><td>${p.name}</td><td>${p.quantity}</td><td>${p.length}</td><td>${p.width}</td><td>${p.thickness}</td><td>${p.material}</td><td>${p.edge.length ? p.edge.join(', ') : 'нет'}</td><td>${p.trace.join(', ')}</td></tr>`).join('');
  $('#ruleVersion').textContent = `Правила ${result.rulesVersion} · схема ${result.schemaVersion}`;
  $('#projectVersion').textContent = `rules ${result.rulesVersion}`;
  renderPartsDrawing(result);
}
function recalculate() {
  syncTemplateRule();
  result = canCalculate() ? calculate(project) : { valid:false, warnings:[{level:'error',message:'Расчёт заблокирован лицензией.'}], parts:[], trace:[], rulesVersion:'', schemaVersion:'' };
  if (!result.parts.some(p => p.id === selectedPartId)) selectedPartId = null;
  renderResult();
  renderModel(result);
}
function readInputs() {
  inputs.forEach(input => {
    const key = input.dataset.param;
    if (key === 'template') return;
    if (input.type === 'checkbox') project.parameters[key] = input.checked;
    else if (input.tagName === 'SELECT') project.parameters[key] = input.value === 'true' ? true : input.value === 'false' ? false : Number(input.value);
    else project.parameters[key] = Number(input.value);
  });
  recalculate();
}
for (const input of inputs) input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', readInputs);
$('[data-param="template"]').addEventListener('change', e => { project.template = e.target.value; project.name = `Новая ${getTemplate(project.template).name.toLowerCase()}`; recalculate(); });
$('#recalculate').addEventListener('click', readInputs);
$('#newProject').addEventListener('click', () => { project = structuredClone(DEFAULT_PROJECT); project.id = crypto.randomUUID(); selectedPartId = null; renderInputs(); recalculate(); });
$('#saveProject').addEventListener('click', () => { const blob = new Blob([JSON.stringify(project,null,2)], {type:'application/json'}); const a = Object.assign(document.createElement('a'), {href:URL.createObjectURL(blob),download:`${project.name.replace(/[^\p{L}\p{N}_-]+/gu,'_')}.json`}); a.click(); URL.revokeObjectURL(a.href); });
$('#loadProject').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async e => { const file=e.target.files[0]; if(!file)return; try { const loaded=JSON.parse(await file.text()); if(!loaded.parameters || !PRODUCT_TEMPLATES[loaded.template]) throw new Error('Неподдерживаемый формат проекта'); project={...DEFAULT_PROJECT,...loaded,parameters:{...DEFAULT_PROJECT.parameters,...loaded.parameters}}; renderInputs(); recalculate(); } catch(error) { alert(`Не удалось открыть проект: ${error.message}`); } e.target.value=''; });
$('#exportCsv').addEventListener('click', () => { if(!result.valid)return alert('Экспорт заблокирован: сначала исправьте ошибки расчёта.'); const blob=new Blob(['\ufeff'+exportCsv(result)],{type:'text/csv;charset=utf-8'}); const a=Object.assign(document.createElement('a'),{href:URL.createObjectURL(blob),download:'specification.csv'}); a.click(); URL.revokeObjectURL(a.href); });

function renderPartsDrawing(r) {
  const host = $('#partsDrawing');
  const viewer = $('.viewer');
  if (!host) return;
  if (!r.valid || !r.parts.length) {
    host.innerHTML='<div class="drawing-empty">После корректного расчёта здесь появятся схемы деталей.</div>';
    host.classList.remove('has-selection');
    viewer?.classList.remove('has-part-selection');
    return;
  }
  const selected = r.parts.find(p => p.id === selectedPartId);
  const list = selected ? [selected, ...r.parts.filter(p => p.id !== selectedPartId)] : r.parts;
  host.classList.toggle('has-selection', Boolean(selected));
  viewer?.classList.toggle('has-part-selection', Boolean(selected));
  const maxL = Math.max(...r.parts.map(p=>Number(p.length)||1)), maxW = Math.max(...r.parts.map(p=>Number(p.width)||1));
  host.innerHTML = list.map((p,index) => {
    const large=Boolean(selected && index===0), rw=large?800:240, rh=large?480:100;
    const ratio=Math.max(.08,Math.min(1.5,(Number(p.width)||1)/(Number(p.length)||1)));
    const maxRectW=large?660:190, maxRectH=large?340:58;
    const rectW=Math.min(maxRectW,maxRectH/ratio);
    const rectH=rectW*ratio;
    const x=(rw-rectW)/2,y=(rh-rectH)/2,qty=p.quantity>1?` × ${p.quantity}`:'',edge=p.edge?.length?`Кромка: ${p.edge.join(', ')}`:'Без кромки';
    return `<button class="part-card ${large?'expanded':''}" data-part-id="${p.id}" type="button" aria-pressed="${large}"><svg viewBox="0 0 ${rw} ${rh}" preserveAspectRatio="xMidYMid meet" aria-label="${p.name}"><rect x="${x}" y="${y}" width="${rectW}" height="${rectH}" rx="3" fill="#e1e4e7" stroke="#6e757d" stroke-width="${large?2:1}"/><text x="${rw/2}" y="${Math.max(18,y-12)}" text-anchor="middle" class="drawing-dim">${p.length} × ${p.width} мм</text></svg><div class="part-name">${p.name}${qty}</div><div class="part-size">${p.length} × ${p.width} × ${p.thickness} мм</div><div class="part-edge">${edge}</div></button>`;
  }).join('');
  host.querySelectorAll('[data-part-id]').forEach(card => card.addEventListener('click', () => {
    selectedPartId=selectedPartId===card.dataset.partId?null:card.dataset.partId;
    renderPartsDrawing(result);
  }));
}

const canvas=$('#canvas');
function resize(){if(!renderer||!canvas)return;const w=canvas.clientWidth||1,h=canvas.clientHeight||1;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();}
function box(x,y,z,px,py,pz){const mesh=new THREE.Mesh(new THREE.BoxGeometry(x,y,z),new THREE.MeshStandardMaterial({color:0xd7dadd,roughness:.8}));mesh.position.set(px,py,pz);group.add(mesh);const lines=new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),new THREE.LineBasicMaterial({color:0x6e757d}));lines.position.copy(mesh.position);group.add(lines);}
function renderModel(r){if(!group||!camera)return;group.clear();if(!r.valid||r.stub)return;const p=project.parameters,s=Math.max(p.width,p.height,p.depth),bodyHeight=p.height-p.floorGap,x=p.width/2,y=bodyHeight/2,t=p.thickness;box(t,bodyHeight,p.depth,-x+t/2,y+p.floorGap,0);box(t,bodyHeight,p.depth,x-t/2,y+p.floorGap,0);box(p.width-2*t,t,p.depth,0,p.height-t/2,0);box(p.width-2*t,t,p.depth,0,p.floorGap+t/2,0);if(p.shelf){const shelfWidth=p.shelfRemovable?p.depth-2*p.edgeThickness:p.depth-p.edgeThickness,shelfLength=p.shelfRemovable?p.width-2*t-2*getTemplate(project.template).rules.removableShelfGap-2*p.edgeThickness:p.width-2*t,sy=p.shelfRemovable?p.floorGap+bodyHeight/2:(p.height+p.floorGap)/2;box(shelfLength,t,shelfWidth,0,sy,0);}if(p.doors>0){const gap=getTemplate(project.template).rules.doorGap,doorHeight=bodyHeight-2*gap,innerWidth=p.width-2*t,doorWidth=(innerWidth-2*gap-(p.doors-1)*gap)/p.doors,start=-innerWidth/2+gap+doorWidth/2;for(let i=0;i<p.doors;i++){const dx=start+i*(doorWidth+gap);box(doorWidth,doorHeight,Math.max(4,t/2),dx,p.floorGap+gap+doorHeight/2,p.depth/2+Math.max(2,t/4));}}camera.position.set(s*1.55,s*1.1,s*1.65);camera.lookAt(0,p.height/2,0);resize();}
function init3D(){import('/vendor/three.module.js').then(module=>{try{THREE=module;scene=new THREE.Scene();scene.background=new THREE.Color(0xfafbfc);camera=new THREE.PerspectiveCamera(35,1,1,10000);renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));canvas.appendChild(renderer.domElement);scene.add(new THREE.HemisphereLight(0xffffff,0x7d8791,2));group=new THREE.Group();scene.add(group);window.addEventListener('resize',resize);for(const button of document.querySelectorAll('[data-view]'))button.addEventListener('click',()=>{const p=project.parameters,s=Math.max(p.width,p.height,p.depth);if(button.dataset.view==='front')camera.position.set(0,p.height/2,s*2.1);if(button.dataset.view==='side')camera.position.set(s*2.1,p.height/2,0);if(button.dataset.view==='top')camera.position.set(0,s*2.1,.001);if(button.dataset.view==='iso')camera.position.set(s*1.55,s*1.1,s*1.65);camera.lookAt(0,p.height/2,0);resize();});renderModel(result);animate();}catch(error){$('#modelStatus').textContent='3D недоступна — ниже показана схема деталей';console.error('Parametrix 3D initialization failed:',error);}}).catch(error=>{$('#modelStatus').textContent='3D недоступна — ниже показана схема деталей';console.error('Parametrix 3D module failed to load:',error);});}
function animate(){if(!renderer||!scene||!camera)return;requestAnimationFrame(animate);renderer.render(scene,camera);}
renderInputs();syncTemplateRule();renderResult();init3D();
