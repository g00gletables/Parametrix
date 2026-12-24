// Предварительный подбор, не паспорт несущей способности конкретной петли.
// Высота: https://baltlaminat.ru/blog/Mebel'naya%20furnitura/kak-vybrat-pravilnye-mebelnye-petli-dlya-vashego-proekta/
// Blum: минимум 2; учитывать массу/высоту, ширина до 600 мм:
// https://shop-sg.blum.com/img/manager/1cb081b7eb93bb4b65053e82c2040332e52653b7.pdf
export function estimateHinges(height, width, thickness, density = 700) {
  const mass = Math.max(0, height * width * thickness * density / 1e9);
  const byHeight = height <= 900 ? 2 : height <= 1600 ? 3 : height <= 2000 ? 4 : 5;
  // Консервативная оценочная шкала массы: в верхних границах нужен следующий класс.
  const byMass = mass <= 6 ? 2 : mass <= 12 ? 3 : mass <= 17 ? 4 : 5;
  return { count: Math.max(byHeight, byMass), mass: Math.round(mass * 100) / 100,
    checkRequired: width > 600 || height > 2400 || mass > 22,
    density, estimated: true };
}
