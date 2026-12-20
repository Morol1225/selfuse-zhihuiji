import test from "node:test";
import assert from "node:assert/strict";
import { createNovelAIGuard, retryAfterMs, submitNovelAI } from "../novelai-guard.js";

const candidates = ["https://mock.invalid/ai/generate-image", "https://mock.invalid"];
const ok = () => new Response("image");
function fixture(options = {}) {
  let time = 1_000_000;
  const calls = [];
  const responses = [];
  const pauses = [];
  const tick = ms => { time += ms; };
  const guard = createNovelAIGuard({
    locks: null, storage: () => null, now: () => time, interval: () => 2000,
    wait: async ms => { tick(ms); },
    onPause: reason => pauses.push(reason),
    fetchImpl: async (url, request) => {
      calls.push({ url, time, ...request });
      const reply = responses.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? ok();
    },
    ...options
  });
  const run = (opts = {}, signal = new AbortController().signal) =>
    guard.run(signal, async post => {
      const { response } = await submitNovelAI({ candidates, post, signal, ...opts });
      if (!response.ok) throw new Error(String(response.status));
      return response.text();
    });
  return { guard, run, calls, responses, pauses, tick };
}

test("retry-after supports seconds and HTTP dates, defaults to one minute", () => {
  assert.equal(retryAfterMs("7"), 7000);
  assert.equal(retryAfterMs("Thu, 01 Jan 1970 00:02:00 GMT", 1000), 119000);
  for (const value of [null, "", "invalid", "Thu, 01 Jan 1970 00:00:00 GMT"]) {
    assert.equal(retryAfterMs(value), 60000);
  }
});

test("paid POST is never replayed on ambiguous results or API failures", async () => {
  for (const reply of [new TypeError("offline"), new Response("page", { headers: { "Content-Type": "text/html" } }),
    ...[400, 401, 402, 403, 413, 422, 429, 500, 502, 503].map(status => new Response("", { status }))]) {
    const { run, calls, responses } = fixture();
    responses.push(reply);
    await assert.rejects(run());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, "error");
  }
});

test("only rejected routes or multipart may fall back, including cooldown", async () => {
  for (const status of [404, 405, 415]) {
    const { run, calls, responses } = fixture();
    responses.push(new Response("", { status }));
    assert.equal(await run({ preciseReferenceUpload: { toJson: async () => "json" } }), "image");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].time - calls[0].time, 2000);
    assert.equal(calls[1].url, candidates[status === 415 ? 0 : 1]);
    if (status === 415) assert.equal(calls[1].body, "json");
  }
  const { run, calls, responses } = fixture();
  responses.push(new Response("", { status: 415 }));
  await assert.rejects(run(), /415/);
  assert.equal(calls.length, 1);
});

test("cooldown survives an empty queue, success resets the error counter", async () => {
  const { run, responses, tick, guard, calls } = fixture();
  responses.push(new Error("offline"));
  await assert.rejects(run());
  tick(35);
  await run();
  assert.equal(calls[1].time - calls[0].time, 2000);
  assert.equal(guard.status().streak, 0);
  assert.equal(guard.status().failed, 1);
});

test("429 stops pending tasks even after Retry-After until resumed manually", async () => {
  const ctrl = new AbortController();
  const { run, responses, guard, tick, calls } = fixture({ wait: async () => ctrl.abort() });
  responses.push(new Response("", { status: 429, headers: { "Retry-After": "90" } }));
  await assert.rejects(run(), /429/);
  assert.equal(guard.status().reason, "rate");
  assert.equal(guard.resume(), false);
  tick(90000);
  await assert.rejects(run({}, ctrl.signal), { name: "AbortError" });
  assert.equal(calls.length, 1);
  assert.equal(guard.resume(), true);
  await run();
  assert.equal(calls.length, 2);
  assert.equal(guard.status().reason, "");
});

test("opaque SillyTavern 500 pauses immediately, direct 500 pauses after three tasks", async () => {
  const { run, responses, guard, pauses, tick } = fixture();
  responses.push(...Array.from({ length: 4 }, () => new Response("", { status: 500 })));
  await assert.rejects(run({ candidates: ["/api/novelai/generate-image"] }), /500/);
  assert.deepEqual(pauses, ["proxy"]);
  tick(60000);
  assert.ok(guard.resume());
  for (let i = 0; i < 3; i++) await assert.rejects(run(), /500/);
  assert.deepEqual(pauses, ["proxy", "errors"]);
  assert.equal(guard.status().failed, 4);
});

test("preflight and user cancellation do not count as generation failures", async () => {
  const ctrl = new AbortController();
  const { guard } = fixture();
  await assert.rejects(guard.run(ctrl.signal, () => { throw new Error("key"); }), /key/);
  assert.equal(guard.status().sent, 0);
  await assert.rejects(guard.run(ctrl.signal, async post => {
    await post(candidates[0], {});
    ctrl.abort();
    ctrl.signal.throwIfAborted();
  }), { name: "AbortError" });
  assert.equal(guard.status().remaining, 2000);
  assert.equal(guard.status().failed, 0);
});

test("a new tab inherits the pause without storing account or prompt data", async () => {
  const shared = new Map();
  const storage = () => ({ getItem: key => shared.get(key) ?? null, setItem: (key, val) => shared.set(key, val) });
  const first = fixture({ storage });
  first.responses.push(new Response("", { status: 429 }));
  await assert.rejects(first.run({ headers: { Authorization: "Bearer fake" }, body: "test prompt" }), /429/);
  assert.deepEqual([...shared.values()].map(value => JSON.parse(value)), [
    { until: 1060000, streak: 1, reason: "rate" }
  ]);
  const second = fixture({ storage });
  assert.equal(second.guard.status().reason, "rate");
  assert.equal(second.guard.status().sent, 0);
  assert.equal(second.guard.resume(), false);
  second.tick(60000);
  assert.ok(second.guard.resume());
  assert.equal(first.guard.status().reason, "");
});

test("cancelling during fallback cooldown prevents a second upload", async () => {
  const ctrl = new AbortController();
  const { run, responses, calls, guard } = fixture({ wait: async () => ctrl.abort() });
  responses.push(new Response("", { status: 415 }));
  await assert.rejects(run({ preciseReferenceUpload: { toJson: async () => "json" } }, ctrl.signal),
    { name: "AbortError" });
  assert.equal(calls.length, 1);
  assert.equal(guard.status().failed, 0);
});

test("waiting reports the same POST every 30 seconds and stops after completion", async t => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1000000 });
  const logs = [];
  const started = Promise.withResolvers();
  const network = Promise.withResolvers();
  const { guard } = fixture({
    log: line => logs.push(line), now: Date.now,
    fetchImpl: () => { started.resolve(); return network.promise; }
  });
  const done = guard.run(new AbortController().signal, post => post(candidates[0], {}), "image-1");
  await started.promise;
  for (let i = 0; i < 4; i++) t.mock.timers.tick(30000);
  assert.equal(guard.status().sent, 1);
  assert.equal(logs.length, 5);
  assert.match(logs[4], /image-1.*120 秒.*同一响应/);
  network.resolve(ok());
  await done;
  t.mock.timers.tick(30000);
  assert.equal(logs.length, 6);
  assert.match(logs[5], /image-1.*成功.*1 次 POST/);
});

test("logs count fallback POSTs per task and never repeat a prompt on network failure", async () => {
  const logs = [];
  const { run, responses } = fixture({ log: line => logs.push(line) });
  responses.push(new Response("", { status: 404 }), ok(), new Error("offline"));
  await run();
  await assert.rejects(run({ body: "private prompt" }));
  assert.match(logs[2], /成功.*2 次 POST/);
  assert.match(logs[3], /第 1 次.*本页累计 3 次/);
  assert.match(logs[4], /失败.*1 次 POST/);
  assert.doesNotMatch(logs.join(" "), /private prompt/);
});
