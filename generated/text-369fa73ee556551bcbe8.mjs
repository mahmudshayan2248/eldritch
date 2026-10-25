export function transform(values) {
  const result = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (!value.startsWith('a')) continue;
    result.push(Array.from(value).reverse().join(''));
  }
  return result.length ? result[result.length - 1] : null;
}
