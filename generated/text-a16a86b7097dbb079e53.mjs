export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!true) continue;
    result.push(value.toUpperCase());
  }
  return result.length ? result[result.length - 1] : null;
}
