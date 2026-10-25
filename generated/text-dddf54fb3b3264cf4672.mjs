export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!value.includes('a')) continue;
    result.push(value.trim());
  }
  return result.length ? result[result.length - 1] : null;
}
