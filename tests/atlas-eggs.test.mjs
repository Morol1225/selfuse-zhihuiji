import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawAtlasEggs, eggDetails, readEggLock, toggleAtlasLock } from "../atlas-eggs.js";

const book = "【同人图鉴_动态绿灯】";

function fixture() {
  const calls = [];
  const items = [{ id: "a", title: "Rain" }, { id: "b", title: "Sun" }];
  const history = [];
  const config = { worldBookSelections: { [book]: true }, worldEntrySelections: { [book]: { 1: true, 2: "always" } } };
  const modal = {
    querySelector(selector) {
      if (selector !== "#fg_quick_scan") return null;
      return { click() {
        calls.push("sync");
        history.unshift({ id: "a", payload: "Rain\nSun" });
      } };
    }
  };
  const api = {
    async rollBatch(count) {
      assert.equal(count, undefined); // Atlas owns the count and weights
      calls.push("draw");
      return items;
    },
    getHistory: () => history,
    getActiveBundle: () => items,
    buildPayload: item => "header\nguide\n" + item.title
  };
  const options = {
    getWorldBookConfig() { calls.push("config"); return config; },
    getWorldEntries: async () => [{ key: ["__同人图鉴_生图彩蛋__"], uid: 2, content: "Rain\nSun" }]
  };
  return { api, calls, config, draw: () => drawAtlasEggs(api, modal, options, () => true) };
}

test("one draw preserves the full Atlas bundle and syncs after initializing the whitelist", async () => {
  const { draw, calls } = fixture();
  assert.deepEqual((await draw()).map(x => x.title), ["Rain", "Sun"]);
  assert.deepEqual(calls, ["config", "draw", "sync"]);
});

test("a selected character in the book cannot mask an unselected egg", async () => {
  const { draw, config } = fixture();
  config.worldEntrySelections[book][2] = "force";
  await assert.rejects(draw(), /未确认同步/);
});

test("an empty draw is never synced, and a superseded draw never reports success", async () => {
  const first = fixture();
  first.api.rollBatch = async () => [];
  await assert.rejects(first.draw(), /未抽到/);
  assert.ok(!first.calls.includes("sync"));
  const second = fixture();
  second.api.getActiveBundle = () => [{ id: "changed" }];
  await assert.rejects(second.draw(), /再次轮换/);
});

test("lock uses Atlas state and restores the prior hidden tab, even on an unknown label", async () => {
  let inEggs = false;
  let clicks = 0;
  const button = {
    textContent: "锁定",
    click() {
      clicks++;
      this.textContent = readEggLock(this) ? "锁定" : "已锁定";
    }
  };
  const tab = { click: () => { inEggs = true; }, classList: { contains: () => inEggs } };
  const previous = { isConnected: true, click: () => { inEggs = false; } };
  const modal = { querySelector: s => s === ".fg-tab.active" ? previous : s === "#fg_egg_lock_btn" ? button : tab };
  assert.equal(await toggleAtlasLock(modal, () => true), true);
  assert.equal(inEggs, false);
  assert.equal(await toggleAtlasLock(modal, () => true), false);
  button.textContent = "unknown";
  await assert.rejects(toggleAtlasLock(modal, () => true), /无法识别/);
  assert.equal(clicks, 2);
  assert.equal(inEggs, false);
});

test("details cover both multi-character and modifier-only eggs", () => {
  assert.deepEqual(eggDetails({ skipContent: true, outfitMods: [{ title: "coat" }, { title: "hat" }],
    personaMod: { title: "knight" } }), [["服装", "coat · hat"], ["人设", "knight"]]);
});

test("the Atlas 6.6.1 capture handler does not mistake shortcut clicks for image requests", () => {
  const html = readFileSync(new URL("../settings.html", import.meta.url), "utf8");
  const buttons = html.match(/<button[^>]*class="ch-egg-(?:dice|lock)"[^>]*>/g);
  assert.equal(buttons.length, 2);
  for (const button of buttons) {
    assert.doesNotMatch(button, /(draw|gen|redraw|regen|paint|img|生图|重画|画图|插图|刷新)/i);
  }
});
