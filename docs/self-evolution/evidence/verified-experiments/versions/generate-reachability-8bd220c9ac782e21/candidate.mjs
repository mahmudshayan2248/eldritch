export function reachable(edges, start, goal) {
  const queue = [start];
  const seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === goal) return true;
    for (const [from, to] of edges) if (from === current && !seen.has(to)) {
      seen.add(to);
      queue.push(to);
    }
  }
  return false;
}
