export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!value.startsWith('a')) continue;
    result.push(Array.from(value).reverse().join(''));
  }
  const unique = Array.from(new Set(result));
  return unique.length ? unique[unique.length - 1] : null;
}
