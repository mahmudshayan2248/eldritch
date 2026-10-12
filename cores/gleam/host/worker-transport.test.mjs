import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readCoordinatorJSON, waitForPoll } from "./worker-transport.mjs";

test("streamed oversized responses are cancelled before full buffering", async () => {
  let cancelled = false;
  let pulls = 0;
  const response = new Response(new ReadableStream({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(1024));
    },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(readCoordinatorJSON(response, 2048), /exceeded/);
  assert.equal(cancelled, true);
  assert.ok(pulls < 6);
});

test("declared oversized responses are cancelled without reading", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { headers: { "content-length": "999999" } });
  await assert.rejects(readCoordinatorJSON(response), /exceeded/);
  assert.equal(cancelled, true);
});

test("JSON transport rejects scalar, null, array and malformed envelopes", async () => {
  for (const raw of ["null", "[]", "42", "invalid"]) {
    await assert.rejects(readCoordinatorJSON(new Response(raw)), /JSON|response/);
  }
  assert.deepEqual(await readCoordinatorJSON(new Response('{"data":{}}')), { data: {} });
});

test("polling sleeps release abort listeners on timeout and cancellation", async () => {
  const controller = new AbortController();
  for (let index = 0; index < 20; index++) {
    await waitForPoll(1, controller.signal);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
  const pending = waitForPoll(60000, controller.signal);
  controller.abort();
  await pending;
  await waitForPoll(60000, controller.signal);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
