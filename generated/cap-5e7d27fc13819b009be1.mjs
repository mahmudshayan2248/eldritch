export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (!(value !== 0)) continue;
    result.push(value + 1);
  }
  return result.reduce((sum, value) => sum + value, 0);
}
