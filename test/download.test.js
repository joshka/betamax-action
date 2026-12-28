import test from "node:test";
import assert from "node:assert/strict";
import { download } from "../src/download.js";

const url = "https://example.test/file";
const options = { label: "Test file", timeout: 1_000, delays: [0, 0] };

function respond(t, ...steps) {
  return t.mock.method(globalThis, "fetch", async () => {
    const step = steps.shift();
    if (step instanceof Error) throw step;
    return step;
  });
}

function interrupted() {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.error(new TypeError("terminated"));
      },
    }),
  );
}

test("network errors, server errors and interrupted bodies are retried", async (t) => {
  const reset = new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  for (const failure of [
    reset,
    interrupted(),
    ...[408, 429, 503].map((status) => new Response("busy", { status })),
  ]) {
    const fetch = respond(t, failure, new Response("content"));
    const messages = [];
    const bytes = await download(url, { ...options, info: (line) => messages.push(line) });
    assert.equal(bytes.toString(), "content");
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(messages.length, 1);
    fetch.mock.restore();
  }
});

test("retries stop after the last delay and report the last failure", async (t) => {
  const failures = [1, 2, 3].map(
    () => new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }),
  );
  const fetch = respond(t, ...failures);
  await assert.rejects(download(url, options), /Test file download failed \(ENOTFOUND\)/);
  assert.equal(fetch.mock.callCount(), 3);
});

test("waits vary by up to half either way", async (t) => {
  for (const [random, expected] of [
    [0, "0.1s"],
    [0.999, "0.3s"],
  ]) {
    const fetch = respond(t, new Response("busy", { status: 503 }), new Response("content"));
    const source = t.mock.method(Math, "random", () => random);
    const messages = [];
    await download(url, { ...options, delays: [200], info: (line) => messages.push(line) });
    assert.match(messages[0], new RegExp(`HTTP 503\\); retrying in ${expected}`));
    source.mock.restore();
    fetch.mock.restore();
  }
});

test("a missing or forbidden file is not retried", async (t) => {
  for (const status of [403, 404]) {
    const fetch = respond(t, new Response("no", { status }));
    await assert.rejects(download(url, options), new RegExp(`HTTP ${status}`));
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});
