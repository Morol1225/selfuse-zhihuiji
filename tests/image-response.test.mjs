import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";

// Exercise the shipped button code without booting the entire SillyTavern bundle.
const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const watch = source.slice(source.indexOf("function watchImageResponse("), source.indexOf("var _showImagePreview,"));
const start = source.indexOf("triggerGeneration = (button,");
const trigger = source.slice(start, source.indexOf("\n    };", start) + 7);

function fixture() {
  const events = new EventEmitter();
  const buttons = [];
  const log = [];
  let running = true;
  const context = {
    eventSource26: events, EventType: { GENERATE_IMAGE_RESPONSE: "response" },
    _chatu8PendingImageRespHandlers: new Map(), cancelAllEpoch: 0,
    normalizePromptTag: link => link, isGenerating: () => running, stopGenerating: () => { running = false; },
    document: { querySelectorAll: selector => selector.startsWith("button") ? buttons : [] },
    addLog: line => log.push(line), toastr: { error() {} }
  };
  runInNewContext(watch + "\n" + trigger, context);
  function mount(link = "example") {
    const button = {
      dataset: { link, requestId: "image-1" },
      hasAttribute: key => key in button,
      setAttribute: (key, value) => { button[key] = value; },
      removeAttribute: key => { delete button[key]; }
    };
    buttons.push(button);
    context.triggerGeneration(button, true);
    return button;
  }
  return { mount, events, log, finish: context.stopGenerating };
}

test("25 mounts reuse one listener, ignore unrelated responses and clean up on failure", () => {
  const { mount, events, log } = fixture();
  const first = mount();
  const [handler] = events.listeners("response");
  assert.equal(typeof handler, "function");
  let latest;
  for (let i = 0; i < 24; i++) latest = mount();
  assert.deepEqual(events.listeners("response"), [handler]);
  assert.deepEqual(log, []);
  events.emit("response", { id: "another" });
  assert.equal(latest["data-loading"], "true");
  events.emit("response", { id: "image-1", success: false, error: "offline" });
  assert.equal(events.listenerCount("response"), 0);
  assert.equal(first["data-loading"], undefined);
  assert.equal(latest["data-loading"], undefined);
  assert.equal(log.length, 1);
});

test("a stale render cannot access the cache or dispatch an image or video request", () => {
  const { mount, finish, events, log } = fixture();
  finish();
  for (const link of ["example", "asset_manifest: {}"]) {
    assert.equal(mount(link)["data-loading"], undefined);
  }
  assert.equal(events.listenerCount("response"), 0);
  assert.deepEqual(log, []);
});

test("resolveElementFloorId and LLM request emitters forward valid floorId including floor zero", async () => {
  const floorFn = source.slice(source.indexOf("function resolveElementFloorId("), source.indexOf("async function handleSceneRequest("));
  const llmFns = source.slice(source.indexOf("function createLLMAbortError("), source.indexOf("function LLM_VIDEO_GEN("));
  const events = new EventEmitter();
  const emitted = [];
  const iframeDoc = {};
  const iframeHost = { closest: sel => sel === ".mes[mesid]" ? { getAttribute: () => "7" } : null };
  const mainDoc = { querySelectorAll: sel => sel === "iframe" ? [{ contentDocument: iframeDoc, closest: iframeHost.closest }] : [] };
  const ctx = {
    document: mainDoc,
    eventSource18: events,
    eventNames: {
      LLM_IMAGE_GEN_REQUEST: "ch-llm-image-gen-request",
      LLM_IMAGE_GEN_RESPONSE: "ch-llm-image-gen-response",
      LLM_VISUAL_MAT_PREP_REQUEST: "ch-llm-visual-mat-prep-request",
      LLM_VISUAL_MAT_PREP_RESPONSE: "ch-llm-visual-mat-prep-response"
    },
    generateRequestId7: () => "req-1",
    debugTimer: () => ({ end() {} }),
    debugLog() {},
    debugBranch() {},
    console: { log() {} },
    setTimeout,
    clearTimeout
  };
  runInNewContext(floorFn + "\n" + llmFns, ctx);

  assert.equal(ctx.resolveElementFloorId({ ownerDocument: mainDoc, closest: () => ({ getAttribute: () => "0" }) }), 0);
  assert.equal(ctx.resolveElementFloorId({ ownerDocument: mainDoc, closest: () => ({ getAttribute: () => "12" }) }), 12);
  assert.equal(ctx.resolveElementFloorId({ ownerDocument: iframeDoc }), 7);
  assert.equal(ctx.resolveElementFloorId({ ownerDocument: mainDoc, closest: () => ({ getAttribute: () => "" }) }), undefined);
  assert.equal(ctx.resolveElementFloorId({ ownerDocument: mainDoc, closest: () => ({ getAttribute: () => "-1" }) }), undefined);
  assert.equal(ctx.resolveElementFloorId(null), undefined);

  events.on("ch-llm-image-gen-request", payload => {
    emitted.push(payload);
    queueMicrotask(() => events.emit("ch-llm-image-gen-response", { id: payload.id, success: true, result: "ok" }));
  });
  events.on("ch-llm-visual-mat-prep-request", payload => {
    emitted.push(payload);
    queueMicrotask(() => events.emit("ch-llm-visual-mat-prep-response", { id: payload.id, success: true, result: "ok" }));
  });

  await ctx.LLM_IMAGE_GEN([{ role: "user", content: "hi" }], { timeoutMs: 1000, targetDnaText: "hi", floorId: 0 });
  await ctx.LLM_IMAGE_GEN([{ role: "user", content: "hi" }], { timeoutMs: 1000, targetDnaText: "hi", floorId: undefined });
  await ctx.LLM_VISUAL_MAT_PREP([{ role: "user", content: "hi" }], { timeoutMs: 1000, targetDnaText: "hi", floorId: 5 });

  assert.equal(emitted[0].floorId, 0);
  assert.equal("floorId" in emitted[1], false);
  assert.equal(emitted[2].floorId, 5);
});

test("LLM_IMAGE_GEN and LLM_VISUAL_MAT_PREP respect external AbortSignal and ignore late responses", async () => {
  const llmFns = source.slice(source.indexOf("function createLLMAbortError("), source.indexOf("function LLM_VIDEO_GEN("));
  const events = new EventEmitter();
  let seq = 0;
  const requests = [];
  const cancels = [];
  events.on("ch-llm-image-gen-request", payload => requests.push(payload));
  events.on("ch-llm-visual-mat-prep-request", payload => requests.push(payload));
  events.on("st_chatu8_cancel_llm_request_by_id", payload => cancels.push(payload));
  const ctx = {
    eventSource18: events,
    eventNames: {
      LLM_IMAGE_GEN_REQUEST: "ch-llm-image-gen-request",
      LLM_IMAGE_GEN_RESPONSE: "ch-llm-image-gen-response",
      LLM_VISUAL_MAT_PREP_REQUEST: "ch-llm-visual-mat-prep-request",
      LLM_VISUAL_MAT_PREP_RESPONSE: "ch-llm-visual-mat-prep-response"
    },
    generateRequestId7: () => `req-${++seq}`,
    debugTimer: () => ({ end() {} }),
    debugLog() {},
    debugBranch() {},
    console: { log() {} },
    setTimeout,
    clearTimeout
  };
  runInNewContext(llmFns, ctx);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    ctx.LLM_IMAGE_GEN([{ role: "user", content: "hi" }], { timeoutMs: 1000, signal: preAborted.signal }),
    err => err?.name === "AbortError"
  );
  await assert.rejects(
    ctx.LLM_VISUAL_MAT_PREP([{ role: "user", content: "hi" }], { timeoutMs: 1000, signal: preAborted.signal }),
    err => err?.name === "AbortError"
  );
  assert.equal(requests.length, 0);
  assert.equal(cancels.length, 0);

  const imgController = new AbortController();
  const imgPromise = ctx.LLM_IMAGE_GEN([{ role: "user", content: "hi" }], {
    timeoutMs: 1000,
    sceneDnaText: "scene",
    targetDnaText: "target",
    eggDnaNames: ["alice"],
    floorId: 2,
    signal: imgController.signal
  });
  assert.equal(requests[0].sceneDnaText, "scene");
  assert.equal(requests[0].targetDnaText, "target");
  assert.deepEqual(requests[0].eggDnaNames, ["alice"]);
  assert.equal(requests[0].floorId, 2);
  imgController.abort();
  await assert.rejects(imgPromise, err => err?.name === "AbortError");
  events.emit("ch-llm-image-gen-response", { id: requests[0].id, success: true, result: "late" });
  assert.equal(events.listenerCount("ch-llm-image-gen-response"), 0);
  assert.deepEqual({ ...cancels[0] }, { id: requests[0].id, reason: "cancelled" });

  const matController = new AbortController();
  const matPromise = ctx.LLM_VISUAL_MAT_PREP([{ role: "user", content: "hi" }], {
    timeoutMs: 1000,
    targetDnaText: "mat-target",
    floorId: 3,
    signal: matController.signal
  });
  assert.equal(requests[1].targetDnaText, "mat-target");
  assert.equal(requests[1].floorId, 3);
  matController.abort();
  await assert.rejects(matPromise, err => err?.name === "AbortError");
  events.emit("ch-llm-visual-mat-prep-response", { id: requests[1].id, success: true, result: "late" });
  assert.equal(events.listenerCount("ch-llm-visual-mat-prep-response"), 0);
  assert.deepEqual({ ...cancels[1] }, { id: requests[1].id, reason: "cancelled" });
});


