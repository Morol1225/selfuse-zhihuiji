import { parseEggCastRoster } from "./egg-cast.js";

// Fanwork Atlas 6.6.1 exposes draws and snapshots, but not lock state or relay writes.
const MODAL = "st_fanwork_greenlight_v1_modal";
const BOOK = "【同人图鉴_动态绿灯】";

export function readEggLock(button) {
  const text = button?.textContent?.trim();
  return text === "已锁定" ? true : text === "锁定" ? false : null;
}

export function eggDetails(egg) {
  const parts = [];
  if (!egg.skipContent && egg.tags) parts.push(["主题", egg.tags]);
  for (const [field, label] of [["outfit", "服装"], ["persona", "人设"]]) {
    const mods = egg[field + "Mods"];
    const items = mods?.length ? mods : [egg[field + "Mod"]];
    const names = items.map(item => item?.title || item?.tags).filter(Boolean);
    if (names.length) parts.push([label, names.join(" · ")]);
  }
  return parts;
}

async function waitFor(check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  do {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return null;
}

// Use the actual lock, including when the Atlas panel is closed. Its egg tab is
// lazy and replaces its controls asynchronously after every state change.
export async function toggleAtlasLock(modal, stillCurrent) {
  const tab = modal.querySelector('.fg-tab[data-tab="eggs"]');
  const previous = modal.querySelector(".fg-tab.active");
  const control = () => modal.querySelector("#fg_egg_lock_btn");
  if (!tab || !previous) throw new Error("找不到图鉴彩蛋页，请检查图鉴版本");
  const switched = previous !== tab;
  if (switched) tab.click();
  try {
    const currentButton = () => {
      if (!stillCurrent() || !tab.classList.contains("active")) throw new Error("图鉴页面已切换，请重新确认锁定状态");
      return control();
    };
    const button = await waitFor(currentButton);
    const before = readEggLock(button);
    if (before === null) throw new Error("无法识别图鉴锁定按钮，请在图鉴中操作");
    button.click();
    const changed = await waitFor(() => readEggLock(currentButton()) === !before);
    if (!changed) throw new Error("未能确认锁定状态，请在图鉴中检查");
    return !before;
  } finally {
    if (switched && previous.isConnected && tab.classList.contains("active")) previous.click();
  }
}

const MAX_DRAWS = 5;

function eggChances(cfg) {
  const clamp = value => Math.min(100, Math.max(0, Number(value) || 0));
  return [clamp(cfg.contentChance ?? 100), clamp(cfg.outfitChance), clamp(cfg.personaChance)];
}

export function eggChanceText(cfg) {
  const [content, outfit, persona] = eggChances(cfg);
  return `主题 ${content}% · 服装 ${outfit}% · 人设 ${persona}%` + (cfg.onlyNew ? " · 仅抽新增" : "");
}

function eggPayloadBody(api, item) {
  return api.buildPayload(item).split("\n").slice(2).join("\n").trim();
}

function bundleMatches(api, actual, expected) {
  return Array.isArray(actual) && Array.isArray(expected) && expected.length > 0
    && actual.length === expected.length
    && expected.every((item, i) => String(actual[i]?.id) === String(item?.id)
      && api.buildPayload(actual[i]).trim() === api.buildPayload(item).trim());
}

// Atlas 6.8.4 clears its active bundle on an empty roll and only stores one
// snapshot. Atlas 6.14.3+ adds bundleSnapshot for 1-5 eggs and auto-locks reuse.
async function reuseLastEgg(api, modal, before, stillCurrent) {
  const none = { restored: false, autoLocked: false };
  if (!before.length || before.length > 5) return none;
  const last = api.getHistory()[0];
  if (!last || String(last.id) !== String(before[0]?.id)) return none;
  const hasBundleSnapshot = Array.isArray(last.bundleSnapshot) && last.bundleSnapshot.length > 0;
  const saved = hasBundleSnapshot ? last.bundleSnapshot : (before.length === 1 && last.snapshot ? [last.snapshot] : null);
  if (!saved || !bundleMatches(api, saved, before)) return none;
  const rawPayload = String(last.payload || "").trim();
  if (before.length === 1) {
    if (rawPayload !== api.buildPayload(before[0]).trim()) return none;
  } else {
    const sections = rawPayload.split(/^=== 彩蛋 #\d+ ===\s*$/m).slice(1);
    const expectedBodies = before.map(item => eggPayloadBody(api, item));
    if (sections.length !== before.length || !expectedBodies.every((body, i) => body && sections[i].trim() === body)) return none;
  }
  const toggle = () => modal.querySelector("#fg_egg_history_toggle");
  const openedHere = !modal.querySelector("#fg_egg_history_panel");
  if (openedHere) toggle()?.click();
  try {
    const button = await waitFor(() => !stillCurrent() || modal.querySelector('.fg-egg-hist-reuse[data-hidx="0"]'), 1500);
    if (!button || !stillCurrent() || api.getHistory()[0] !== last || api.getActiveBundle().length
        || !api.getCfg().enabled || !modal.querySelector(`[data-egg-bundle-cnt="${before.length}"].is-picked`)) return none;
    button.click();
    const restored = bundleMatches(api, api.getActiveBundle(), before)
      || Boolean(await waitFor(() => !stillCurrent() || bundleMatches(api, api.getActiveBundle(), before), 500));
    if (!restored || !stillCurrent() || !bundleMatches(api, api.getActiveBundle(), before)) return none;
    const autoLocked = readEggLock(modal.querySelector("#fg_egg_lock_btn")) === true || hasBundleSnapshot;
    return { restored: true, autoLocked };
  } finally {
    if (openedHere && stillCurrent() && modal.querySelector("#fg_egg_history_panel")) toggle()?.click();
  }
}

async function emptyDrawMessage(api, modal, before, stillCurrent) {
  const cfg = api.getCfg();
  const chances = eggChances(cfg);
  let hint = chances.includes(100)
    ? "请检查参与抽取的素材包、分类权重和屏蔽项"
    : "可能是本轮概率未命中，建议把主题内容调至 100% 并检查参与抽取的素材";
  let reuse = { restored: false, autoLocked: false };
  // The public API has no pool counts. Read Atlas's own distribution on
  // failure only, without accessing its database or modifying its weights.
  const tab = modal.querySelector('.fg-tab[data-tab="eggs"]');
  const previous = modal.querySelector(".fg-tab.active");
  if (tab && previous) {
    const active = () => stillCurrent() && tab.classList.contains("active");
    if (tab !== previous) tab.click();
    try {
      await waitFor(() => !active() || modal.querySelector("#fg_egg_history_toggle"), 2000);
      if (active()) {
        const dist = modal.querySelector(".fg-egg-dist-card");
        if (dist && !dist.querySelector(".fg-egg-dist-seg")) hint = "图鉴彩蛋包没有参与抽取的条目，请检查「权重与分类管理」";
        else if (!dist && modal.querySelector("#fg_pane_eggs [data-goto-cloud-center]")) hint = "本地彩蛋包不可用，请在图鉴「云端资源中心」同步";
        reuse = await reuseLastEgg(api, modal, before, active);
      }
    } finally {
      if (tab !== previous && previous.isConnected && active()) previous.click();
    }
  }
  if (!stillCurrent()) return "图鉴或聊天已切换，已停止抽取";
  const result = reuse.restored
    ? (reuse.autoLocked ? "，已复用上次彩蛋并自动锁定（如需继续轮换请先解锁）" : "，已复用上次彩蛋")
    : before.length && !api.getActiveBundle().length ? "，未覆盖原世界书，图鉴待命彩蛋已清空" : "";
  return `连续 ${MAX_DRAWS} 次未抽到彩蛋${result}。${hint}${cfg.onlyNew ? "，可尝试关闭「仅抽新增」" : ""}。`;
}

async function rollWithRetries(api, modal, stillCurrent) {
  const before = api.getActiveBundle();
  for (let i = 0; i < MAX_DRAWS; i++) {
    if (!stillCurrent()) throw new Error("图鉴或聊天已切换，已停止抽取");
    const cfg = api.getCfg();
    if (!cfg.enabled) throw new Error("请先在同人图鉴的彩蛋页开启「彩蛋注入」");
    const [content, outfit, persona] = eggChances(cfg);
    if (!content && !persona && !outfit) throw new Error("三项抽取概率均为 0%，请在图鉴彩蛋页开启至少一项");
    if (!content && !persona && cfg.useCodexOutfits === false && cfg.useAtlasOutfits === false) {
      throw new Error("当前只抽服装，但两个服装来源均已关闭，请在图鉴彩蛋页启用服装来源");
    }
    const drawn = await api.rollBatch(undefined, "智绘姬悬浮抽取");
    if (!stillCurrent()) throw new Error("图鉴或聊天已切换，已停止抽取");
    if (!Array.isArray(drawn)) throw new Error("图鉴抽取接口返回异常，请检查图鉴版本");
    if (drawn.length) return drawn;
    if (api.getActiveBundle().length) throw new Error("未抽到新彩蛋，图鉴已有待命彩蛋，已停止补抽");
  }
  throw new Error(await emptyDrawMessage(api, modal, before, stillCurrent));
}

export async function drawAtlasEggs(api, modal, { getWorldBookConfig, getWorldEntries }, stillCurrent) {
  const scan = modal.querySelector("#fg_quick_scan");
  if (!scan || scan.disabled) throw new Error("图鉴扫描暂不可用，请稍后再试");
  // Initialize the same selections used by the Send Data page before Atlas writes its whitelist.
  const config = getWorldBookConfig();
  const drawn = await rollWithRetries(api, modal, stillCurrent);
  if (scan.disabled || !api.getCfg().enabled) throw new Error("已抽取，图鉴扫描或彩蛋注入已关闭，未同步");
  scan.click();
  modal.querySelector('.fg-tab.active[data-tab="eggs"]')?.click();
  const expected = drawn.map(item => api.buildPayload(item).split("\n").slice(2).join("\n").trim());
  const record = await waitFor(() => {
    if (!stillCurrent()) throw new Error("同人图鉴已切换，请重新检查彩蛋");
    const current = api.getActiveBundle();
    if (!current.length || current.some((item, i) => item.id !== drawn[i]?.id) || current.length !== drawn.length) {
      throw new Error("图鉴已再次轮换，请长按骰子查看当前彩蛋");
    }
    const latest = api.getHistory()[0];
    return latest && String(latest.id) === String(drawn[0].id)
      && expected.every(part => latest.payload?.includes(part)) && latest;
  });
  // A history item confirms the write, not that the egg itself is selected.
  // A character entry in the same book can be selected independently.
  const entries = record && await getWorldEntries(BOOK);
  const entry = Object.values(entries || {}).find(row => row.key?.includes("__同人图鉴_生图彩蛋__")
    && row.content?.trim() === record.payload);
  const selected = entry && await waitFor(() => config.worldBookSelections?.[BOOK]
    && config.worldEntrySelections?.[BOOK]?.[entry.uid], 1500);
  if (!stillCurrent() || !entry || entry.disable || ![true, "always", "always_bypass"].includes(selected)) {
    throw new Error("已抽取，未确认同步。请检查图鉴「自动勾智绘姬白名单」和发送数据中的动态绿灯世界书");
  }
  return drawn;
}

export function initAtlasEggs(shortcut, options) {
  const { refresh, showPanel, notify } = options;
  const bar = shortcut.querySelector(".ch-egg-bar");
  const draw = bar.querySelector(".ch-egg-dice");
  const lock = bar.querySelector(".ch-egg-lock");
  const details = shortcut.querySelector(".ch-egg-details");
  const castToggle = details.querySelector(".ch-egg-cast-toggle");
  const castBox = details.querySelector(".ch-egg-cast-box");
  const castInput = details.querySelector(".ch-egg-cast-input");
  const castClear = details.querySelector(".ch-egg-cast-clear");
  const castChips = details.querySelector(".ch-egg-cast-chips");
  const castHint = details.querySelector(".ch-egg-cast-hint");
  let api, modal, unsubscribe, locked = null, busy = false;
  let candidatePool = [], candidateSeq = 0;
  const getApi = () => window.FanworkAtlasAPI?.egg ?? null;

  function updateCastHint(roster) {
    if (castClear) castClear.hidden = !roster.length;
    if (castHint) {
      castHint.textContent = roster.length
        ? `已指定 ${roster.length} 人轮换单人彩蛋（未出场也可作番外），多人彩蛋保留原规则。`
        : "留空按本层出场轮换；指定后仅限单人彩蛋，未出场也可作番外。";
    }
  }

  function renderCastChips(roster = options.getCastRoster?.() || []) {
    if (!castChips) return;
    const selected = new Set(roster);
    const allNames = [...new Set([...candidatePool, ...roster])];
    castChips.hidden = !allNames.length;
    castChips.replaceChildren(...allNames.map(name => {
      const label = document.createElement("label");
      label.className = "ch-egg-cast-chip";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = selected.has(name);
      const text = document.createElement("span");
      text.textContent = name;
      box.addEventListener("change", () => {
        const cur = parseEggCastRoster(castInput ? castInput.value : options.getCastRoster?.());
        const next = box.checked
          ? (cur.includes(name) ? cur : [...cur, name])
          : cur.filter(item => item !== name);
        options.setCastRoster?.(next);
        if (castInput) castInput.value = next.join("、");
        updateCastHint(next);
        renderCastChips(next);
        options.onLayout?.();
      });
      label.append(box, text);
      return label;
    }));
  }

  function syncCastControls(refreshCandidates = false) {
    const enabled = options.getCastRotation();
    if (castToggle) castToggle.checked = enabled;
    if (castBox) castBox.hidden = !enabled;
    const roster = parseEggCastRoster(options.getCastRoster?.());
    if (castInput && document.activeElement !== castInput) {
      castInput.value = roster.join("、");
    }
    updateCastHint(roster);
    if (!enabled) return;
    renderCastChips(roster);
    if (refreshCandidates && options.getCastCandidates) {
      const seq = ++candidateSeq;
      const chat = options.getChatKey?.();
      Promise.resolve(options.getCastCandidates()).then(names => {
        if (seq !== candidateSeq || options.getChatKey?.() !== chat) return;
        candidatePool = parseEggCastRoster(names);
        renderCastChips(parseEggCastRoster(options.getCastRoster?.()));
        options.onLayout?.();
      }).catch(() => {});
    }
  }

  castToggle?.addEventListener("change", () => {
    options.setCastRotation(castToggle.checked);
    syncCastControls(castToggle.checked);
    options.onLayout?.();
    notify("success", castToggle.checked ? "已开启彩蛋主演轮换，下次生成标签生效" : "已关闭彩蛋主演轮换");
  });
  castInput?.addEventListener("input", () => {
    const next = parseEggCastRoster(castInput.value);
    options.setCastRoster?.(next);
    updateCastHint(next);
    if (castChips) {
      const selected = new Set(next);
      for (const chip of castChips.querySelectorAll(".ch-egg-cast-chip")) {
        const box = chip.querySelector("input");
        const name = chip.querySelector("span")?.textContent || "";
        if (box) box.checked = selected.has(name);
      }
    }
  });
  castInput?.addEventListener("blur", () => {
    const next = parseEggCastRoster(castInput.value);
    castInput.value = next.join("、");
    options.setCastRoster?.(next);
    updateCastHint(next);
    renderCastChips(next);
    options.onLayout?.();
  });
  castInput?.addEventListener("keydown", event => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      castInput.blur();
    }
  });
  castClear?.addEventListener("click", () => {
    options.setCastRoster?.([]);
    if (castInput) castInput.value = "";
    updateCastHint([]);
    renderCastChips([]);
    options.onLayout?.();
  });

  function renderDetails(refreshCandidates = false) {
    syncCastControls(refreshCandidates);
    const list = api.getActiveBundle();
    const title = document.createElement("strong");
    title.textContent = list.length ? `当前彩蛋 · ${list.length} 条` : "尚未抽取彩蛋";
    const status = document.createElement("span");
    const cfg = api.getCfg();
    status.textContent = !cfg.enabled ? "注入已关闭" : locked ? "已锁定" : cfg.autoRotateOnImage ? "自动换新" : "手动换新";
    details.querySelector(".st-chatu8-precise-ref-heading").replaceChildren(title, status);
    const chances = document.createElement("section");
    chances.textContent = eggChanceText(cfg);
    const cards = list.map(egg => {
      const card = document.createElement("section");
      const name = document.createElement("strong");
      name.textContent = egg.title || "未命名彩蛋";
      card.append(name);
      for (const [label, content] of eggDetails(egg)) {
        const row = document.createElement("p");
        row.textContent = `${label} · ${content}`;
        card.append(row);
      }
      return card;
    });
    details.querySelector(".ch-egg-list").replaceChildren(chances, ...cards);
  }

  function update() {
    if (!api) return;
    locked = readEggLock(modal.querySelector("#fg_egg_lock_btn")) ?? locked;
    // Atlas watches button titles and class names for “draw”, “gen” and similar
    // keywords. Keep these labels static so a click cannot roll twice.
    draw.title = "抽取彩蛋 · 长按查看详情";
    lock.title = locked === null ? "锁定或解锁当前彩蛋" : locked ? "解锁当前彩蛋" : "锁定当前彩蛋";
    lock.setAttribute("aria-pressed", locked === null ? "mixed" : String(locked));
    lock.firstElementChild.className = "fa-solid " + (locked ? "fa-lock" : "fa-lock-open");
    if (!details.hidden) renderDetails(false);
  }

  const panelObserver = new MutationObserver(update);
  function connect() {
    const next = getApi();
    const root = document.getElementById(MODAL);
    if (next === api && modal === root) return;
    panelObserver.disconnect();
    unsubscribe?.();
    unsubscribe = null;
    api = null;
    locked = null;
    modal = root;
    const compatible = root && ["getCfg", "getActiveBundle", "rollBatch", "buildPayload", "getHistory", "onRotate"]
      .every(name => typeof next?.[name] === "function");
    bar.hidden = !compatible;
    if (compatible) {
      api = next;
      const pane = modal.querySelector("#fg_pane_eggs");
      if (pane) panelObserver.observe(pane, { childList: true });
      unsubscribe = api.onRotate(update);
      update();
    }
    refresh();
  }
  // Native extension and Tavern Helper both publish the API on the main window.
  const hostObserver = new MutationObserver(() => {
    if (shortcut.isConnected) connect();
    else {
      hostObserver.disconnect();
      panelObserver.disconnect();
      unsubscribe?.();
    }
  });
  hostObserver.observe(document.documentElement, { childList: true });
  hostObserver.observe(document.body, { childList: true });
  connect();

  async function act(isDraw) {
    if (busy || !api) return;
    const target = api;
    const chat = options.getChatKey?.();
    const stillCurrent = () => getApi() === target && api === target && modal?.isConnected && options.getChatKey?.() === chat;
    showPanel(false);
    busy = true;
    bar.setAttribute("aria-busy", "true");
    draw.disabled = lock.disabled = true;
    try {
      if (!api.getCfg().enabled) throw new Error("请先在同人图鉴的彩蛋页开启「彩蛋注入」");
      if (isDraw) {
        const list = await drawAtlasEggs(target, modal, options, stillCurrent);
        notify("success", `抽到彩蛋 · ${list.map(item => item.title || "未命名").join(" / ")}`);
      } else {
        if (!api.getActiveBundle().length && !locked) throw new Error("请先点骰子抽取彩蛋");
        locked = await toggleAtlasLock(modal, stillCurrent);
        notify("success", locked ? "已锁定当前彩蛋" : "已解锁当前彩蛋");
      }
    } catch (err) {
      notify("warning", err.message || "无法操作彩蛋，请检查同人图鉴");
    } finally {
      busy = false;
      draw.disabled = lock.disabled = false;
      bar.setAttribute("aria-busy", "false");
      update();
    }
  }

  let hold, suppressClick = false;
  function preview() {
    if (!api || busy) return;
    const opening = details.hidden;
    if (opening) renderDetails(true);
    showPanel(opening);
  }
  draw.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    hold = setTimeout(() => {
      suppressClick = true;
      preview();
    }, 500);
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
    draw.addEventListener(type, () => clearTimeout(hold));
  }
  draw.addEventListener("contextmenu", event => event.preventDefault());
  draw.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      preview();
    }
  });
  draw.addEventListener("click", event => {
    if (suppressClick && event.detail) return;
    if (!details.hidden) showPanel(false);
    else act(true);
  });
  lock.addEventListener("click", () => act(false));
}
