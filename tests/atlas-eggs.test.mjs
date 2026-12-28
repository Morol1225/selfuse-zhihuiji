import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawAtlasEggs, eggChanceText, eggDetails, readEggLock, toggleAtlasLock } from "../atlas-eggs.js";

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
    getCfg: () => ({ enabled: true, contentChance: 100 }),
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
  return { api, modal, calls, config, draw: (current = () => true) => drawAtlasEggs(api, modal, options, current) };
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
  const buttons = html.match(/<button[^>]*class="ch-egg-(?:dice|lock|cast-clear)"[^>]*>[\s\S]*?<\/button>/g);
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    assert.doesNotMatch(button, /(draw|gen|redraw|regen|paint|img|生图|重画|画图|插图|刷新)/i);
  }
});

test("manual rolls stop at first nonempty bundle, with exactly one relay scan", async () => {
  const { api, calls, draw } = fixture();
  const items = api.getActiveBundle();
  let attempts = 0;
  api.rollBatch = async count => {
    assert.equal(count, undefined);
    return ++attempts === 5 ? items : [];
  };
  api.getActiveBundle = () => attempts === 5 ? items : [];
  assert.equal(await draw(), items);
  assert.equal(attempts, 5);
  assert.deepEqual(calls, ["config", "sync"]);
});

test("five empty draws keep the relay untouched and never replay a partial history", async () => {
  const { api, draw, calls } = fixture();
  const items = api.getActiveBundle();
  let attempts = 0;
  api.getCfg = () => ({ enabled: true, contentChance: 30, onlyNew: true });
  api.getActiveBundle = () => attempts ? [] : items;
  api.rollBatch = async () => { attempts++; return []; };
  await assert.rejects(draw(), /5 次未抽到.*未覆盖.*概率.*仅抽新增/);
  assert.equal(attempts, 5);
  assert.deepEqual(calls, ["config"]);
});

test("disabled probabilities or outfit sources do not clear the active selection", async () => {
  const { api, draw, calls } = fixture();
  const cfg = { enabled: true, contentChance: 0, outfitChance: 0, personaChance: 0 };
  api.getCfg = () => cfg;
  await assert.rejects(draw(), /均为 0%/);
  Object.assign(cfg, { outfitChance: 60, useCodexOutfits: false, useAtlasOutfits: false });
  await assert.rejects(draw(), /服装来源/);
  assert.deepEqual(calls, ["config", "config"]);
  assert.equal(eggChanceText(cfg), "主题 0% · 服装 60% · 人设 0%");
});

test("chat switches and API errors stop immediately, without another roll or sync", async () => {
  const { api, draw, calls } = fixture();
  let attempts = 0;
  api.rollBatch = async () => { attempts++; return []; };
  await assert.rejects(draw(() => !attempts), /切换/);
  api.rollBatch = async () => { attempts++; throw new Error("IndexedDB"); };
  await assert.rejects(draw(), /IndexedDB/);
  assert.equal(attempts, 2);
  assert.ok(!calls.includes("sync"));
});

test("only an exact single-egg snapshot may be reused after five misses", async () => {
  for (const mode of ["same", "different", "multiple", "changed count"]) {
    const { api, modal, draw, calls } = fixture();
    const [first, second] = api.getActiveBundle();
    let active = mode === "multiple" ? [first, second] : [first];
    const last = { id: first.id, snapshot: first, payload: api.buildPayload(first) };
    if (mode === "different") last.snapshot = { ...first, title: "Different outfit" };
    let reuse = 0, attempts = 0;
    api.getHistory = () => [last];
    api.getActiveBundle = () => active;
    api.rollBatch = async () => { attempts++; return active = []; };
    const query = modal.querySelector;
    const tab = { classList: { contains: () => true } };
    modal.querySelector = selector => {
      switch (selector) {
        case '.fg-tab[data-tab="eggs"]':
        case ".fg-tab.active": return tab;
        case "#fg_egg_history_toggle":
        case "#fg_egg_history_panel": return {};
        case '[data-egg-bundle-cnt="1"].is-picked': return mode === "changed count" ? null : {};
        case '.fg-egg-hist-reuse[data-hidx="0"]':
          return { click() { reuse++; active = [last.snapshot]; } };
        default: return query(selector);
      }
    };
    await assert.rejects(draw(), mode === "same" ? /已复用/ : /未覆盖/);
    assert.equal(reuse, mode === "same" ? 1 : 0);
    assert.equal(attempts, 5);
    assert.deepEqual(calls, ["config"]);
  }
});

test("empty pool and disabled weights have different diagnostics", async () => {
  for (const missing of [true, false]) {
    const { api, modal, draw } = fixture();
    api.rollBatch = async () => [];
    api.getActiveBundle = () => [];
    const query = modal.querySelector;
    const tab = { classList: { contains: () => true } };
    modal.querySelector = selector => {
      if (selector.startsWith(".fg-tab")) return tab;
      if (selector === "#fg_egg_history_toggle") return {};
      if (selector === ".fg-egg-dist-card") return missing ? null : { querySelector: () => null };
      if (selector.includes("data-goto-cloud-center")) return {};
      return query(selector);
    };
    await assert.rejects(draw(), missing ? /云端资源中心/ : /权重与分类管理/);
  }
});

test("bundleSnapshot restores exact multi-egg and single-egg history and reports auto-lock", async () => {
  for (const mode of ["multi-ok", "multi-count-mismatch", "multi-tampered-item", "multi-tampered-payload", "single-bundle"]) {
    const { api, modal, draw, calls } = fixture();
    const [first, second] = api.getActiveBundle();
    const before = mode === "single-bundle" ? [first] : [first, second];
    let active = before.slice();
    const multiPayload = "【本轮彩蛋灵感（共 2 条）】\n使用说明：引导\n\n=== 彩蛋 #1 ===\n"
      + first.title + "\n\n=== 彩蛋 #2 ===\n" + second.title;
    const last = {
      id: first.id,
      snapshot: first,
      bundleSnapshot: mode === "multi-tampered-item" ? [first, { ...second, title: "Moon" }] : before.slice(),
      payload: mode === "single-bundle"
        ? api.buildPayload(first)
        : (mode === "multi-tampered-payload" ? multiPayload.replace(second.title, "Moon") : multiPayload)
    };
    let reuse = 0, attempts = 0;
    api.getHistory = () => [last];
    api.getActiveBundle = () => active;
    api.rollBatch = async () => { attempts++; return active = []; };
    const query = modal.querySelector;
    const tab = { classList: { contains: () => true } };
    modal.querySelector = selector => {
      switch (selector) {
        case '.fg-tab[data-tab="eggs"]':
        case ".fg-tab.active": return tab;
        case "#fg_egg_history_toggle":
        case "#fg_egg_history_panel": return {};
        case `[data-egg-bundle-cnt="${before.length}"].is-picked`:
          return mode === "multi-count-mismatch" ? null : {};
        case '.fg-egg-hist-reuse[data-hidx="0"]':
          return { click() { reuse++; active = last.bundleSnapshot.slice(); } };
        default: return query(selector);
      }
    };
    const expectReuse = mode === "multi-ok" || mode === "single-bundle";
    await assert.rejects(draw(), expectReuse ? /已复用上次彩蛋并自动锁定/ : /未覆盖/);
    assert.equal(reuse, expectReuse ? 1 : 0);
    assert.equal(attempts, 5);
    assert.deepEqual(calls, ["config"]);
  }
});
