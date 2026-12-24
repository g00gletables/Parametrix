import {createHeaderNotices} from './src/header-notices.js';
import { DEFAULT_PROJECT, PRODUCT_TEMPLATES, BACK_PANELS, getTemplate, calculate, exportCsv, pluralRu } from './src/engine.js';
import { canCalculate } from './src/license.js';
import { VIEW_PRESETS, buildScene, cameraPosition } from './src/viewer.js';
import { edgesOf } from './src/contour.js';
import { createContourEditor } from './contourEditor.js';

// Приложение работает на «чертёжной доске»: изделие всегда задаётся контуром.
// Пустой контур — стартовое состояние: сначала чертим, потом считаем.
const bannerNotices=createHeaderNotices(document.querySelector('#headerNotice'));
const noticeState=new Map();let lastNotice='';
function renderNotificationDetails(){
  const box=document.querySelector('#inlineWarnings');if(!box)return;
  box.replaceChildren();
  const active=[...noticeState.values()].filter(v=>v.message);
  const entries=active.length?active:(lastNotice?[{message:lastNotice,level:'info'}]:[]);
  box.hidden=!entries.length;
  if(!entries.length)return;
  const title=document.createElement('strong');title.textContent=active.length?'Уведомления':'Последнее уведомление';box.append(title);
  for(const entry of entries){const line=document.createElement('div');line.className=entry.level==='error'?'error':entry.level==='warning'?'warning':'quiet';line.textContent=entry.message;box.append(line);}
}
function notifyHeader(channel,message,level='error'){
  const text=String(message||'');noticeState.set(channel,{message:text,level});if(text)lastNotice=text;
  bannerNotices(channel,text?`⚠ ${text} · Нажмите, чтобы перейти к уведомлениям ↓`:'',level);
  renderNotificationDetails();
}
function scrollToNotifications(){
  renderNotificationDetails();
  const panel=document.querySelector('.left-panel'),target=document.querySelector('#inlineWarnings');
  if(!panel||!target)return;
  window.scrollTo({top:0,behavior:'smooth'});
  if(panel.scrollTo)panel.scrollTo({top:0,behavior:'smooth'});else panel.scrollTop=0;
  target.focus({preventScroll:true});target.classList.remove('notice-highlight');void target.offsetWidth;target.classList.add('notice-highlight');
}
document.querySelector('#headerNotice').addEventListener('click',scrollToNotifications);
const emptyContour = () => ({ points: [], countertop: { overhang: 0, radii: {}, pairs: [] }, frontEdges: [], openEdges: [], doors: [], partitions: [], shelves: [], frontPanels: false });
function emptyBoardProject(keepTemplate) {
  const base = structuredClone(DEFAULT_PROJECT);
  base.id = crypto.randomUUID();
  base.edgeOverrides = {};
  if (keepTemplate) base.template = keepTemplate;
  base.contour = emptyContour();
  return base;
}
// Старые проекты были прямоугольными (W×D без контура) — при загрузке превращаем
// их в прямоугольный контур, чтобы доска понимала любой сохранённый файл.
function contourFromRect(parameters) {
  const w = Math.round(Number(parameters.width) || 800), d = Math.round(Number(parameters.depth) || 450);
  return { points: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }],
    countertop: { overhang: Number(parameters.topOverhangFront) || 0, radii: {}, pairs: [] },
    frontEdges: [], openEdges: [], doors: [], partitions: [], shelves: [] };
}
function ensureContour(p) {
  if (!p.contour || !Array.isArray(p.contour.points)) p.contour = contourFromRect(p.parameters);
  p.contour.countertop ??= { overhang: 0, radii: {}, pairs: [] };
  for (const key of ['frontEdges', 'openEdges', 'doors', 'partitions', 'shelves']) p.contour[key] ??= [];
  // Неподвижные панели фасада — осознанный выбор оператора: по умолчанию корпус без фасадов.
  p.contour.frontPanels ??= false;
  p.contour.countertop.radii ??= {};
  p.contour.countertop.pairs ??= [];
}
let project = emptyBoardProject();
let result = calculate(project);
const $ = selector => document.querySelector(selector);
// target в трассировке — машинный ключ, поэтому подписи переводятся здесь, а не в движке.
const TRACE_LABELS = {
  frontContacts:'Стыки дверей', floorGap: 'Нижний зазор', bodyHeight: 'Высота корпуса', innerWidth: 'Внутренняя ширина',
  countertop: 'Столешница', plinth: 'Цоколь', shelfZone: 'Зона полок', overall: 'Габарит изделия',
  removableShelf: 'Съёмная полка', fixedShelf: 'Стационарная полка', shelfDepth: 'Глубина полки',
  doorGap: 'Зазоры фасада', doorSize: 'Размер фасада', doorMount: 'Установка фасада',
  backPanel: 'Стеновая панель',
  contour: 'Контур изделия', autoChamfer: 'Автоскосы под скругления',
  cutAngles: 'Углы реза на скосах', hardware: 'Фурнитура',
  edgeRules: 'Кромка по смежности', edgeOverrides: 'Ручная кромка',
  cutSize: 'Размер в раскрой', assembly: 'Сборка'
};
const EDGE_LABELS = { left: 'Лево', right: 'Право', top: 'Верх', bottom: 'Низ', front: 'Перед', back: 'Зад', perimeter: 'По контуру' };
const inputs = [...document.querySelectorAll('[data-param]')];
let selectedInstanceId = null;
let THREE = null, scene = null, camera = null, renderer = null, group = null;
let contourEditor = null;
// Изделие всегда живёт на доске: контур есть у любого проекта (пустой — до начала черчения).
const isContourMode = () => Array.isArray(project.contour?.points);

// ── Вид: план (чертёжная доска) или 3D ───────────────────────────────
// Режим один — контурный; переключается только кнопками, клики по чертежу вид не меняют.
let viewMode = 'plan';

function renderModeVisibility() {
  const plan = viewMode === 'plan';
  const hideUnused = null; // разделы переключаются ниже по data-state
  // Двери/Полки/Задняя стенка/Столешница настраиваются на доске — в панели им нечего делать.
  window.document.querySelectorAll('.subsection').forEach(sec => {
    const state = sec.querySelector('.section-state')?.dataset.state;
    if (['doors', 'shelves', 'back', 'top'].includes(state)) sec.hidden = true;
    if (state === 'contour') sec.hidden = false;
  });
  const viewer = $('.viewer');
  viewer?.classList.toggle('plan-mode', plan);
  const editorHost = $('#contourEditor');
  if (editorHost) editorHost.hidden = !plan;
  const edgeToggle = $('.edge-toggle');
  if (edgeToggle) edgeToggle.hidden = plan; // «Кромка в 3D» нужна только в 3D
  // Ракурсы камеры («Спереди/Сбоку/Сверху») — инструменты 3D, на плане их не показываем.
  document.querySelectorAll('[data-view]').forEach(b => { b.hidden = plan; b.classList.toggle('active', b.dataset.view === viewMode); });
  const toggle = $('#viewToggle');
  if (toggle) {
    toggle.textContent = plan ? '3D' : '2D';
    toggle.classList.toggle('active', !plan);
    toggle.title = plan ? 'Показать объёмную модель' : 'Вернуться к чертёжной доске';
  }
}

function renderInputs() {
  inputs.forEach(input => {
    const key = input.dataset.param;
    if (key === 'template') input.value = project.template;
    else if (input.type === 'checkbox') input.checked = Boolean(project.parameters[key]);
    else input.value = project.parameters[key] ?? '';
  });
  renderModeVisibility();
}
// Сторона свеса столешницы: «все стороны» или конкретное ребро (ТЗ v9 —
// вместо бессмысленной кнопки «Применить ко всем рёбрам»).
let overhangTarget = 'all';

function syncSkeletonPanel() {
  const section = $('#section-countertop');
  if (!section) return;
  const hasContour = (project.contour?.points ?? []).length >= 3;
  section.hidden = !hasContour;
  if (!hasContour) return;
  // Селектор стороны: список рёбер обновляется на каждом пересчёте, выбор сохраняется.
  const target = $('#countertopOverhangTarget');
  if (target) {
    const list = (project.contour.points ?? []).length >= 3 ? edgesOf(project.contour.points) : [];
    const prev = target.value || 'all';
    target.innerHTML = '<option value="all">Все стороны</option>'
      + list.map(e => `<option value="${e.index}">Ребро ${e.index + 1} · ${Math.round(e.length)} мм</option>`).join('');
    target.value = [...target.options].some(o => o.value === prev) ? prev : 'all';
    overhangTarget = target.value;
  }
  const overhang = $('#countertopOverhang');
  if (overhang && document.activeElement !== overhang) {
    const ct = project.contour.countertop ?? {};
    const common = Math.max(0, Number(ct.overhang ?? 0));
    const own = overhangTarget === 'all' ? common : ct.edgeOverhangs?.[Number(overhangTarget)] ?? ct.edgeOverhangs?.[String(overhangTarget)];
    overhang.value = own === undefined || own === null ? '' : String(Math.max(0, Number(own)));
    overhang.placeholder = overhangTarget === 'all' ? '0' : `Общий: ${common}`;
    overhang.disabled = false;
  }

}
$('#countertopOverhangTarget')?.addEventListener('change', e => { overhangTarget = e.target.value || 'all'; syncSkeletonPanel(); });
$('#countertopOverhang')?.addEventListener('input', e => {
  ensureContour(project);
  project.contour.countertop ??= { overhang: 0, radii: {}, pairs: [] };
  const value = Math.max(0, Number(e.target.value) || 0);
  if (overhangTarget === 'all') {
    project.contour.countertop.overhang = value;
    project.contour.countertop.edgeOverhangs = {}; // «все стороны» — одно значение на всё
  } else {
    project.contour.countertop.edgeOverhangs ??= {};
    project.contour.countertop.edgeOverhangs[Number(overhangTarget)] = value;
  }
  recalculate();
  pushHistory('countertopOverhang');
});

function syncTemplateRule() {
  const template = getTemplate(project.template);
  if (template.status === 'ready') {
    project.parameters.floorGap = template.rules.floorGap;
    if (!Number.isFinite(project.parameters.edgeThickness)) project.parameters.edgeThickness = template.rules.edgeThickness;
  }
}
// Высоты полок и способ установки стенки зависят от уже выбранных значений.
function renderDynamicControls() {
  const count = Number(project.parameters.shelfCount) || 0;
  const host = $('#shelfHeights');
  if (!host) return;
  if (host.children.length !== count) {
    // Высоты не обнуляем: массив разреженный (заданы не все полки), и это нормально.
    if (!Array.isArray(project.parameters.shelfHeights)) project.parameters.shelfHeights = [];
    host.innerHTML = Array.from({ length: count }, (_, i) => `<label class="row-step">Полка ${i + 1}, мм<input type="number" data-shelf-index="${i}" min="1" step="10" placeholder="авто"><span class="stp" data-stp="10"><button type="button" class="stp-btn" data-step="-1" tabindex="-1" aria-label="Меньше">−</button><button type="button" class="stp-btn" data-step="1" tabindex="-1" aria-label="Больше">+</button></span></label>`).join('');
  }
  const placed = (result.assembly?.instances || []).filter(i => i.partId.startsWith('shelf')).sort((a, b) => a.position.y - b.position.y);
  host.querySelectorAll('[data-shelf-index]').forEach(input => {
    if (document.activeElement === input) return;
    const index = Number(input.dataset.shelfIndex);
    const manual = project.parameters.shelfHeights?.[index];
    // Поле — это расстояние от пола до верха полки: ровно то, что понимает движок.
    // Позиция в сборке задана центром детали, поэтому верх = центр + половина толщины.
    // Свою полку ищем по номеру, а не по порядку снизу вверх: закреплённая полка может
    // оказаться выше незаданной, и тогда соседние номера меняются местами.
    const own = placed.find(item => item.shelfIndex === index) ?? placed[index];
    const auto = own ? Math.round(own.position.y + own.size.y / 2) : '';
    input.value = Number.isFinite(manual) ? manual : auto;
    input.classList.toggle('auto', !Number.isFinite(manual));
  });
  renderShelfDepthControls(count);
}

// Блок «Сборка»: способ установки дверей, фасадные панели и задняя стенка. Материал
// диктует доступные способы установки (оргалит — только в нахлёст), недоступные — гасим.
// Вызывается из renderResult напрямую: не зависит от полей высот полок.
function renderAssemblyControls() {
  const p = project.parameters;
  const backOn = (p.backPanel ?? 'none') !== 'none';
  const toggle = $('#backWallToggle');
  const material = $('#backWallMaterial');
  const mount = $('#backWallMount');
  const rearRoles=Object.entries(project.contour?.edgeRoles??{}).filter(([,r])=>r==='back').map(([i])=>Number(i));
  if (toggle) toggle.checked = backOn && (!Array.isArray(project.contour?.backWallEdges) || project.contour.backWallEdges.length>0 || (project.contour.backWallChamfers??[]).length>0);
  if (material) {
    material.value = backOn ? p.backPanel : 'body';
    material.disabled = !backOn;
  }
  if (mount) {
    const panel = BACK_PANELS[backOn ? p.backPanel : 'body'];
    const mounts = panel?.mounts ?? ['overlay'];
    if (!mounts.includes(p.backPanelMount)) p.backPanelMount = mounts[0];
    mount.value = p.backPanelMount;
    mount.disabled = !backOn || mounts.length < 2;
  }
  const backEdges=Object.entries(project.contour?.edgeRoles??{}).filter(([,r])=>r==='back').map(([i])=>Number(i));
  const active=backOn ? (project.contour?.backWallEdges ?? backEdges) : [];
  const row=$('#backWallPriorityRow'),order=$('#backWallPriority');
  if(row)row.hidden=active.length<2;
  if(order){
    const first=(project.contour?.backWallOrder??active).find(i=>active.includes(i)) ?? active[0];
    order.innerHTML=active.map(i=>`<option value="${i}" ${i===first?'selected':''}>Панель ребра ${i+1} накрывает другую</option>`).join('');
  }
  const facade = $('#frontPanelsToggle');
  if (facade) facade.checked = Boolean(project.contour?.frontPanels);
}

for (const [id, apply_] of [
  ['backWallToggle', checked => {
    project.parameters.backPanel = checked ? ($('#backWallMaterial')?.value || 'body') : 'none';
    const rear=Object.entries(project.contour?.edgeRoles??{}).filter(([,r])=>r==='back').map(([i])=>Number(i));
    if(checked && rear.length>1 && !project.contour.backWallEdges?.length){project.contour.backWallEdges=[rear[0]];project.contour.backWallOrder=[rear[0]];}
  }],
  ['backWallMaterial', value => { project.parameters.backPanel = value; project.parameters.backPanelMount = BACK_PANELS[value]?.mounts?.includes(project.parameters.backPanelMount) ? project.parameters.backPanelMount : BACK_PANELS[value]?.mounts?.[0] ?? 'overlay'; }],
  ['backWallMount', value => { project.parameters.backPanelMount = value; }],
  ['backWallPriority', value => { const first=Number(value),active=project.contour.backWallEdges??[];project.contour.backWallOrder=[first,...active.filter(i=>i!==first)]; }],
  ['frontPanelsToggle', checked => { project.contour.frontPanels = checked; }]
]) {
  const node = document.getElementById(id);
  if (!node) continue;
  node.addEventListener(node.type === 'checkbox' ? 'change' : 'change', e => {
    apply_(node.type === 'checkbox' ? e.target.checked : e.target.value);
    recalculate();
    pushHistory(`assembly:${id}`);
  });
}

// Глубина задаётся для каждой полки отдельно: поле «№» выбирает полку, а режим и значение
// относятся к выбранному номеру. Пока полка одна, номер всё равно виден — так понятно,
// что глубина принадлежит полке, а не всему изделию.
let shelfDepthIndex = 0;

function renderShelfDepthControls(count) {
  const depthRow = $('#shelfDepthRow');
  if (!depthRow) return;
  depthRow.hidden = count === 0;
  const indexSelect = $('#shelfDepthIndex');
  if (indexSelect) {
    if (indexSelect.children.length !== count) {
      indexSelect.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}">${i + 1}</option>`).join('');
      // Глубины удалённых полок не должны продолжать влиять на расчёт.
      for (const key of ['shelfDepthModes', 'shelfDepths']) if (Array.isArray(project.parameters[key])) project.parameters[key].length = count;
    }
    if (shelfDepthIndex > count - 1) shelfDepthIndex = Math.max(0, count - 1);
    indexSelect.value = String(shelfDepthIndex);
    indexSelect.disabled = count < 2;
  }
  if (depthRow.hidden) return;
  const modeInput = $('[data-param="shelfDepthMode"]');
  const depthInput = $('[data-param="shelfDepth"]');
  const i = shelfDepthIndex;
  const mode = project.parameters.shelfDepthModes?.[i] ?? project.parameters.shelfDepthMode ?? 'full';
  if (modeInput && document.activeElement !== modeInput) modeInput.value = mode;
  if (depthInput && document.activeElement !== depthInput) {
    // Для долей значение рассчитано движком, для режима «своя» взято из параметров.
    const resolved = mode === 'custom'
      ? (Number.isFinite(Number(project.parameters.shelfDepths?.[i])) ? project.parameters.shelfDepths[i] : project.parameters.shelfDepth)
      : (result.rules?.shelfDepths?.[i] ?? result.rules?.shelfDepth ?? project.parameters.shelfDepth);
    const value = Number(resolved);
    depthInput.value = resolved === null || resolved === undefined || resolved === '' || !Number.isFinite(value) ? '' : Math.round(value);
    depthInput.classList.toggle('auto', mode !== 'custom');
  }
  const valueRow = $('#shelfDepthValueRow');
  if (valueRow) valueRow.hidden = mode !== 'custom';
  const indexLabel = $('.shelf-no');
  if (indexLabel) indexLabel.title = count > 1 ? `Глубина задаётся для полки ${i + 1} из ${count}` : 'Глубина задаётся для каждой полки отдельно';
}
// Смена номера полки переключает редактор на её глубину (раздел скрыт в контурном режиме — поле может отсутствовать).
$('#shelfDepthIndex')?.addEventListener('change', e => {
  shelfDepthIndex = Number(e.target.value) || 0;
  renderShelfDepthControls(Number(project.parameters.shelfCount) || 0);
});

// ── Размеры изделия: W и D для прямоугольного контура ──────────────────
// Когда тумбочка — квадрат/прямоугольник, габариты правят как обычные параметры:
// контур масштабируется по осям (двери и перегородки — вместе со своими рёбрами).
// Для непрямоугольных контуров поля показывают габарит, но гасятся: габарит задаёт контур.
function rectDimsOf(contour) {
  const list = contour?.points ?? [];
  if (list.length !== 4) return null;
  const xs = [...new Set(list.map(p => Math.round(p.x)))], ys = [...new Set(list.map(p => Math.round(p.y)))];
  if (xs.length !== 2 || ys.length !== 2) return null;
  return { w: Math.max(...xs) - Math.min(...xs), d: Math.max(...ys) - Math.min(...ys), minX: Math.min(...xs), minY: Math.min(...ys) };
}
function scaleRectContour(nextW, nextD) {
  const rect = rectDimsOf(project.contour);
  if (!rect || !(nextW > 50) || !(nextD > 50)) return;
  const rx = nextW / rect.w, ry = nextD / rect.d;
  const c = structuredClone(project.contour);
  c.points = c.points.map(p => ({ x: Math.round(rect.minX + (p.x - rect.minX) * rx), y: Math.round(rect.minY + (p.y - rect.minY) * ry) }));
  // Двери и перегородки живут на рёбрах: позиции масштабируются вместе с ребром.
  const edges = c.points.length === 4 ? [{x: c.points[1].x - c.points[0].x, y: c.points[1].y - c.points[0].y}, {x: c.points[2].x - c.points[1].x, y: c.points[2].y - c.points[1].y}, {x: c.points[3].x - c.points[2].x, y: c.points[3].y - c.points[2].y}, {x: c.points[0].x - c.points[3].x, y: c.points[0].y - c.points[3].y}] : [];
  const ratioOf = edgeIndex => Math.abs(edges[edgeIndex]?.x ?? 0) > Math.abs(edges[edgeIndex]?.y ?? 0) ? rx : ry;
  c.doors = (c.doors ?? []).map(d => ({ ...d, start: Math.round(d.start * ratioOf(d.edge)), end: Math.round(d.end * ratioOf(d.edge)) }));
  c.partitions = (c.partitions ?? []).map(q => ({ ...q, offset: Math.round(q.offset * ratioOf(q.edge)) }));
  project.contour = c;
  recalculate();
  pushHistory('rectSize');
}
function renderSizeInputs() {
  const wInput = $('#contourWidth'), dInput = $('#contourDepth');
  if (!wInput || !dInput) return;
  const rect = rectDimsOf(project.contour);
  const b = result.bounds;
  const w = rect?.w ?? b?.width ?? 0, d = rect?.d ?? b?.depth ?? 0;
  if (window.document.activeElement !== wInput) wInput.value = w || '';
  if (window.document.activeElement !== dInput) dInput.value = d || '';
  wInput.disabled = dInput.disabled = !rect;
  wInput.title = dInput.title = rect ? 'Меняет габарит: контур масштабируется по осям' : 'Габарит задаёт контур на доске: масштабирование доступно только для прямоугольника';
}
$('#contourWidth')?.addEventListener('change', e => scaleRectContour(Number(e.target.value), rectDimsOf(project.contour)?.d));
$('#contourDepth')?.addEventListener('change', e => scaleRectContour(rectDimsOf(project.contour)?.w, Number(e.target.value)));

// Свёрнутый раздел должен говорить, что в нём выбрано: иначе непонятно, стоит ли его раскрывать.
function renderSectionStates() {
  const p = project.parameters;
  const set = (key, text) => { const node = $(`[data-state="${key}"]`); if (node) node.textContent = text; };
  // Габарит по горизонтали задаёт контур, поэтому в строке размеров — его границы.
  const b = result.bounds;
  set('size', b ? `${b.width} × ${p.height} × ${b.depth} · T ${p.thickness}` : `H ${p.height} · T ${p.thickness} · контур не начерчен`);
  const doors = Number(p.doors) || 0;
  set('doors', doors === 0 ? 'нет' : `${doors} · ${p.doorMount === 'inset' ? 'вкладные' : 'накладные'}`);
  const shelves = Number(p.shelfCount) || 0;
  set('shelves', shelves === 0 ? 'нет' : `${shelves} · ${p.shelfRemovable ? 'съёмные' : 'стационарные'}`);
  const back = BACK_PANELS[p.backPanel || 'none'] ?? BACK_PANELS.none;
  const backMount = (back.mounts?.length ?? 0) > 1 ? (p.backPanelMount === 'inset' ? 'внутрь' : 'в нахлёст') : '';
  set('back', (back.thickness ?? 0) === 0 ? 'нет'
    : `${back.material} ${back.thickness === 'body' ? p.thickness : back.thickness} мм${backMount ? ' · ' + backMount : ''}`);
  const ct = project.contour?.countertop ?? {};
  const overrides = Object.keys(ct.edgeOverhangs ?? {}).length;
  set('top', overrides ? `общий ${Number(ct.overhang ?? 0)} · по рёбрам: ${overrides}`
    : (Number(ct.overhang ?? 0) > 0 ? `+${Number(ct.overhang)} мм · все стороны` : 'без свесов'));
  set('edge', `${p.edgeThickness} мм`);
  renderSizeInputs();
  // Сводка «Сборка»: как закрыты задняя и фасадная зоны и сколько дверей размечено.
  const doorsOnBoard = project.contour?.doors?.length ?? 0;
  const facadeText = doorsOnBoard ? `${doorsOnBoard} ${pluralRu(doorsOnBoard, 'дверь', 'двери', 'дверей')} · ${p.doorMount === 'inset' ? 'вкладные' : 'накладные'}`
    : project.contour?.frontPanels ? 'панели' : 'открыт';
  set('assembly', `${(back.thickness ?? 0) === 0 ? 'панели нет' : `панель · ${backMount || 'нахлёст'}`} · фасад: ${facadeText}`);
  if (isContourMode()) {
    const n = project.contour.points.length;
    const extras = [project.contour.partitions?.length ? `${project.contour.partitions.length} перегородки` : '',
      project.contour.shelves?.length ? 'полки' : '',
      project.contour.countertop?.radii && Object.keys(project.contour.countertop.radii).length ? 'скругления' : '']
      .filter(Boolean).join(' · ');
    set('contour', n ? `${n} вершин${extras ? ' · ' + extras : ''}` : 'не начерчен');
  } else set('contour', '');
}

// Пока ввод некорректен, спецификацию не очищаем: оператор видит последний годный расчёт
// и сообщение об ошибке, а не пустую таблицу.
let lastGoodResult = null;

function renderResult() {
  if (result.valid) lastGoodResult = result;
  // Пустая доска («Новый», пустой контур) сбрасывает последний годный расчёт:
  // карусель деталей и спецификация не должны хранить заготовки прошлого проекта.
  if (result.empty) lastGoodResult = null;
  const stale = !result.valid && !result.stub && !result.empty && lastGoodResult !== null;
  const shown = result.valid || result.stub || result.empty ? result : lastGoodResult;
  const status = $('#status');
  if (result.empty) {
    status.textContent = '✎ Доска пуста — начертите контур изделия';
    status.classList.remove('error');
  } else {
    status.textContent = result.stub ? `ℹ ${result.templateName}: шаблон в разработке` : (result.valid ? '✓ Расчёт корректен' : '✕ Требуется исправление');
    status.classList.toggle('error', !result.valid && !result.stub);
  }
  $('#modelStatus').textContent = result.empty ? 'Чертёжная доска ждёт контур'
    : model3dFailed ? '3D недоступна — работайте на доске (кнопка «2D»)'
    : (result.stub ? 'Шаблон не реализован' : (result.valid ? 'Модель актуальна' : 'Модель не подтверждена'));
  const overall = result.overall;
  const differs = overall && result.bounds && (overall.width !== result.bounds.width || overall.height !== result.bounds.height || overall.depth !== result.bounds.depth);
  const summaryHtml = result.bounds ? `<div><span>Изделие</span><b>${result.templateName}</b></div><div><span>Фактический габарит</span><b>${overall ? `${overall.width} × ${overall.height} × ${overall.depth} мм` : '—'}</b></div>` + (differs ? `<div><span>Задано W × H × D</span><b>${result.bounds.width} × ${result.bounds.height} × ${result.bounds.depth} мм</b></div>` : '') + (result.rules ? `<div><span>Нижний зазор</span><b>${result.rules.floorGap} мм · правило ${result.rules.floorGapRule ?? 'R-001'}</b></div><div><span>Высота корпуса</span><b>${result.bodyHeight} мм</b></div>` : '') + `<div><span>Деталей</span><b>${result.parts.length}</b></div>` : '';
  $('#summary').innerHTML = summaryHtml;
  const reportSummary = $('#reportSummary');
  if (reportSummary) reportSummary.innerHTML = summaryHtml;
  const warningsHtml = (result.warnings.length ? result.warnings.map(w => `<div class="${w.level}">${w.message}</div>`).join('') : `<span class="quiet">${result.empty ? 'Пока тихо: начертите контур и добавьте фасады.' : 'Нет предупреждений.'}</span>`)
    + (stale ? '<div class="warning">Ниже показан последний корректный расчёт — размеры не обновятся, пока ошибка не исправлена.</div>' : '');
  $('#warnings').innerHTML = warningsHtml;
  // Текст ошибок временно в шапке; подробности остаются в отчёте, счётчик — в статусе.
  const actionable = result.warnings.filter(w => w.level !== 'info');
  notifyHeader('calculation',actionable.map(w=>w.message).join(' · '),actionable.some(w=>w.level==='error')?'error':'warning');
  const warnCount = actionable.length;
  if (warnCount && !result.empty) {
    status.textContent += ` · предупреждений: ${warnCount}`;
    status.classList.add('has-warnings');
  } else status.classList.remove('has-warnings');
  const inlineWarnings = $('#inlineWarnings');
  renderNotificationDetails();
  // В расчёте показываем только то, что действительно применено к этому изделию: правила
  // несуществующих узлов движок не пишет, а «ручная кромка» без правок — просто не применена.
  $('#trace').innerHTML = result.trace.filter(t => t.applied !== false)
    .map(t => `<div class="trace-item"><b>${TRACE_LABELS[t.target] || t.target}</b><code>${t.id}</code><code>${t.formula}</code><span>${t.explanation}</span></div>`).join('');
  $('#parts').classList.toggle('stale', stale);
  $('#parts').innerHTML = (shown?.parts || []).map(p => {
    const manual = (p.edges || []).some(e => e.overridden);
    // Материал, который не кромится (оргалит), не даёт править кромку: правило материала.
    const boxes = (p.edges || []).map(e => `<label class="edge-check${e.overridden ? ' manual' : ''}${p.bandable === false ? ' disabled' : ''}" title="${e.reason.replaceAll('"', '&quot;')}"><input type="checkbox" data-edge-part="${p.id}" data-edge-side="${e.side}"${e.banded ? ' checked' : ''}${p.bandable === false ? ' disabled' : ''}>${EDGE_LABELS[e.side] || e.side}</label>`).join('');
    const reset = manual ? `<button type="button" class="edge-reset" data-edge-reset="${p.id}" title="Вернуть значения, рассчитанные по правилу R-007">↺ расчёт</button>` : '';
    const dims = manual ? `<span class="dims-changed" title="Размер изменён ручным переопределением кромки">${p.length} × ${p.width}</span>` : `${p.length} × ${p.width}`;
    return `<tr${manual ? ' class="has-override"' : ''}><td>${p.name}</td><td>${p.quantity}</td><td>${dims}</td><td>${p.thickness}</td><td>${p.material}</td><td><div class="edge-box">${boxes}${reset}</div></td><td>${p.trace.join(', ')}</td></tr>`;
  }).join('');
  $('#ruleVersion').textContent = `Правила ${result.rulesVersion} · схема ${result.schemaVersion}`;
  $('#projectVersion').textContent = `rules ${result.rulesVersion}`;
  $('#hardware').innerHTML = (shown?.hardware || []).map(h => `<tr><td>${h.name}</td><td>${h.quantity} шт</td><td>${h.note}</td></tr>`).join('');
  document.querySelector('#hardwareSection').hidden = !(shown?.hardware || []).length;
  renderPartsDrawing(shown || result);
  syncSkeletonPanel();
  renderDynamicControls();
  renderSectionStates();
  renderAssemblyControls();
  if (viewMode === 'plan') {
    // На доске — только чертёж; 3D достроится при переключении (модель всегда актуальна).
    $('#modelStatus').textContent = result.empty ? 'Чертёжная доска ждёт контур'
      : result.valid ? 'План · модель актуальна' : 'План · модель не подтверждена';
  }
  contourEditor?.render();
  contourEditor?.renderPanel();
}
function recalculate() {
  syncTemplateRule();
  result = canCalculate() ? calculate(project) : { valid:false, warnings:[{level:'error',message:'Расчёт заблокирован лицензией.'}], parts:[], trace:[], rulesVersion:'', schemaVersion:'' };
  // Выбранная деталь считается по экземпляру: убрали полку — снимаем и увеличенный чертёж.
  if (!(result.assembly?.instances ?? []).some(i => i.id === selectedInstanceId)) selectedInstanceId = null;
  renderResult();
  if (viewMode !== 'plan') renderModel(result);
}
function readInputs(event) {
  // Ручной ввод глубины полки сам переводит режим в «своя»: пресеты остаются пресетами.
  if (event?.target?.dataset?.param === 'shelfDepth') {
    project.parameters.shelfDepthModes ??= [];
    project.parameters.shelfDepthModes[shelfDepthIndex] = 'custom';
    const modeSelect = $('[data-param="shelfDepthMode"]');
    if (modeSelect) modeSelect.value = 'custom';
  }
  inputs.forEach(input => {
    const key = input.dataset.param;
    if (key === 'template') return;
    if (input.type === 'checkbox') project.parameters[key] = input.checked;
    // Пустая «своя» глубина — это «значение не задано», а не ноль: ошибку не показываем.
    else if (key === 'shelfDepth') {
      project.parameters.shelfDepths ??= [];
      project.parameters.shelfDepths[shelfDepthIndex] = input.value === '' ? null : Number(input.value);
    }
    else if (key === 'shelfDepthMode') {
      project.parameters.shelfDepthModes ??= [];
      project.parameters.shelfDepthModes[shelfDepthIndex] = input.value;
    }
    else if (input.tagName === 'SELECT') {
      const value = input.value;
      project.parameters[key] = value === 'true' ? true : value === 'false' ? false : (value !== '' && Number.isFinite(Number(value)) ? Number(value) : value);
    }
    else project.parameters[key] = Number(input.value);
  });
  recalculate();
}
for (const input of inputs) input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', event => {
  readInputs(event);
  pushHistory(`param:${event.target?.dataset?.param ?? ''}`);
});
$('[data-param="template"]').addEventListener('change', e => { project.template = e.target.value; project.name = `Новая ${getTemplate(project.template).name.toLowerCase()}`; recalculate(); pushHistory('template'); });
$('#parts').addEventListener('change', e => {
  const input = e.target.closest('input[data-edge-side]');
  if (!input) return;
  project.edgeOverrides ??= {};
  (project.edgeOverrides[input.dataset.edgePart] ??= {})[input.dataset.edgeSide] = input.checked;
  recalculate();
  pushHistory('edgeOverride');
});
$('#parts').addEventListener('click', e => {
  const button = e.target.closest('[data-edge-reset]');
  if (!button) return;
  delete project.edgeOverrides?.[button.dataset.edgeReset];
  recalculate();
  pushHistory('edgeReset');
});
// Полки задаются на доске, поэтому поля высот в панели может не быть.
$('#shelfHeights')?.addEventListener('input', e => {
  const input = e.target.closest('[data-shelf-index]');
  if (!input) return;
  project.parameters.shelfHeights ??= [];
  const value = Number(input.value);
  if (input.value === '' || !Number.isFinite(value)) delete project.parameters.shelfHeights[Number(input.dataset.shelfIndex)];
  else project.parameters.shelfHeights[Number(input.dataset.shelfIndex)] = value;
  recalculate();
  pushHistory('shelfHeight');
});
// Степперы ± у ВСЕХ числовых полей слева: клик — один шаг, удержание — автоповтор
// (как у высоты полки). Панель доски (#contourPanel) обслуживает сам редактор.
(function bindSteppers() {
  const applyStep = (wrap, btn) => {
    const input = wrap?.parentElement?.querySelector('input[type=number]') ?? wrap?.previousElementSibling;
    if (!input || input.type !== 'number') return false;
    const step = Number(wrap.dataset.stp) || Number(input.step) || 1;
    const dir = Number(btn.dataset.step);
    const cur = Number(input.value);
    let v = (Number.isFinite(cur) ? cur : 0) + dir * step;
    if (input.min !== '' && Number.isFinite(Number(input.min))) v = Math.max(Number(input.min), v);
    if (input.max !== '' && Number.isFinite(Number(input.max)) && input.max) v = Math.min(Number(input.max), v);
    input.value = String(Math.round(v * 100) / 100);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    return true;
  };
  document.addEventListener('pointerdown', e => {
    const btn = e.target.closest?.('.stp-btn');
    if (!btn || e.button !== 0) return;
    if (e.target.closest('#contourPanel')) return; // у панели доски свой обработчик
    const wrap = btn.closest('.stp');
    if (!applyStep(wrap, btn)) return;
    e.preventDefault();
    let repeat = null;
    const timer = setTimeout(() => { repeat = setInterval(() => applyStep(wrap, btn), 80); }, 420);
    const stop = () => { clearTimeout(timer); if (repeat) clearInterval(repeat); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });
})();
const HINTS_KEY = 'parametrix:hideHints';
// ── Автосохранение и история (отмена/повтор) ─────────────────────────────
// Проект живёт в localStorage: перезагрузка страницы не теряет работу. Каждое
// осознанное изменение попадает в историю: Ctrl+Z / Ctrl+Y (или кнопки в шапке)
// ходят по шагам вперёд-назад. Быстрый набор в одном поле склеивается в один шаг.
const STORE_KEY = 'parametrix:autosave:v1';
const HISTORY_KEY = 'parametrix:history:v1';
const HISTORY_LIMIT = 100;
const HISTORY_PERSIST_LIMIT = 50; // в localStorage — короткая лента: место в браузере ограничено
let history = [], historyIndex = -1, lastHistoryTag = null, lastHistoryTime = 0, persistTimer = null;
const snapshotOf = () => JSON.stringify(project);
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      window.localStorage.setItem(STORE_KEY, snapshotOf());
      // Журнал отката живёт вместе с проектом: перезагрузка вкладки не стирает шаги
      // (Ctrl+Z работает и после перезагрузки).
      const start = Math.max(0, Math.min(historyIndex, history.length - HISTORY_PERSIST_LIMIT));
      const tail = history.slice(start, start + HISTORY_PERSIST_LIMIT);
      const idx = Math.max(0, historyIndex - start);
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify({ v: 1, index: idx, items: tail }));
    } catch { /* приватный режим */ }
  }, 250);
}
function restoreHistory() {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!Array.isArray(data?.items) || !data.items.length) return false;
    const idx = Number(data.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= data.items.length) return false;
    if (data.items[idx] !== snapshotOf()) return false; // журнал от другого снимка не применяем
    if (!data.items.every(item => { try { return !!JSON.parse(item)?.parameters; } catch { return false; } })) return false;
    history = data.items;
    historyIndex = idx;
    return true;
  } catch { return false; }
}
function pushHistory(tag = 'change') {
  const snap = snapshotOf();
  if (history[historyIndex] === snap) return;
  const now = Date.now();
  if (tag !== 'board' && tag === lastHistoryTag && now - lastHistoryTime < 700 && historyIndex > 0 && historyIndex === history.length - 1) {
    history[historyIndex] = snap;  // набор в одном поле — один шаг
  } else {
    history = history.slice(0, historyIndex + 1);
    history.push(snap);
    if (history.length > HISTORY_LIMIT) history.shift();
    historyIndex = history.length - 1;
  }
  lastHistoryTag = tag;
  lastHistoryTime = now;
  updateUndoButtons();
  persist();
}
function resetHistory() {
  history = [snapshotOf()];
  historyIndex = 0;
  lastHistoryTag = null;
  updateUndoButtons();
  persist();
}
function applySnapshot(snap) {
  try {
    const data = JSON.parse(snap);
    if (!data?.parameters) return false;
    project = data;
    ensureContour(project);
    selectedInstanceId = null;
    renderInputs();
    recalculate();
    return true;
  } catch { return false; }
}
function undo() {
  if (historyIndex <= 0) return;
  historyIndex -= 1;
  if (applySnapshot(history[historyIndex])) { lastHistoryTag = null; updateUndoButtons(); persist(); }
  else historyIndex += 1;
}
function redo() {
  if (historyIndex >= history.length - 1) return;
  historyIndex += 1;
  if (applySnapshot(history[historyIndex])) { lastHistoryTag = null; updateUndoButtons(); persist(); }
  else historyIndex -= 1;
}
function updateUndoButtons() {
  const u = $('#undoBtn'), r = $('#redoBtn');
  if (u) u.disabled = historyIndex <= 0;
  if (r) r.disabled = historyIndex >= history.length - 1;
}
document.addEventListener('keydown', e => {
  const tag = (e.target?.tagName ?? '').toLowerCase();
  if (['input', 'select', 'textarea'].includes(tag)) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); redo(); }
});
$('#undoBtn')?.addEventListener('click', undo);
$('#redoBtn')?.addEventListener('click', redo);

function applyHintsPreference(hidden) {
  document.body.classList.toggle('hide-hints', hidden);
  try { window.localStorage.setItem(HINTS_KEY, hidden ? '1' : '0'); } catch { /* приватный режим */ }
}
$('#hideHints').addEventListener('change', e => applyHintsPreference(e.target.checked));
try {
  if (window.localStorage.getItem(HINTS_KEY) === '1') { $('#hideHints').checked = true; applyHintsPreference(true); }
} catch { /* приватный режим */ }
$('#newProject').addEventListener('click', () => { project = emptyBoardProject(project.template); selectedInstanceId = null; renderInputs(); recalculate(); resetHistory(); contourEditor?.fit(); });
// Файл проекта = параметры (источник правды) + производный снимок раскроя, чтобы по файлу
// было видно готовое изделие без запуска расчёта. При загрузке снимок игнорируется.
function projectPayload() {
  const specification = (result.parts || []).map(p => ({
    id: p.id, name: p.name, quantity: p.quantity,
    length: p.length, width: p.width, thickness: p.thickness, material: p.material,
    edge: p.edge, overridden: p.edges.some(e => e.overridden), rules: p.trace
  }));
  return { ...project, snapshot: {
    generatedAt: new Date().toISOString(), rulesVersion: result.rulesVersion,
    valid: result.valid === true, overall: result.overall || null, specification
  } };
}
// Чтение файла проекта: File.text() есть не везде (старые движки/тестовое окружение),
// поэтому подстраховываемся FileReader-ом.
function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  const FR = (typeof FileReader !== 'undefined' && FileReader) || (typeof window !== 'undefined' && window.FileReader);
  return new Promise((resolve, reject) => {
    const reader = new FR();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать файл'));
    reader.readAsText(file);
  });
}
$('#saveProject').addEventListener('click', () => { const blob = new Blob([JSON.stringify(projectPayload(),null,2)], {type:'application/json'}); const a = Object.assign(document.createElement('a'), {href:URL.createObjectURL(blob),download:`${project.name.replace(/[^\p{L}\p{N}_-]+/gu,'_')}.json`}); a.click(); URL.revokeObjectURL(a.href); });
$('#loadProject').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async e => { const file=e.target.files[0]; if(!file)return; try { const loaded=JSON.parse(await readFileText(file)); if(!loaded.parameters || !PRODUCT_TEMPLATES[loaded.template]) throw new Error('Неподдерживаемый формат проекта'); project={...DEFAULT_PROJECT,...loaded,parameters:{...DEFAULT_PROJECT.parameters,...loaded.parameters},edgeOverrides:{...(loaded.edgeOverrides||{})}};
    if (!Number.isFinite(project.parameters.shelfCount)) project.parameters.shelfCount = project.parameters.shelf ? 1 : 0;
    // Проекты без контура (старые прямоугольные) превращаются в прямоугольный контур.
    ensureContour(project);
    delete project.parameters.shelf; delete project.snapshot; renderInputs(); recalculate(); resetHistory(); contourEditor?.fit(); } catch(error) { alert(`Не удалось открыть проект: ${error.message}`); } e.target.value=''; });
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
  // Карточка — на каждую деталь изделия, а не на позицию спецификации: две одинаковые полки
  // это «Полка 1» и «Полка 2». Порядок карточек повторяет порядок спецификации.
  const instances = r.assembly?.instances ?? [];
  const cards = [];
  for (const part of r.parts) {
    const own = instances.filter(item => item.partId === part.id)
      .sort((a, b) => (a.occurrence ?? 0) - (b.occurrence ?? 0));
    const count = own.length || Number(part.quantity) || 1;
    for (let n = 0; n < count; n++) cards.push({ part, instance: own[n], number: n + 1, count });
  }
  const selected = cards.find(card => card.instance && card.instance.id === selectedInstanceId);
  host.classList.toggle('has-selection', Boolean(selected));
  viewer?.classList.toggle('has-part-selection', Boolean(selected));
  const cardHtml = ({ part: p, instance, number, count }, large) => {
    // Карусель — компактная: рисунки вдвое мельче, шрифты подписей не трогаем.
    const rw=large?800:120, rh=large?480:54;
    const title = instance?.shelfNumber?`Полка ${instance.shelfNumber}`:count > 1 ? `${p.name} ${number}` : p.name;
    const marked = !large && instance && instance.id === selectedInstanceId ? ' selected' : '';
    // Запилы торцов под скосами (RC-006) — подписываются в развёрнутой карточке.
    const bevels = (p.edges ?? []).filter(e => e.cutAngle);
    const bevelHtml = large && bevels.length ? `<div class="part-rules">Запилы торцов: ${bevels.map(e => `${EDGE_LABELS[e.side] || e.side} — ${e.cutAngle}°`).join(', ')}</div>` : '';
    // Полигональная деталь (дно/столешница/цоколь): рисуем чистовой контур пластью вверх.
    // Деталь серая, как остальные; кромка — коричневым римом по окромлённому периметру
    // (между чистовым контуром и контуром заготовки = чистовой минус толщина кромки).
    if (p.polygon) {
      const pts = p.polygon.map(pt => ({ x: pt.x, y: pt.z }));
      const xs = pts.map(pt => pt.x), ys = pts.map(pt => pt.y);
      const minX = Math.min(...xs), minY = Math.min(...ys);
      const w = Math.max(...xs) - minX || 1, h = Math.max(...ys) - minY || 1;
      const maxPolyW = large ? 660 : 92, maxPolyH = large ? 340 : 26;
      const scale = Math.min(maxPolyW / w, maxPolyH / h);
      const ox = (rw - w * scale) / 2 - minX * scale, oy = (rh - h * scale) / 2 - minY * scale;
      const toXY = pt => `${(ox + pt.x * scale).toFixed(1)},${(oy + pt.y * scale).toFixed(1)}`;
      const edgeText = p.edgeSummary ? `Кромка ${p.edgeSummary}` : 'Без кромки';
      const per = (p.edges ?? []).find(r => r.side === 'perimeter');
      // Только одна деталь: серая пласть + коричневые полосы по видимым торцам.
      // Полосы обрезаются контуром, поэтому не увеличивают геометрию рисунка.
      const clipId = `clip-${p.id}-${large ? 'large' : (instance?.id ?? 'small')}`;
      const bandWidth = large ? 7 : 2;
      const bands = per?.banded ? pts.map((A,i) => {
        if (per.segments?.[i]?.banded === false) return '';
        const B = pts[(i+1)%pts.length];
        return `<path class="part-band" d="M${toXY(A)} L${toXY(B)}" stroke="#b08968" stroke-width="${bandWidth*2}" fill="none"/>`;
      }).join('') : '';
      return `<button class="part-card${large?' expanded':''}${marked}" data-instance-id="${instance?.id ?? ''}" data-part-id="${p.id}" type="button" aria-pressed="${large}"><svg viewBox="0 0 ${rw} ${rh}" preserveAspectRatio="xMidYMid meet" aria-label="${p.name}"><defs><clipPath id="${clipId}"><polygon points="${pts.map(toXY).join(' ')}"/></clipPath></defs><polygon points="${pts.map(toXY).join(' ')}" fill="#e1e4e7" stroke="#6e757d" stroke-width="1"/><g clip-path="url(#${clipId})">${bands}</g><text x="${rw/2}" y="${Math.max(14,(rh - h*scale)/2 - 6)}" text-anchor="middle" class="drawing-dim">${p.length} × ${p.width} мм</text></svg><div class="part-name">${title}</div>${large?`<div class="part-size">${p.length} × ${p.width} × ${p.thickness} мм · полигональная</div>`:''}<div class="part-edge">${edgeText}</div>${large?'<div class="part-rules">Серая пласть — выбранная деталь. Коричневые полосы — кромка видимых торцов. Компенсация раскроя учтена только на окромлённых участках.</div>':''}</button>`;
    }
    // Чертим деталь так, как она стоит в изделии: если среди её осей есть высота, она идёт
    // по вертикали (боковина стоит, а не лежит на боку), иначе по горизонтали — ширина,
    // а по вертикали — глубина: пласть смотрим сверху.
    const dimOf = axis => axis === p.lengthAxis ? p.length : axis === p.widthAxis ? p.width : p.thickness;
    const verticalAxis = p.lengthAxis === 'y' || p.widthAxis === 'y' ? 'y' : p.widthAxis;
    const horizontalAxis = verticalAxis === p.lengthAxis ? p.widthAxis : p.lengthAxis;
    const ratio=Math.max(.08,Math.min(1.5,(Number(dimOf(verticalAxis))||1)/(Number(dimOf(horizontalAxis))||1)));
    const maxRectW=large?660:92, maxRectH=large?340:26;
    const rectW=Math.min(maxRectW,maxRectH/ratio);
    const rectH=rectW*ratio;
    const x=(rw-rectW)/2,y=(rh-rectH)/2;
    const sides = p.edge ?? [];
    const sideCount = sides.length;
    const sideWord = pluralRu(sideCount, 'сторона', 'стороны', 'сторон');
    const edge = sideCount ? `Кромка: ${sideCount} ${sideWord}` : 'Без кромки';
    // В развёрнутом чертеже подписываем всё, что применено к детали: размер, стороны кромки
    // и правила, по которым деталь посчитана.
    const edgeFull = sideCount
      ? `Кромка: ${sideCount} ${sideWord} (${sides.map(side => EDGE_LABELS[side] || side).join(', ')})`
      : 'Кромка не нужна: торцы закрыты смежными деталями';
    const ruleCount = p.trace?.length ?? 0;
    const rules = ruleCount ? `${ruleCount} ${pluralRu(ruleCount, 'правило', 'правила', 'правил')}: ${p.trace.join(', ')}` : '';
    // Кромку рисуем полосой на той грани контура, которая окромлена: по осям детали видно,
    // какая сторона куда выходит. Полоса лежит внутри детали — так же, как в объёмной модели.
    const bandSize = large ? 10 : 3;
    const bands = (p.edges ?? []).filter(item => sides.includes(item.side)).map(item => {
      // Знак стороны: числовые направления («+x»/«−x») читаются по префиксу, именованные —
      // по словарю (лево/зад/низ — в минус). Без словаря обе полосы оказываются на одной грани.
      const negative = item.direction.startsWith('-') || ['left', 'back', 'bottom'].includes(item.direction);
      const border = item.axis === horizontalAxis ? (negative ? 'left' : 'right')
        // По вертикали ось Y переворачиваем: в модели +Y — это вверх, а в рисунке вверх — меньшая y.
        : item.axis === verticalAxis ? ((item.axis === 'y' ? !negative : negative) ? 'top' : 'bottom')
        : null;
      if (!border) return '';
      const geometry = {
        left: { x, y, width: bandSize, height: rectH },
        right: { x: x + rectW - bandSize, y, width: bandSize, height: rectH },
        top: { x, y, width: rectW, height: bandSize },
        bottom: { x, y: y + rectH - bandSize, width: rectW, height: bandSize }
      }[border];
      const label = EDGE_LABELS[item.side] || item.side;
      return `<rect class="part-band" data-edge-side="${item.side}" x="${geometry.x}" y="${geometry.y}" width="${geometry.width}" height="${geometry.height}" fill="#b08968"><title>Кромка: ${label}</title></rect>`;
    }).join('');
    return `<button class="part-card${large?' expanded':''}${marked}" data-instance-id="${instance?.id ?? ''}" data-part-id="${p.id}" type="button" aria-pressed="${large}"><svg viewBox="0 0 ${rw} ${rh}" preserveAspectRatio="xMidYMid meet" aria-label="${p.name}"><rect x="${x}" y="${y}" width="${rectW}" height="${rectH}" rx="3" fill="#e1e4e7" stroke="#6e757d" stroke-width="${large?2:1}"/>${bands}<text x="${rw/2}" y="${Math.max(18,y-12)}" text-anchor="middle" class="drawing-dim">${p.length} × ${p.width} мм</text></svg><div class="part-name">${title}</div>${large?`<div class="part-size">${p.length} × ${p.width} × ${p.thickness} мм</div>`:''}<div class="part-edge">${large?edgeFull:edge}</div>${bevelHtml}${large&&rules?`<div class="part-rules">${rules}</div>`:''}</button>`;
  };
  // Развёрнутый чертёж занимает место, освободившееся после объёмной модели. Лента при этом
  // остаётся прежней и в том же порядке: выбранная деталь из неё не уходит, а только помечается,
  // иначе карточки сдвигаются и под курсором оказывается соседняя деталь.
  host.innerHTML = selected
    ? `<div class="part-detail">${cardHtml(selected, true)}</div><div class="parts-strip">${cards.map(card => cardHtml(card, false)).join('')}</div>`
    : cards.map(card => cardHtml(card, false)).join('');
  host.querySelectorAll('[data-instance-id]').forEach(node => node.addEventListener('click', () => {
    const id = node.dataset.instanceId;
    selectedInstanceId = selectedInstanceId === id ? null : id;
    renderPartsDrawing(result);
  }));
}

// Карусель в одну строку: колесо мыши листает её горизонтально (обычное вертикальное
// колесо не двигает ленту, потому что прокручивать по вертикали нечего).
$('#partsDrawing')?.addEventListener('wheel', e => {
  const strip = e.target.closest('.parts-drawing, .parts-strip');
  if (!strip || !e.deltaY) return;
  const canScroll = strip.scrollWidth > strip.clientWidth + 2;
  if (!canScroll) return;
  e.preventDefault();
  strip.scrollLeft += e.deltaY;
}, { passive: false });

const canvas=$('#canvas');
let orbit={theta:VIEW_PRESETS.iso.theta,phi:VIEW_PRESETS.iso.phi,scale:1};
let showEdgeBand=true;
let model3dFailed=false;
let threeState='idle'; // idle | loading | ready | failed
let frame={target:{x:0,y:0,z:0},radius:1,distance:3};
let materials=null;

function applyCamera(){
  const shot=cameraPosition(viewMode,frame,{theta:orbit.theta,phi:orbit.phi,scale:orbit.scale,fov:camera.fov,aspect:camera.aspect});
  camera.position.set(shot.position.x,shot.position.y,shot.position.z);
  camera.lookAt(shot.target.x,shot.target.y,shot.target.z);
}
// Переключение вида: только кнопками. «plan» — чертёжная доска, остальное — 3D-камеры.
// Переключение вида всегда чистит выбор детали: иначе развёрнутый чертёж
// продолжает занимать холст и 3D (или доску) не видно — выглядит как поломка.
function setView(mode){
  const isPlan = mode === 'plan';
  const preset = isPlan ? null : (VIEW_PRESETS[mode] || VIEW_PRESETS.iso);
  viewMode = isPlan ? 'plan' : (VIEW_PRESETS[mode] ? mode : 'iso');
  if (selectedInstanceId !== null) { selectedInstanceId = null; renderPartsDrawing(result); }
  if (preset) orbit={theta:preset.theta,phi:preset.phi,scale:1};
  renderModeVisibility();
  if (viewMode === 'plan') {
    contourEditor?.render();
    return;
  }
  $('#modelStatus').textContent = result.empty ? 'Чертёжная доска ждёт контур'
    : result.valid ? 'Модель актуальна' : 'Модель не подтверждена';
  ensure3D();
  if (camera) { applyCamera(); resize(); renderModel(result); }
}
function resize(){
  if(!renderer||!canvas)return;
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if(!w||!h)return;
  renderer.setSize(w,h,false);
  camera.aspect=w/h;
  camera.updateProjectionMatrix();
  applyCamera();
}

function disposeGroup(){
  for(const child of [...group.children]){child.geometry?.dispose();group.remove(child);}
}
// Панель — бокс, возможно повёрнутый вокруг вертикали (панели контура стоят вдоль рёбер).
function addBox(size,position,material,rotationY=0){
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(size.x,size.y,size.z),material);
  mesh.position.set(position.x,position.y,position.z);
  mesh.rotation.y=rotationY;
  group.add(mesh);
  const lines=new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),materials.line);
  lines.position.copy(mesh.position);
  lines.rotation.copy(mesh.rotation);
  group.add(lines);
  return mesh;
}
// Полигональная деталь (дно/столешница): контур с дугами выдавливается на толщину.
// Контур лежит в плоскости XZ (точки уже в координатах сборки), поэтому фигуру строим
// в осях (x, −z) и кладём поворотом вокруг X.
function addPolygon(item,material){
  const t=item.size.y;
  const shape=new THREE.Shape(item.polygon.map(pt=>new THREE.Vector2(pt.x-item.position.x,-(pt.z-item.position.z))));
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:t,bevelEnabled:false});
  const mesh=new THREE.Mesh(geometry,material);
  mesh.rotation.x=-Math.PI/2;
  mesh.position.set(item.position.x,item.position.y-t/2,item.position.z);
  group.add(mesh);
  const lines=new THREE.LineSegments(new THREE.EdgesGeometry(geometry),materials.line);
  lines.rotation.copy(mesh.rotation);
  lines.position.copy(mesh.position);
  group.add(lines);
  return mesh;
}
// Дуга открывания двери — тонкая линия, видна в виде «Сверху».
function addDoorMark(item){
  const geometry=new THREE.BufferGeometry().setFromPoints(item.points.map(pt=>new THREE.Vector3(pt.x,pt.y,pt.z)));
  group.add(new THREE.Line(geometry,materials.doorMark));
}
function renderModel(r){
  if(!group||!camera)return;
  disposeGroup();
  // Пустая доска или ошибка расчёта: сцена пустая, рамка — нейтральная (без NaN).
  if (!r?.valid || !(r.assembly?.instances ?? []).length) {
    frame={target:{x:0,y:0,z:0},radius:400};
    applyCamera();
    resize();
    return;
  }
  const scene=buildScene(r,{showEdgeBand,showDoorMarks:true});
  frame=scene.frame;
  for(const item of scene.items){
    if(item.polygon)addPolygon(item,item.kind==='edge'?materials.edge:materials.panel);
    else if(item.kind==='doorMark')addDoorMark(item);
    else addBox(item.size,item.position,item.kind==='edge'?materials.edge:materials.panel,item.rotationY??0);
  }
  applyCamera();
  resize();
}

function bindOrbit(){
  let dragging=false,lastX=0,lastY=0;
  canvas.addEventListener('pointerdown',e=>{dragging=true;lastX=e.clientX;lastY=e.clientY;canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener('pointerup',e=>{dragging=false;canvas.releasePointerCapture?.(e.pointerId);});
  canvas.addEventListener('pointercancel',()=>{dragging=false;});
  canvas.addEventListener('pointermove',e=>{
    if(!dragging||!camera)return;
    orbit.theta-=(e.clientX-lastX)*0.008;
    orbit.phi=Math.min(Math.PI-0.02,Math.max(0.02,orbit.phi-(e.clientY-lastY)*0.008));
    lastX=e.clientX;lastY=e.clientY;
    viewMode='';
    document.querySelectorAll('[data-view]').forEach(b=>b.classList.remove('active'));
    applyCamera();
  });
  canvas.addEventListener('wheel',e=>{
    if(!camera)return;
    e.preventDefault();
    orbit.scale=Math.min(4,Math.max(0.35,orbit.scale*(e.deltaY>0?1.1:0.9)));
    applyCamera();
  },{passive:false});
}
function fail3D(label, error, reason) {
  model3dFailed = true;
  const hint = reason || 'этот браузер не смог запустить 3D';
  $('#modelStatus').textContent = `3D недоступна (${hint}) — вернитесь на доску кнопкой «2D»`;
  // Видимая подсказка на месте холста: молча пропавший 3D выглядит как поломка приложения.
  const note = document.createElement('div');
  note.className = 'canvas-note';
  note.innerHTML = `<b>3D недоступна: ${hint}.</b><span>Чертёжная доска продолжает работать. Если библиотека не найдена — выполните <code>npm install</code> в папке проекта и перезапустите сервер.</span>`;
  $('#canvas')?.replaceChildren(note);
  console.error(label, error);
}
// WebGL поднимается лениво — при первом включении 3D, а не при старте страницы.
function ensure3D(){
  if (threeState==='ready'||threeState==='loading') return;
  threeState='loading';
  import('./vendor/three.module.js').then(module=>{
    try{
      THREE=module;
      scene=new THREE.Scene();
      scene.background=new THREE.Color(0xfafbfc);
      camera=new THREE.PerspectiveCamera(35,1,1,20000);
      renderer=new THREE.WebGLRenderer({antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio,2));
      $('#canvas')?.replaceChildren(); // убрать подсказку «3D недоступна», если показывалась
      canvas.appendChild(renderer.domElement);
      scene.add(new THREE.HemisphereLight(0xffffff,0x7d8791,2));
      const directional=new THREE.DirectionalLight(0xffffff,1.1);
      directional.position.set(0.6,1,0.8);
      scene.add(directional);
      materials={
        panel:new THREE.MeshStandardMaterial({color:0xd7dadd,roughness:.85}),
        // Тёмно-коричневая кромка: светлая сливалась с панелями, её не было видно.
        edge:new THREE.MeshStandardMaterial({color:0x8a5a2b,roughness:.6,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}),
        line:new THREE.LineBasicMaterial({color:0x6e757d}),
        doorMark:new THREE.LineBasicMaterial({color:0x9a6a43})
      };
      group=new THREE.Group();
      scene.add(group);
      bindOrbit();
      new ResizeObserver(resize).observe(canvas);
      window.addEventListener('resize',resize);
      threeState='ready';
      renderModel(result);
      animate();
    }catch(error){
      threeState='failed';
      fail3D('Parametrix 3D initialization failed:',error);
    }
  }).catch(error=>{
    threeState='failed';
    // 404 или сбой сети: чаще всего проект запущен без node_modules и без поставляемой копии.
    fail3D('Parametrix 3D module failed to load:', error, String(error?.message || '').includes('404') || String(error).includes('Failed to fetch') ? 'файл /vendor/three.module.js не найден' : 'не удалось загрузить библиотеку three.js');
  });
}
function animate(){if(!renderer||!scene||!camera)return;requestAnimationFrame(animate);renderer.render(scene,camera);}
// Служебный элемент хостинга id="nl-badge-frame" появляется один раз при старте страницы:
// убираем его сразу, если он уже в разметке, иначе дожидаемся первого появления наблюдателем.
(function removeBadgeFrame() {
  const ID = 'nl-badge-frame';
  const drop = () => {
    const node = window.document.getElementById(ID);
    if (!node) return false;
    node.remove();
    return true;
  };
  if (drop()) return;
  // Одноразовый наблюдатель: дожидается первого появления элемента, убирает его и отключается.
  const observer = new MutationObserver(() => { if (drop()) observer.disconnect(); });
  observer.observe(window.document.documentElement || window.document.body, { childList: true, subtree: true });
})();

contourEditor = createContourEditor({
  host: $('#contourEditor'),
  panelHost: $('#contourPanel'),
  getContour: () => project.contour,
  onError: message=>notifyHeader('editor',message),
  getPlanModel: c => calculate({...project,contour:c}),
  getThickness: () => project.parameters.thickness,
  getShelfGap: () => 0,
  enableBackWall: () => { if (project.parameters.backPanel === 'none') project.parameters.backPanel = 'body'; renderInputs(); }, // по умолчанию — тот же материал, что у корпуса
  commit: next => { project.contour = next; recalculate(); pushHistory('board'); }
});
// Стартовый проект: автосохранённый (перезагрузка не теряет работу) или чистая доска.
try {
  const saved = window.localStorage.getItem('parametrix:autosave:v1');
  if (saved) {
    const data = JSON.parse(saved);
    if (data?.parameters && PRODUCT_TEMPLATES[data.template]) {
      project = { ...DEFAULT_PROJECT, ...data, parameters: { ...DEFAULT_PROJECT.parameters, ...data.parameters }, edgeOverrides: { ...(data.edgeOverrides || {}) } };
      ensureContour(project);
    }
  }
} catch { /* повреждённый снимок — стартуем с чистой доски */ }
renderInputs();syncTemplateRule();recalculate();
// История отката переживает перезагрузку вкладки вместе с автосохранением.
if (!restoreHistory()) resetHistory(); else updateUndoButtons();
// Кнопки вида: единый переключатель план ⇄ 3D плюс ракурсы камеры.
$('#viewToggle').addEventListener('click', () => setView(viewMode === 'plan' ? 'iso' : 'plan'));
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
$('#showEdge')?.addEventListener('change', e => { showEdgeBand = e.target.checked; if (viewMode !== 'plan') renderModel(result); });
// Отчёт о расчёте: предупреждения и применённые правила — в модальном окне.
$('#reportOpen').addEventListener('click', () => { $('#reportModal').hidden = false; });
document.querySelectorAll('[data-report-close]').forEach(node => node.addEventListener('click', () => { $('#reportModal').hidden = true; }));
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#reportModal').hidden = true; });
renderInputs();syncTemplateRule();recalculate();
// Отладочный/тестовый доступ к состоянию приложения (не используется расчётом).
window.__parametrix = { getProject: () => project, editor: () => contourEditor, setView };
