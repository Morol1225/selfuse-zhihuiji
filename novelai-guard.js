// No prompts, account IDs or API credentials are persisted. Tabs on one origin
// share one rate limit, even when they use different NovelAI gateways.
export const GUARD_KEY = "st-chatu8:nai-guard:v1";

export function retryAfterMs(header, now = Date.now()) {
  const value = header?.trim();
  if (value) {
    const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    if (Number.isSafeInteger(ms) && ms >= 0 && Number.isSafeInteger(now + ms)) return ms;
  }
  return 60000;
}

export function delayWithSignal(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export function createNovelAIGuard({ interval, log, onChange = () => {}, onPause = () => {},
  locks = globalThis.navigator?.locks, fetchImpl = (...args) => fetch(...args),
  now = Date.now, wait = delayWithSignal, storage = () => globalThis.localStorage }) {
  let state = { until: 0, streak: 0, reason: "" };
  let sent = 0, failed = 0;
  let store;
  try { store = storage(); } catch { /* restricted storage */ }
  function read() {
    if (store) {
      try {
        const saved = JSON.parse(store.getItem(GUARD_KEY));
        if (Number.isSafeInteger(saved?.until) && Number.isInteger(saved.streak)
            && ["", "rate", "errors", "proxy"].includes(saved.reason)) state = saved;
      } catch { store = null; }
    }
    return state;
  }
  function save(next) {
    state = next;
    try { store?.setItem(GUARD_KEY, JSON.stringify(state)); } catch { store = null; }
    onChange();
  }
  function status() {
    const { until, reason, streak } = read();
    return { reason, streak, remaining: Math.max(0, until - now()), sent, failed,
      shared: !!(locks?.request && store) };
  }
  function resume() {
    const { reason, remaining } = status();
    if (!reason || remaining) return false;
    save({ until: 0, reason: "", streak: 0 });
    return true;
  }
  async function ready(signal) {
    for (;;) {
      signal.throwIfAborted();
      const { reason, remaining } = status();
      if (!reason && !remaining) return;
      await wait(reason ? 500 : Math.min(remaining, 60000), signal);
    }
  }
  const cooldown = () => now() + Math.max(0, parseInt(interval(), 10) || 0);

  // Caller holds the page's FIFO lock. Take the origin lock before reading
  // the deadline, and keep both until the response body has been consumed.
  async function run(signal, work, requestId) {
    async function execute() {
      await ready(signal);
      signal.throwIfAborted();
      let attempts = 0, success = false, limitedUntil = null, opaqueProxyError = false;
      const label = requestId ? `[NovelAI][${requestId}]` : "[NovelAI]";
      async function post(url, options) {
        // Only explicit route / format rejections may lead to another POST.
        if (attempts) {
          const delay = cooldown() - now();
          if (delay > 0) await wait(delay, signal);
        }
        signal.throwIfAborted();
        attempts++;
        sent++;
        onChange();
        let progressTimer;
        const startedAt = now();
        if (log) {
          log(`${label} 发起第 ${attempts} 次生图 POST，本页累计 ${sent} 次，等待响应。`);
          progressTimer = setInterval(() => {
            if (signal.aborted) return;
            const seconds = Math.floor((now() - startedAt) / 1000);
            log(`${label} 第 ${attempts} 次请求已等待 ${seconds} 秒，仍在等待同一响应。`);
          }, 30000);
        }
        let response;
        try {
          response = await fetchImpl(url, { ...options, signal, redirect: "error" });
        } finally {
          clearInterval(progressTimer);
        }
        if (response.status === 429) {
          limitedUntil = now() + retryAfterMs(response.headers.get("Retry-After"), now());
        } else if (url === "/api/novelai/generate-image" && response.status >= 500) {
          // Some SillyTavern versions map every upstream error, including 429, to 500.
          opaqueProxyError = true;
          limitedUntil = now() + retryAfterMs(response.headers.get("Retry-After"), now());
        }
        return response;
      }
      try {
        const result = await work(post);
        success = true;
        return result;
      } finally {
        if (attempts) {
          const previous = read();
          const cancelled = signal.aborted && signal.reason?.name === "AbortError";
          const failure = limitedUntil !== null || (!success && !cancelled);
          if (failure) failed++;
          const streak = failure ? previous.streak + 1 : success ? 0 : previous.streak;
          const reason = opaqueProxyError ? "proxy" : limitedUntil !== null ? "rate" : streak >= 3 ? "errors" : "";
          save({ reason, streak, until: Math.max(cooldown(), limitedUntil || 0) });
          if (reason) onPause(reason);
          const outcome = success ? "成功" : cancelled ? "已取消" : "失败";
          log?.(`${label} 任务${outcome}，本次生图共发起 ${attempts} 次 POST。`);
        }
      }
    }
    return locks?.request ? locks.request(GUARD_KEY, { signal }, execute) : execute();
  }
  return { run, status, resume };
}

// A lost response can mean that a paid generation already started.
// Only retry an explicit rejection of the endpoint or upload format.
export async function submitNovelAI({ candidates, post = fetch, signal, headers, body,
  preciseReferenceUpload, log = () => {} }) {
  for (const [index, url] of candidates.entries()) {
    log(`候选端点: ${url}`);
    let response;
    try {
      response = await post(url, { method: "POST", headers, body, signal });
      if (response.status === 415 && preciseReferenceUpload?.toJson) {
        await response.body?.cancel().catch(() => {});
        log("接口拒绝 multipart（HTTP 415），改用 JSON 发送同一组参考图。");
        response = await post(url, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: await preciseReferenceUpload.toJson(), signal
        });
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      const detail = preciseReferenceUpload ? `V5 精准参考（${preciseReferenceUpload.summary}）` : "";
      throw new Error(`${detail}请求未收到响应，服务端可能已受理，未自动重发。${error.message}`, { cause: error });
    }
    if (index + 1 < candidates.length && [404, 405].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      log(`端点返回 HTTP ${response.status}，尝试下一个候选地址。`);
      continue;
    }
    if (response.ok && /text\/html/i.test(response.headers.get("content-type") || "")) {
      throw new Error("接口返回了网页，请检查站点地址。为避免重复计费，未自动重发。");
    }
    return { response, url };
  }
  throw new Error("没有可用的 NovelAI 请求端点");
}
