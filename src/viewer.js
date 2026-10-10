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

// Полоса кромки на открытом торце: лежит внутри объёма детали.
function bandBox(inst, axis, direction, thickness) {
  const sign = direction[0] === '+' ? 1 : -1;
  const size = { ...inst.size };
  const position = { ...inst.position };
  size[axis] = Math.min(thickness, inst.size[axis]);
  position[axis] += sign * (inst.size[axis] / 2 - size[axis] / 2);
  return { size, position };
}

export function buildScene(result, options = {}) {
  const items = [];
  const parts = new Map((result?.parts ?? []).map(p => [p.id, p]));
  const thickness = result?.rules?.edgeThickness ?? 0;
  if (result?.valid) {
    for (const inst of result.assembly?.instances ?? []) {
      items.push({ kind: 'panel', instanceId: inst.id, partId: inst.partId, position: { ...inst.position }, size: { ...inst.size } });
      const part = parts.get(inst.partId);
      if (!options.showEdgeBand || !part || thickness <= 0) continue;
      for (const edge of part.edges ?? []) {
        // Полосу рисуем там, где кромка назначена: расчётом, оператором или материалом.
        if (!edge.banded) continue;
        const band = bandBox(inst, edge.axis, edge.direction, thickness);
        items.push({ kind: 'edge', instanceId: inst.id, partId: inst.partId, side: edge.side, ...band });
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
