export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!(value.length >= 3)) continue;
    result.push(value.toLowerCase());
  }
  return result.length ? result[result.length - 1] : null;
}
