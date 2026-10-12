// Bounded transport primitives shared by the portable worker.
export async function readCoordinatorJSON(response, limit = 128 * 1024) {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("Coordinator response exceeded 128 KiB");
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("Coordinator returned an empty body");
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw Error("Coordinator response exceeded 128 KiB");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")); }
  catch { throw Error("Coordinator returned invalid JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Error("Invalid coordinator response");
  }
  return body;
}

export function waitForPoll(milliseconds, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}
