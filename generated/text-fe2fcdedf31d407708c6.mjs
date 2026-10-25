export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!value.startsWith('a')) continue;
    result.push(value.toLowerCase());
  }
  return result.length ? result[0] : null;
}
