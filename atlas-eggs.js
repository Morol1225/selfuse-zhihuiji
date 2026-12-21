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

export async function drawAtlasEggs(api, modal, { getWorldBookConfig, getWorldEntries }, stillCurrent) {
  const scan = modal.querySelector("#fg_quick_scan");
  if (!scan || scan.disabled) throw new Error("图鉴扫描暂不可用，请稍后再试");
  // Initialize the same selections used by the Send Data page before Atlas writes its whitelist.
  const config = getWorldBookConfig();
  const drawn = await api.rollBatch(undefined, "智绘姬悬浮抽取");
  if (!stillCurrent()) throw new Error("同人图鉴已切换，请重新检查彩蛋");
  if (!drawn?.length) throw new Error("未抽到彩蛋，请检查图鉴素材包和抽取权重");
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
  let api, modal, unsubscribe, locked = null, busy = false;
  const getApi = () => window.FanworkAtlasAPI?.egg ?? null;

  function renderDetails() {
    const list = api.getActiveBundle();
    const title = document.createElement("strong");
    title.textContent = list.length ? `当前彩蛋 · ${list.length} 条` : "尚未抽取彩蛋";
    const status = document.createElement("span");
    const cfg = api.getCfg();
    status.textContent = !cfg.enabled ? "注入已关闭" : locked ? "已锁定" : cfg.autoRotateOnImage ? "自动换新" : "手动换新";
    details.querySelector(".st-chatu8-precise-ref-heading").replaceChildren(title, status);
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
    details.querySelector(".ch-egg-list").replaceChildren(...cards);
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
    if (!details.hidden) renderDetails();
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
    const stillCurrent = () => getApi() === target && api === target && modal?.isConnected;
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
    renderDetails();
    showPanel(details.hidden);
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
