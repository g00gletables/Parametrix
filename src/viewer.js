// Геометрия сцены и математика камеры. Модуль не знает про Three.js и DOM,
// поэтому его можно проверить тестами, а рендерер не пересчитывает размеры сам.

export const VIEW_PRESETS = {
  iso:   { theta: Math.PI / 4,  phi: Math.PI / 3,  label: '3D' },
  front: { theta: 0,            phi: Math.PI / 2,  label: 'Спереди' },
  side:  { theta: Math.PI / 2,  phi: Math.PI / 2,  label: 'Сбоку' },
  top:   { theta: 0,            phi: 0.02,         label: 'Сверху' }
};
export const VIEW_NAMES = Object.keys(VIEW_PRESETS);

export const EMPTY_FRAME = { target: { x: 0, y: 0, z: 0 }, radius: 1 };

// Кадр всей сборки: центр по высоте изделия и радиус по наибольшему габариту.
export function frameOf(result) {
  const bounds = result?.bounds;
  if (!bounds) return { ...EMPTY_FRAME };
  return {
    target: { x: 0, y: bounds.height / 2, z: 0 },
    radius: Math.max(bounds.width, bounds.height, bounds.depth) / 2
  };
}

// Знак торца по его названию: право/верх/фронт — в плюс, лево/низ/зад — в минус.
// Числовые направления вида «+x»/«−x» (прямоугольный расчёт) читаются по префиксу.
const SIDE_SIGN = { left: -1, right: 1, top: 1, bottom: -1, front: 1, back: -1 };

// Полоса кромки на открытом торце: лежит внутри объёма детали.
// Размеры и сдвиг считаются в ЛОКАЛЬНЫХ осях детали (у панелей контура size —
// это локальные размеры, а поворот rotation.y разворачивает их в мир).
function bandBox(inst, axis, direction, thickness) {
  const sign = SIDE_SIGN[direction] ?? (direction[0] === '+' ? 1 : -1);
  const size = { ...inst.size };
  const offset = { x: 0, y: 0, z: 0 };
  size[axis] = Math.min(thickness, inst.size[axis]);
  offset[axis] = sign * (inst.size[axis] / 2 - size[axis] / 2);
  return { size, offset };
}

// Поворот точки вокруг вертикальной оси на angleY: локальный +x уходит в (cos φ, −sin φ)
// по осям (X, Z) — та же конвенция, что у finishInstance в контурном движке и у Three.js.
export function rotateAroundY(point, angleY) {
  const c = Math.cos(angleY), s = Math.sin(angleY);
  return {
    x: point.x * c + point.z * s,
    y: point.y,
    z: -point.x * s + point.z * c
  };
}

// Точки дуги открывания двери (разметка фасадов в виде «Сверху»). Дуга лежит
// в горизонтальной плоскости: петля на краю полотна, полотно из закрытого
// положения выметается наружу корпуса на 90°. Локальные оси двери: x — ширина,
// z — толщина (наружу корпуса — локальный −z).
export function doorSwingPoints(inst, hinge, segments = 12) {
  const w = inst.size.x;
  const sign = hinge === 'right' ? -1 : 1; // направление от петли к краю полотна по локальному x
  const hingeLocal = { x: -sign * w / 2, y: 0, z: 0 };
  const rotY = inst.rotation?.y ?? 0;
  const points = [];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * Math.PI / 2; // 0° — закрыто, 90° — открыто наружу
    const local = {
      x: hingeLocal.x + sign * w * Math.cos(t),
      y: 0,
      z: -w * Math.sin(t)
    };
    const world = rotateAroundY(local, rotY);
    points.push({ x: inst.position.x + world.x, y: inst.position.y + world.y, z: inst.position.z + world.z });
  }
  return points;
}

export function buildScene(result, options = {}) {
  const items = [];
  const parts = new Map((result?.parts ?? []).map(p => [p.id, p]));
  const thickness = result?.rules?.edgeThickness ?? 0;
  // Полоса кромки толщиной 2 мм на корпусе 700 мм глазом не читается — в 3D полосу
  // рисуем утолщённой (не меньше 6 мм), цвет несёт материал. На расчёт это не влияет.
  const bandThickness = Math.max(thickness, 6);
  if (result?.valid) {
    for (const inst of result.assembly?.instances ?? []) {
      const rotY = inst.rotation?.y ?? 0;
      const part = parts.get(inst.partId);
      if (part?.polygon) {
        // Полигональная деталь (дно/столешница): контур + дуги скруглений. Контур хранится
        // в детали (экземпляр всегда один).
        items.push({
          kind: 'polygon', instanceId: inst.id, partId: inst.partId,
          position: { ...inst.position }, size: { ...inst.size }, rotationY: rotY,
          polygon: part.polygon, arcs: part.arcs ?? []
        });
        // Кромка по периметру полигона: короткие боксы вдоль каждого прямого участка
        // контура (дуги аппроксимируются отрезками самого контура). Кромка лежит
        // внутри объёма детали — так же, как полосы кромки панелей.
        const perRec = (part.edges ?? []).find(r => r.side === 'perimeter');
        if (options.showEdgeBand && perRec && perRec.banded !== false && thickness > 0) {
          const poly = part.polygon;
          for (let k = 0; k < poly.length; k++) {
            if (perRec.segments?.[k]?.banded === false) continue;
            const A = poly[k], B = poly[(k + 1) % poly.length];
            const dx = B.x - A.x, dz = B.z - A.z;
            const segLen = Math.hypot(dx, dz);
            if (!(segLen > 0.05)) continue;
            const ux = dx / segLen, uz = dz / segLen;
            // Внутренняя нормаль CCW-контура (x, z): (−uz, ux). Полоса — внутри детали.
            const cx = (A.x + B.x) / 2 - uz * bandThickness / 2;
            const cz = (A.z + B.z) / 2 + ux * bandThickness / 2;
            items.push({
              kind: 'edge', instanceId: inst.id, partId: inst.partId, side: 'perimeter',
              position: { x: cx, y: inst.position.y, z: cz },
              size: { x: segLen, y: inst.size.y, z: bandThickness },
              rotationY: Math.atan2(-uz, ux)
            });
          }
        }
        continue;
      }
      items.push({
        ...(part?.footprint ? {kind:'panel',polygon:part.footprint} : {kind:'panel'}), instanceId: inst.id, partId: inst.partId,
        position: { ...inst.position }, size: { ...inst.size }, rotationY: rotY
      });
      // Разметка двери: дуга открывания на сторону петель (видна в виде «Сверху»).
      // Включается опцией — старым потребителям сцены (и тестам) состав не меняется.
      if (options.showDoorMarks && inst.partId.startsWith('door')) {
        items.push({
          kind: 'doorMark', instanceId: inst.id, partId: inst.partId,
          hinge: inst.hinge === 'right' ? 'right' : 'left',
          points: doorSwingPoints(inst, inst.hinge === 'right' ? 'right' : 'left')
        });
      }
      if (!options.showEdgeBand || !part || thickness <= 0) continue;
      for (const edge of part.edges ?? []) {
        // Полосу рисуем там, где кромка назначена: расчётом, оператором или материалом.
        if (!edge.banded) continue;
        if(part.footprint && ['left','right'].includes(edge.side)) {
          const f=part.footprint,ids=edge.side==='left'?[3,0]:[1,2],A=f[ids[0]],B=f[ids[1]];
          const dx=B.x-A.x,dz=B.z-A.z,L=Math.hypot(dx,dz);
          const inset=Math.min(bandThickness,inst.size.x/3);
          if(L>0)items.push({kind:'edge',material:'edge',instanceId:inst.id,partId:inst.partId,side:edge.side,
            position:{...inst.position},size:{...inst.size},rotationY:0,
            polygon:[A,B,{x:B.x-dz/L*inset,z:B.z+dx/L*inset},{x:A.x-dz/L*inset,z:A.z+dx/L*inset}]});
          continue;
        }
        const band = bandBox(inst, edge.axis, edge.direction, bandThickness);
        const world = rotateAroundY(band.offset, rotY);
        items.push({
          kind: 'edge', instanceId: inst.id, partId: inst.partId, side: edge.side,
          position: { x: inst.position.x + world.x, y: inst.position.y + world.y, z: inst.position.z + world.z },
          size: band.size, rotationY: rotY
        });
      }
    }
  }
  return { items, frame: frameOf(result) };
}

export function fitDistance(frame, fov, aspect) {
  const half = Math.tan((fov || 35) * Math.PI / 360);
  const ratio = Math.max(0.2, aspect || 1);
  return frame.radius * 1.12 * Math.max(1 / half, 1 / (half * ratio));
}

export function cameraPosition(view, frame, options = {}) {
  const preset = VIEW_PRESETS[view] ?? VIEW_PRESETS.iso;
  const theta = options.theta ?? preset.theta;
  const phi = options.phi ?? preset.phi;
  const distance = fitDistance(frame, options.fov, options.aspect) * (options.scale ?? 1);
  const sinPhi = Math.sin(phi);
  return {
    distance,
    position: {
      x: frame.target.x + distance * sinPhi * Math.sin(theta),
      y: frame.target.y + distance * Math.cos(phi),
      z: frame.target.z + distance * sinPhi * Math.cos(theta)
    },
    target: frame.target
  };
}
