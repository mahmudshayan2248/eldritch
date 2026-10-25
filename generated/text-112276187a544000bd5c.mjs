export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!true) continue;
    result.push(value.toLowerCase());
  }
  return result.length ? result[result.length - 1] : null;
}
