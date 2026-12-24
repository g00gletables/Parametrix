import { DEFAULT_PROJECT, PRODUCT_TEMPLATES, BACK_PANELS, getTemplate, calculate, exportCsv, pluralRu } from './src/engine.js';
import { canCalculate } from './src/license.js';
import { VIEW_PRESETS, buildScene, cameraPosition } from './src/viewer.js';

let project = structuredClone(DEFAULT_PROJECT);
let result = calculate(project);
const $ = selector => document.querySelector(selector);
// target в трассировке — машинный ключ, поэтому подписи переводятся здесь, а не в движке.
const TRACE_LABELS = {
  floorGap: 'Нижний зазор', bodyHeight: 'Высота корпуса', innerWidth: 'Внутренняя ширина',
  countertop: 'Столешница', plinth: 'Цоколь', shelfZone: 'Зона полок', overall: 'Габарит изделия',
  removableShelf: 'Съёмная полка', fixedShelf: 'Стационарная полка', shelfDepth: 'Глубина полки',
  doorGap: 'Зазоры фасада', doorSize: 'Размер фасада', doorMount: 'Установка фасада',
  backPanel: 'Задняя стенка',
  edgeRules: 'Кромка по смежности', edgeOverrides: 'Ручная кромка',
  cutSize: 'Размер в раскрой', assembly: 'Сборка'
};
const EDGE_LABELS = { left: 'Лево', right: 'Право', top: 'Верх', bottom: 'Низ', front: 'Перед', back: 'Зад' };
const inputs = [...document.querySelectorAll('[data-param]')];
let selectedInstanceId = null;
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
// Высоты полок и способ установки стенки зависят от уже выбранных значений.
function renderDynamicControls() {
  const count = Number(project.parameters.shelfCount) || 0;
  const host = $('#shelfHeights');
  if (!host) return;
  if (host.children.length !== count) {
    // Высоты не обнуляем: массив разреженный (заданы не все полки), и это нормально.
    if (!Array.isArray(project.parameters.shelfHeights)) project.parameters.shelfHeights = [];
    host.innerHTML = Array.from({ length: count }, (_, i) => `<label>Полка ${i + 1}, мм<input type="number" data-shelf-index="${i}" min="1" step="1" placeholder="авто"></label>`).join('');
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
  renderSectionStates();
  // Способ установки нужен, только когда он есть: оргалит ставят только в нахлёст,
  // поэтому для него строки установки не показываем вовсе.
  const mountRow = $('#backMountRow');
  const panel = BACK_PANELS[project.parameters.backPanel || 'none'];
  const mounts = panel?.mounts ?? [];
  const hasPanel = (panel?.thickness ?? 0) !== 0;
  if (mountRow) mountRow.hidden = !hasPanel || mounts.length < 2;
  // Старый проект мог хранить недоступный материалу вариант — приводим его к единственному.
  if (hasPanel && !mounts.includes(project.parameters.backPanelMount)) {
    project.parameters.backPanelMount = mounts[0];
    const mountInput = $('[data-param="backPanelMount"]');
    if (mountInput) mountInput.value = mounts[0];
  }
  // Способ установки фасада нужен только когда фасады есть.
  const doorMountRow = $('#doorMountRow');
  if (doorMountRow) doorMountRow.hidden = (Number(project.parameters.doors) || 0) === 0;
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
// Смена номера полки переключает редактор на её глубину.
$('#shelfDepthIndex').addEventListener('change', e => {
  shelfDepthIndex = Number(e.target.value) || 0;
  renderShelfDepthControls(Number(project.parameters.shelfCount) || 0);
});

// Свёрнутый раздел должен говорить, что в нём выбрано: иначе непонятно, стоит ли его раскрывать.
function renderSectionStates() {
  const p = project.parameters;
  const set = (key, text) => { const node = $(`[data-state="${key}"]`); if (node) node.textContent = text; };
  set('size', `${p.width} × ${p.height} × ${p.depth} · T ${p.thickness}`);
  const doors = Number(p.doors) || 0;
  set('doors', doors === 0 ? 'нет' : `${doors} · ${p.doorMount === 'inset' ? 'вкладные' : 'накладные'}`);
  const shelves = Number(p.shelfCount) || 0;
  set('shelves', shelves === 0 ? 'нет' : `${shelves} · ${p.shelfRemovable ? 'съёмные' : 'стационарные'}`);
  const back = BACK_PANELS[p.backPanel || 'none'] ?? BACK_PANELS.none;
  const backMount = (back.mounts?.length ?? 0) > 1 ? (p.backPanelMount === 'inset' ? 'внутрь' : 'в нахлёст') : '';
  set('back', (back.thickness ?? 0) === 0 ? 'нет'
    : `${back.material} ${back.thickness === 'body' ? p.thickness : back.thickness} мм${backMount ? ' · ' + backMount : ''}`);
  const side = Number(p.topOverhangSide) || 0, front = Number(p.topOverhangFront) || 0;
  set('top', side || front ? `+${side} / +${front} мм` : 'без свесов');
  set('edge', `${p.edgeThickness} мм`);
}

// Пока ввод некорректен, спецификацию не очищаем: оператор видит последний годный расчёт
// и сообщение об ошибке, а не пустую таблицу.
let lastGoodResult = null;

function renderResult() {
  if (result.valid) lastGoodResult = result;
  const stale = !result.valid && !result.stub && lastGoodResult !== null;
  const shown = result.valid || result.stub ? result : lastGoodResult;
  const status = $('#status');
  status.textContent = result.stub ? `ℹ ${result.templateName}: шаблон в разработке` : (result.valid ? '✓ Расчёт корректен' : '✕ Требуется исправление');
  status.classList.toggle('error', !result.valid && !result.stub);
  $('#modelStatus').textContent = model3dFailed ? '3D недоступна — ниже показана схема деталей' : (result.stub ? 'Шаблон не реализован' : (result.valid ? 'Модель актуальна' : 'Модель не подтверждена'));
  const overall = result.overall;
  const differs = overall && result.bounds && (overall.width !== result.bounds.width || overall.height !== result.bounds.height || overall.depth !== result.bounds.depth);
  $('#summary').innerHTML = result.bounds ? `<div><span>Изделие</span><b>${result.templateName}</b></div><div><span>Фактический габарит</span><b>${overall ? `${overall.width} × ${overall.height} × ${overall.depth} мм` : '—'}</b></div>` + (differs ? `<div><span>Задано W × H × D</span><b>${result.bounds.width} × ${result.bounds.height} × ${result.bounds.depth} мм</b></div>` : '') + (result.rules ? `<div><span>Нижний зазор</span><b>${result.rules.floorGap} мм · правило ${result.rules.floorGapRule}</b></div><div><span>Высота корпуса</span><b>${result.bodyHeight} мм</b></div>` : '') + `<div><span>Деталей</span><b>${result.parts.length}</b></div>` : '';
  $('#warnings').innerHTML = (result.warnings.length ? result.warnings.map(w => `<div class="${w.level}">${w.message}</div>`).join('') : '<span style="color:#7a8188;font-size:11px">Нет предупреждений.</span>') + (stale ? '<div class="warning">Ниже показан последний корректный расчёт — размеры не обновятся, пока ошибка не исправлена.</div>' : '');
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
  renderPartsDrawing(shown || result);
  renderDynamicControls();
}
function recalculate() {
  syncTemplateRule();
  result = canCalculate() ? calculate(project) : { valid:false, warnings:[{level:'error',message:'Расчёт заблокирован лицензией.'}], parts:[], trace:[], rulesVersion:'', schemaVersion:'' };
  // Выбранная деталь считается по экземпляру: убрали полку — снимаем и увеличенный чертёж.
  if (!(result.assembly?.instances ?? []).some(i => i.id === selectedInstanceId)) selectedInstanceId = null;
  renderResult();
  renderModel(result);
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
for (const input of inputs) input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', readInputs);
$('[data-param="template"]').addEventListener('change', e => { project.template = e.target.value; project.name = `Новая ${getTemplate(project.template).name.toLowerCase()}`; recalculate(); });
$('#parts').addEventListener('change', e => {
  const input = e.target.closest('input[data-edge-side]');
  if (!input) return;
  project.edgeOverrides ??= {};
  (project.edgeOverrides[input.dataset.edgePart] ??= {})[input.dataset.edgeSide] = input.checked;
  recalculate();
});
$('#parts').addEventListener('click', e => {
  const button = e.target.closest('[data-edge-reset]');
  if (!button) return;
  delete project.edgeOverrides?.[button.dataset.edgeReset];
  recalculate();
});
$('#shelfHeights').addEventListener('input', e => {
  const input = e.target.closest('[data-shelf-index]');
  if (!input) return;
  project.parameters.shelfHeights ??= [];
  const value = Number(input.value);
  if (input.value === '' || !Number.isFinite(value)) delete project.parameters.shelfHeights[Number(input.dataset.shelfIndex)];
  else project.parameters.shelfHeights[Number(input.dataset.shelfIndex)] = value;
  recalculate();
});
const HINTS_KEY = 'parametrix:hideHints';
function applyHintsPreference(hidden) {
  document.body.classList.toggle('hide-hints', hidden);
  try { window.localStorage.setItem(HINTS_KEY, hidden ? '1' : '0'); } catch { /* приватный режим */ }
}
$('#hideHints').addEventListener('change', e => applyHintsPreference(e.target.checked));
try {
  if (window.localStorage.getItem(HINTS_KEY) === '1') { $('#hideHints').checked = true; applyHintsPreference(true); }
} catch { /* приватный режим */ }
$('#newProject').addEventListener('click', () => { project = structuredClone(DEFAULT_PROJECT); project.id = crypto.randomUUID(); project.edgeOverrides = {}; selectedInstanceId = null; renderInputs(); recalculate(); });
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
$('#saveProject').addEventListener('click', () => { const blob = new Blob([JSON.stringify(projectPayload(),null,2)], {type:'application/json'}); const a = Object.assign(document.createElement('a'), {href:URL.createObjectURL(blob),download:`${project.name.replace(/[^\p{L}\p{N}_-]+/gu,'_')}.json`}); a.click(); URL.revokeObjectURL(a.href); });
$('#loadProject').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async e => { const file=e.target.files[0]; if(!file)return; try { const loaded=JSON.parse(await file.text()); if(!loaded.parameters || !PRODUCT_TEMPLATES[loaded.template]) throw new Error('Неподдерживаемый формат проекта'); project={...DEFAULT_PROJECT,...loaded,parameters:{...DEFAULT_PROJECT.parameters,...loaded.parameters},edgeOverrides:{...(loaded.edgeOverrides||{})}};
    if (!Number.isFinite(project.parameters.shelfCount)) project.parameters.shelfCount = project.parameters.shelf ? 1 : 0;
    delete project.parameters.shelf; delete project.snapshot; renderInputs(); recalculate(); } catch(error) { alert(`Не удалось открыть проект: ${error.message}`); } e.target.value=''; });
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
    const rw=large?800:240, rh=large?480:100;
    // Чертим деталь так, как она стоит в изделии: если среди её осей есть высота, она идёт
    // по вертикали (боковина стоит, а не лежит на боку), иначе по горизонтали — ширина,
    // а по вертикали — глубина: пласть смотрим сверху.
    const dimOf = axis => axis === p.lengthAxis ? p.length : axis === p.widthAxis ? p.width : p.thickness;
    const verticalAxis = p.lengthAxis === 'y' || p.widthAxis === 'y' ? 'y' : p.widthAxis;
    const horizontalAxis = verticalAxis === p.lengthAxis ? p.widthAxis : p.lengthAxis;
    const ratio=Math.max(.08,Math.min(1.5,(Number(dimOf(verticalAxis))||1)/(Number(dimOf(horizontalAxis))||1)));
    const maxRectW=large?660:190, maxRectH=large?340:58;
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
    const bandSize = large ? 10 : 4;
    const bands = (p.edges ?? []).filter(item => sides.includes(item.side)).map(item => {
      const negative = item.direction.startsWith('-');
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
    const title = count > 1 ? `${p.name} ${number}` : p.name;
    const marked = !large && instance && instance.id === selectedInstanceId ? ' selected' : '';
    return `<button class="part-card${large?' expanded':''}${marked}" data-instance-id="${instance?.id ?? ''}" data-part-id="${p.id}" type="button" aria-pressed="${large}"><svg viewBox="0 0 ${rw} ${rh}" preserveAspectRatio="xMidYMid meet" aria-label="${p.name}"><rect x="${x}" y="${y}" width="${rectW}" height="${rectH}" rx="3" fill="#e1e4e7" stroke="#6e757d" stroke-width="${large?2:1}"/>${bands}<text x="${rw/2}" y="${Math.max(18,y-12)}" text-anchor="middle" class="drawing-dim">${p.length} × ${p.width} мм</text></svg><div class="part-name">${title}</div>${large?`<div class="part-size">${p.length} × ${p.width} × ${p.thickness} мм</div>`:''}<div class="part-edge">${large?edgeFull:edge}</div>${large&&rules?`<div class="part-rules">${rules}</div>`:''}</button>`;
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

const canvas=$('#canvas');
let orbit={theta:VIEW_PRESETS.iso.theta,phi:VIEW_PRESETS.iso.phi,scale:1};
let viewMode='iso';
let showEdgeBand=true;
let model3dFailed=false;
let frame={target:{x:0,y:0,z:0},radius:1,distance:3};
let materials=null;

function applyCamera(){
  const shot=cameraPosition(viewMode,frame,{theta:orbit.theta,phi:orbit.phi,scale:orbit.scale,fov:camera.fov,aspect:camera.aspect});
  camera.position.set(shot.position.x,shot.position.y,shot.position.z);
  camera.lookAt(shot.target.x,shot.target.y,shot.target.z);
}
function setView(mode){
  const preset=VIEW_PRESETS[mode]||VIEW_PRESETS.iso;
  viewMode=VIEW_PRESETS[mode]?mode:'iso';
  orbit={theta:preset.theta,phi:preset.phi,scale:1};
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===viewMode));
  if(camera)applyCamera();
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
function addBox(size,position,material){
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(size.x,size.y,size.z),material);
  mesh.position.set(position.x,position.y,position.z);
  group.add(mesh);
  const lines=new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),materials.line);
  lines.position.copy(mesh.position);
  group.add(lines);
  return mesh;
}
function renderModel(r){
  if(!group||!camera)return;
  disposeGroup();
  const scene=buildScene(r,{showEdgeBand});
  frame=scene.frame;
  for(const item of scene.items)addBox(item.size,item.position,item.kind==='edge'?materials.edge:materials.panel);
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
function fail3D(label,error){
  model3dFailed=true;
  $('#modelStatus').textContent='3D недоступна — ниже показана схема деталей';
  console.error(label,error);
}
function init3D(){
  document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>setView(button.dataset.view)));
  $('#showEdge')?.addEventListener('change',e=>{showEdgeBand=e.target.checked;renderModel(result);});
  import('./vendor/three.module.js').then(module=>{
    try{
      THREE=module;
      scene=new THREE.Scene();
      scene.background=new THREE.Color(0xfafbfc);
      camera=new THREE.PerspectiveCamera(35,1,1,20000);
      renderer=new THREE.WebGLRenderer({antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio,2));
      canvas.appendChild(renderer.domElement);
      scene.add(new THREE.HemisphereLight(0xffffff,0x7d8791,2));
      const directional=new THREE.DirectionalLight(0xffffff,1.1);
      directional.position.set(0.6,1,0.8);
      scene.add(directional);
      materials={
        panel:new THREE.MeshStandardMaterial({color:0xd7dadd,roughness:.85}),
        edge:new THREE.MeshStandardMaterial({color:0xb08968,roughness:.6}),
        line:new THREE.LineBasicMaterial({color:0x6e757d})
      };
      group=new THREE.Group();
      scene.add(group);
      bindOrbit();
      new ResizeObserver(resize).observe(canvas);
      window.addEventListener('resize',resize);
      setView('iso');
      renderModel(result);
      animate();
    }catch(error){
      fail3D('Parametrix 3D initialization failed:',error);
    }
  }).catch(error=>{
    fail3D('Parametrix 3D module failed to load:',error);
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

renderInputs();syncTemplateRule();renderResult();init3D();
