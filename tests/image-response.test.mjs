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
