export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (!(Number.isInteger(value) && value % 2 === 0)) continue;
    result.push(value ** 2);
  }
  return result.length ? result.reduce((sum, value) => sum + value, 0) / result.length : null;
}
