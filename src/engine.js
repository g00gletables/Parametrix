const SCHEMA_VERSION = 1;
const RULES_VERSION = '0.1.0';

export const DEFAULT_PROJECT = {
  id: crypto.randomUUID(),
  name: 'Новая тумба',
  schemaVersion: SCHEMA_VERSION,
  rulesVersion: RULES_VERSION,
  template: 'cabinet-base',
  parameters: {
    width: 800,
    height: 700,
    depth: 450,
    thickness: 16,
    floorGap: 16,
    shelf: false
  }
};

export function validateInput(parameters) {
  const errors = [];
  const warnings = [];
  const positive = ['width', 'height', 'depth', 'thickness'];

  for (const key of positive) {
    if (!Number.isFinite(parameters[key]) || parameters[key] <= 0) {
      errors.push({ level: 'error', code: 'INVALID_VALUE', parameter: key, message: `${key}: значение должно быть больше нуля.` });
    }
  }
  if (!Number.isFinite(parameters.floorGap) || parameters.floorGap < 0) {
    errors.push({ level: 'error', code: 'INVALID_GAP', parameter: 'floorGap', message: 'Зазор снизу не может быть отрицательным.' });
  }
  if (Number.isFinite(parameters.height) && Number.isFinite(parameters.floorGap) && parameters.height <= parameters.floorGap) {
    errors.push({ level: 'error', code: 'GAP_EXCEEDS_HEIGHT', parameter: 'floorGap', message: 'Зазор не может быть равен или больше общей высоты.' });
  }
  if (parameters.thickness >= parameters.width / 2) {
    warnings.push({ level: 'warning', code: 'THICKNESS_LARGE', parameter: 'thickness', message: 'Толщина материала занимает значительную часть ширины.' });
  }
  return { errors, warnings };
}

function part(id, name, quantity, length, width, thickness, trace) {
  return { id, name, quantity, length, width, thickness, material: 'ЛДСП', edge: '', note: '', trace };
}

export function calculate(project) {
  const p = project.parameters;
  const validation = validateInput(p);
  if (validation.errors.length) {
    return { valid: false, schemaVersion: SCHEMA_VERSION, rulesVersion: RULES_VERSION, parts: [], warnings: [...validation.errors, ...validation.warnings], trace: [] };
  }

  const bodyHeight = p.height - p.floorGap;
  const innerWidth = p.width - 2 * p.thickness;
  const trace = [
    { id: 'R-002', target: 'bodyHeight', formula: 'H − C', inputs: { H: p.height, C: p.floorGap }, result: bodyHeight, explanation: `${bodyHeight} мм = общая высота ${p.height} мм − нижний зазор ${p.floorGap} мм.` },
    { id: 'R-003', target: 'innerWidth', formula: 'W − 2T', inputs: { W: p.width, T: p.thickness }, result: innerWidth, explanation: `${innerWidth} мм = внешняя ширина ${p.width} мм − левая и правая боковины по ${p.thickness} мм.` }
  ];

  const parts = [
    part('side-left', 'Боковина левая', 1, bodyHeight, p.depth, p.thickness, ['R-002']),
    part('side-right', 'Боковина правая', 1, bodyHeight, p.depth, p.thickness, ['R-002']),
    part('top', 'Верх', 1, innerWidth, p.depth, p.thickness, ['R-003']),
    part('bottom', 'Дно', 1, innerWidth, p.depth, p.thickness, ['R-003'])
  ];
  if (p.shelf) parts.push(part('shelf', 'Полка', 1, innerWidth, p.depth, p.thickness, ['R-004', 'R-003']));

  return {
    valid: true,
    schemaVersion: SCHEMA_VERSION,
    rulesVersion: RULES_VERSION,
    bounds: { width: p.width, height: p.height, depth: p.depth },
    parts,
    warnings: validation.warnings,
    trace
  };
}

export function exportCsv(result) {
  const header = ['ID детали', 'Название', 'Количество', 'Длина, мм', 'Ширина, мм', 'Толщина, мм', 'Материал', 'Кромка', 'Комментарий', 'Статус'];
  const rows = result.parts.map(x => [x.id, x.name, x.quantity, x.length, x.width, x.thickness, x.material, x.edge, x.note, result.valid ? 'OK' : 'ОШИБКА']);
  return [header, ...rows].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(';')).join('\r\n');
}
