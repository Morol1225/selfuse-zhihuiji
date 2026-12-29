import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import {
  createRequestLifecycleManager,
  readLLMStreamResponse,
  readResponseTextWithAbort,
  shouldRetryError
} from "../llm-abort-stream.js";

function createSseResponse(chunks, { contentType = "text/event-stream", onCancel = null } = {}) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    headers: { get: name => name.toLowerCase() === "content-type" ? contentType : null },
    body: {
      locked: false,
      getReader() {
        this.locked = true;
        return {
          read: async () => {
            if (index >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[index++]) };
          },
          cancel: async () => { onCancel?.(); },
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
}

function createHangingStreamResponse(onCancel) {
  return {
    headers: { get: name => name.toLowerCase() === "content-type" ? "text/event-stream" : null },
    body: {
      locked: false,
      getReader() {
        this.locked = true;
        return {
          read: () => new Promise(() => {}),
          cancel: async () => { onCancel?.(); },
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
}

test("readResponseTextWithAbort reads normally, rejects pre-aborted, and cancels mid-flight", async () => {
  const okResp = {
    text: async () => "hello world",
    body: { locked: false, cancel: async () => {} }
  };
  assert.equal(await readResponseTextWithAbort(okResp), "hello world");

  let preCancelled = false;
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    readResponseTextWithAbort(
      { text: async () => "ignored", body: { locked: false, cancel: async () => { preCancelled = true; } } },
      { signal: preAborted.signal }
    ),
    err => err?.name === "AbortError"
  );
  assert.equal(preCancelled, true);

  let midCancelled = false;
  const midController = new AbortController();
  const pending = readResponseTextWithAbort(
    { text: () => new Promise(() => {}), body: { locked: false, cancel: async () => { midCancelled = true; } } },
    { signal: midController.signal }
  );
  setTimeout(() => midController.abort(), 10);
  await assert.rejects(pending, err => err?.name === "AbortError");
  assert.equal(midCancelled, true);
});

test("readLLMStreamResponse handles OpenAI SSE, Vertex SSE, JSON fallback, and SSE/inline errors", async () => {
  const uiUpdates = [];
  const openAiResp = createSseResponse([
    'data: {"choices":[{"delta":{"reasoning_content":"Think"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Answer"}}]}\n\n',
    "data: [DONE]\n\n"
  ]);
  const openAiReply = await readLLMStreamResponse(openAiResp, {
    updateResultUI: text => uiUpdates.push(text),
    createThrottledUI: fn => ({ update: fn, flush() {}, cancel() {} })
  });
  assert.equal(openAiReply, "Think\n\nAnswer");
  assert.equal(uiUpdates.at(-1), "Think\n\nAnswer");

  const vertexResp = createSseResponse([
    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"VThink"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"emit","args":{"x":1}}}]}}]}\n\n'
  ]);
  const vertexReply = await readLLMStreamResponse(vertexResp, {
    isVertexChannel: true,
    convertVertexSSEToOpenAIChunk: raw => {
      const part = JSON.parse(raw).candidates[0].content.parts[0];
      return part.thought
        ? { choices: [{ delta: { reasoning_content: part.text } }] }
        : { choices: [{ delta: { content: JSON.stringify(part.functionCall) } }] };
    }
  });
  assert.equal(vertexReply, 'VThink\n\n{"name":"emit","args":{"x":1}}');

  await assert.rejects(
    readLLMStreamResponse(
      createSseResponse(['event: error\ndata: {"error":{"message":"rate limit"}}\n\n']),
      { extractApiErrorMessage: (_res, payload) => `ERR:${payload.error?.message || payload}` }
    ),
    /ERR:rate limit/
  );
  await assert.rejects(
    readLLMStreamResponse(
      createSseResponse(["event: error\ndata: plain failure\n\n"]),
      { extractApiErrorMessage: (_res, payload) => `PLAIN:${payload}` }
    ),
    /PLAIN:plain failure/
  );
  await assert.rejects(
    readLLMStreamResponse(
      createSseResponse(['data: {"error":{"message":"bad key"}}\n\n']),
      {
        hasApiErrorPayload: data => Boolean(data?.error),
        extractApiErrorMessage: (_res, payload) => `INLINE:${payload.error.message}`
      }
    ),
    /INLINE:bad key/
  );

  const jsonUpdates = [];
  const jsonFallbackResp = {
    headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
    text: async () => JSON.stringify({ choices: [{ message: { reasoning_content: "R", content: "C" } }] })
  };
  const jsonReply = await readLLMStreamResponse(jsonFallbackResp, {
    updateResultUI: text => jsonUpdates.push(text)
  });
  assert.equal(jsonReply, "R\n\nC");
  assert.deepEqual(jsonUpdates, ["R\n\nC"]);
});

test("readLLMStreamResponse interrupts hanging read on abort and idle timeout without late UI updates", async () => {
  let abortCancelled = false;
  let uiCalledAfterAbort = false;
  const controller = new AbortController();
  const hangingAbort = readLLMStreamResponse(
    createHangingStreamResponse(() => { abortCancelled = true; }),
    {
      signal: controller.signal,
      idleTimeoutMs: 5000,
      updateResultUI: () => { if (controller.signal.aborted) uiCalledAfterAbort = true; }
    }
  );
  setTimeout(() => controller.abort(), 15);
  await assert.rejects(hangingAbort, err => err?.name === "AbortError");
  assert.equal(abortCancelled, true);
  assert.equal(uiCalledAfterAbort, false);

  let idleCancelled = false;
  await assert.rejects(
    readLLMStreamResponse(
      createHangingStreamResponse(() => { idleCancelled = true; }),
      { idleTimeoutMs: 40 }
    ),
    /流式响应超过/
  );
  assert.equal(idleCancelled, true);
});

test("createRequestLifecycleManager settles once, writes timeout via rawUpdateResultUI, and manages cancel routes", () => {
  const events = new EventEmitter();
  const emitted = [];
  const statusUpdates = [];
  const completed = [];
  let fabReleaseCount = 0;
  let fabResetCount = 0;
  let toastCount = 0;
  const testController = new AbortController();
  events.on("resp", payload => emitted.push(payload));

  const manager = createRequestLifecycleManager({
    taskQueue: {
      isTaskInQueue: () => true,
      updateStatus: (id, status) => statusUpdates.push([id, status]),
      completeTask: (id, ok) => completed.push([id, ok])
    },
    TaskStatus: { CANCELLED: "CANCELLED" },
    eventSource: events,
    releaseFabLoading: () => { fabReleaseCount++; },
    resetFabLoading: () => { fabResetCount++; },
    getActiveTestController: () => testController,
    onAbortAllToast: () => { toastCount++; }
  });

  const controller1 = new AbortController();
  const ctx1 = {
    requestKey: "rk-1", controller: controller1, kind: "typed", requestType: "image_gen",
    channel: "default", id: "id-1", taskId: "task-1", responseEventName: "resp",
    typeName: "正文图片生成", fabAcquired: true, settled: false, abortReason: null
  };
  manager.activeRequests.set("rk-1", ctx1);
  manager.llmTaskControllers.set("task-1", controller1);
  manager.llmTaskContexts.set("task-1", ctx1);

  assert.equal(manager.abortRequestContext(ctx1, "cancelled"), true);
  assert.equal(controller1.signal.aborted, true);
  assert.equal(fabReleaseCount, 1);
  assert.deepEqual(statusUpdates, [["task-1", "CANCELLED"]]);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].error.name, "AbortError");
  assert.equal(manager.finalizeRequestContext(ctx1, { status: "success", reply: "late" }), false);
  assert.equal(manager.finalizeRequestContext(ctx1, { status: "error", errorMessage: "late err" }), false);
  assert.equal(fabReleaseCount, 1);
  assert.equal(emitted.length, 1);
  assert.equal(shouldRetryError(new Error("500 server error"), 0, 2, new AbortController().signal, ctx1), false);
  assert.equal(shouldRetryError(new Error("500 server error"), 0, 2, controller1.signal, null), false);

  const rawMessages = [];
  const safeMessages = [];
  const controller2 = new AbortController();
  const ctx2 = {
    requestKey: "rk-2", controller: controller2, kind: "default", channel: "alpha",
    id: "id-2", taskId: "task-2", responseEventName: "resp", typeName: "外部请求",
    rawUpdateResultUI: msg => rawMessages.push(msg),
    updateResultUI: msg => { if (!ctx2.settled && !ctx2.abortReason) safeMessages.push(msg); },
    fabAcquired: true, settled: false, abortReason: null
  };
  manager.activeRequests.set("rk-2", ctx2);
  manager.llmTaskContexts.set("task-2", ctx2);
  assert.equal(manager.abortRequestContext(ctx2, "timeout"), true);
  assert.equal(safeMessages.length, 0);
  assert.equal(rawMessages.length, 1);
  assert.match(rawMessages[0], /请求超时/);
  assert.deepEqual(completed, [["task-2", false]]);
  assert.equal(fabReleaseCount, 2);

  const makeCtx = (key, taskId, id, channel) => {
    const controller = new AbortController();
    const ctx = {
      requestKey: key, controller, kind: "default", channel, id, taskId,
      responseEventName: "resp", fabAcquired: false, settled: false, abortReason: null
    };
    manager.activeRequests.set(key, ctx);
    manager.llmTaskControllers.set(taskId, controller);
    manager.llmTaskContexts.set(taskId, ctx);
    return ctx;
  };

  const chCtx = makeCtx("rk-3", "task-3", "id-3", "beta");
  assert.equal(manager.abortLLMChannelRequest("beta"), true);
  assert.equal(chCtx.controller.signal.aborted, true);

  const idCtx = makeCtx("rk-4", "task-4", "id-4", "gamma");
  assert.equal(manager.abortLLMRequestById("id-4", "cancelled"), true);
  assert.equal(idCtx.controller.signal.aborted, true);

  const singleCtx = makeCtx("rk-5", "task-5", "id-5", "delta");
  assert.equal(manager.cancelLLMTask("task-5"), 1);
  assert.equal(singleCtx.controller.signal.aborted, true);

  const allCtx = makeCtx("rk-6", "task-6", "id-6", "eps");
  assert.equal(manager.cancelLLMTask(null), 1);
  assert.equal(allCtx.controller.signal.aborted, true);
  assert.equal(fabResetCount, 1);

  const lastCtx = makeCtx("rk-7", "task-7", "id-7", "zeta");
  manager.abortLLMRequest();
  assert.equal(testController.signal.aborted, true);
  assert.equal(lastCtx.controller.signal.aborted, true);
  assert.equal(toastCount, 1);
});

test("clickTrigger bubble locks double-clicks, avoids 150ms close race, cleans Escape, and avoids listener stacking", () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const start = source.indexOf("var clickPollingTimer = null;");
  const end = source.indexOf("function startClickTriggerMonitor(");
  const block = source.slice(start, end);

  const timers = [];
  const docListeners = new Map();
  let promptCalls = 0;

  function makeElement(tagName = "div", className = "") {
    const el = {
      tagName: tagName.toUpperCase(), className, style: {}, attributes: {},
      children: [], parentNode: null, listeners: new Map(),
      classList: { add(cls) { el.className = `${el.className} ${cls}`.trim(); } },
      appendChild(child) { child.parentNode = el; el.children.push(child); return child; },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      },
      setAttribute(name, val) { el.attributes[name] = val; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 120, height: 80 }),
      querySelectorAll(selector) {
        const cls = selector.startsWith(".") ? selector.slice(1) : selector;
        const matches = [];
        const walk = node => {
          for (const child of node.children) {
            if (child.className.split(/\s+/).includes(cls)) matches.push(child);
            walk(child);
          }
        };
        walk(el);
        return matches;
      },
      addEventListener(type, fn) {
        if (!el.listeners.has(type)) el.listeners.set(type, []);
        el.listeners.get(type).push(fn);
      },
      dispatch(type, evt) { for (const fn of el.listeners.get(type) || []) fn(evt); },
      closest(selector) {
        return selector === ".mes_text" && el.className.includes("mes_text") ? el : null;
      }
    };
    return el;
  }

  const mesText = makeElement("div", "mes_text");
  const body = makeElement("body", "");
  const doc = {
    body,
    createElement: tag => makeElement(tag),
    getElementsByClassName: cls => cls === "mes_text" ? [mesText] : [],
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
  };
  const win = {
    innerWidth: 1280, innerHeight: 800,
    navigator: { userAgent: "Mozilla", maxTouchPoints: 0, platform: "Linux" },
    getSelection: () => ({ rangeCount: 0, removeAllRanges() {} })
  };
  const noop = () => {};
  const ctx = {
    document: doc, window: win, navigator: win.navigator,
    Element: function MockElement() {},
    requestAnimationFrame: fn => fn(),
    setTimeout: (fn, ms) => { const item = { fn, ms, cleared: false }; timers.push(item); return item; },
    clearTimeout: item => { if (item) item.cleared = true; },
    setInterval: () => 1, clearInterval: noop,
    console: { log: noop, warn: noop, error: noop, group: noop, groupEnd: noop },
    debugLog: noop, debugBranch: noop, debugStartSession: noop,
    debugTimer: () => ({ end: noop }), debugElement: noop, debugContent: noop, logElementDetails: noop,
    extension_settings92: { test: { clickTriggerEnabled: true } },
    extensionName: "test",
    getContext20: () => ({ chat: [] }),
    handlePromptRequest: () => { promptCalls++; },
    toastr: { warning: noop, info: noop, success: noop }
  };
  runInNewContext(block, ctx);

  ctx.showClickActionBubble({ x: 100, y: 100 }, mesText);
  const firstOverlay = body.children[0];
  const buttons = firstOverlay.querySelectorAll(".st-chatu8-click-trigger-button");
  buttons[0].onclick();
  buttons[0].onclick();
  assert.equal(promptCalls, 1);
  assert.equal(buttons[0].disabled, true);
  assert.equal(firstOverlay.style.pointerEvents, "none");

  ctx.showClickActionBubble({ x: 120, y: 120 }, mesText);
  assert.equal((docListeners.get("keydown") || []).length, 1);
  const newOverlay = body.children[body.children.length - 1];
  for (const t of timers.splice(0)) { if (!t.cleared) t.fn(); }
  assert.equal(newOverlay.parentNode, body);
  assert.equal(firstOverlay.parentNode, null);
  assert.equal((docListeners.get("keydown") || []).length, 1);

  const [escFn] = docListeners.get("keydown");
  escFn({ key: "Escape" });
  assert.equal((docListeners.get("keydown") || []).length, 0);
  for (const t of timers.splice(0)) { if (!t.cleared) t.fn(); }
  assert.equal(body.children.length, 0);

  ctx.initClickTriggerMonitor();
  assert.equal(mesText.listeners.get("dblclick").length, 1);
  assert.equal(mesText.listeners.get("touchstart").length, 1);
  assert.equal(mesText.listeners.get("touchend").length, 1);

  ctx.stopClickTriggerMonitor();
  mesText.dispatch("dblclick", { type: "dblclick", clientX: 50, clientY: 50, target: mesText });
  assert.equal(body.children.length, 0);

  ctx.initClickTriggerMonitor();
  assert.equal(mesText.listeners.get("dblclick").length, 1);
  assert.equal(mesText.listeners.get("touchstart").length, 1);
  assert.equal(mesText.listeners.get("touchend").length, 1);
  mesText.dispatch("dblclick", { type: "dblclick", clientX: 50, clientY: 50, target: mesText });
  assert.equal(body.children.length, 1);
});
