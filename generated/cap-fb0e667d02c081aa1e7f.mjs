export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (!(value !== 0)) continue;
    result.push(Math.abs(value));
  }
  const unique = Array.from(new Set(result));
  return unique.length ? unique.reduce((sum, value) => sum + value, 0) / unique.length : null;
}
