export const STREAM_IDLE_TIMEOUT_MS = 18e4;

export function createAbortError(message = "Request aborted") {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isNonRetryableError(error, signal = null, ctx = null) {
  if (ctx?.settled || ctx?.abortReason || signal?.aborted) {
    return true;
  }
  if (!error) return false;
  if (error.name === "AbortError" || error.message?.includes("aborted") || error.message?.includes("Request aborted")) {
    return true;
  }
  const errorMsg = error.message || String(error);
  const lower = errorMsg.toLowerCase();
  if (errorMsg.includes("未配置")) {
    return true;
  }
  if (lower.includes("401") || lower.includes("403") || lower.includes("unauthorized") || lower.includes("forbidden") || lower.includes("invalid_api_key") || lower.includes("invalid api key")) {
    return true;
  }
  if (lower.includes("insufficient_quota") || lower.includes("quota") || lower.includes("balance") || lower.includes("credit") || lower.includes("欠费") || lower.includes("额度不足")) {
    return true;
  }
  return false;
}

export function shouldRetryError(error, attempt, maxRetries, signal = null, ctx = null) {
  if (attempt >= maxRetries) return false;
  if (isNonRetryableError(error, signal, ctx)) return false;
  return true;
}

function cancelResponseBodySafely(response) {
  try {
    if (response?.body && !response.body.locked && typeof response.body.cancel === "function") {
      Promise.resolve(response.body.cancel()).catch(() => {});
    }
  } catch (_e) {
  }
}

export async function readResponseTextWithAbort(response, { signal = null, checkAborted = null } = {}) {
  try {
    checkAborted?.();
  } catch (err) {
    cancelResponseBodySafely(response);
    throw err;
  }
  if (!signal) {
    return await response.text();
  }
  if (signal.aborted) {
    cancelResponseBodySafely(response);
    throw createAbortError();
  }
  let onAbort = null;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => {
      cancelResponseBodySafely(response);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([response.text(), abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export function extractNonStreamingReply(responseData, {
  isToolCallEnabled = false,
  syntheticToolName = "",
  toolFields = null,
  normalizeNonStreamingToolCall = null
} = {}) {
  if (typeof normalizeNonStreamingToolCall === "function" && (isToolCallEnabled || responseData?.choices?.[0]?.message?.tool_calls)) {
    const normResult = normalizeNonStreamingToolCall(responseData, syntheticToolName, toolFields);
    if (normResult?.matched || normResult?.content) {
      return normResult.content || "";
    }
  }
  const reasoning = responseData?.choices?.[0]?.message?.reasoning_content || "";
  const content = responseData?.choices?.[0]?.message?.content || "";
  return reasoning ? reasoning + "\n\n" + content : content;
}

export async function readLLMStreamResponse(response, {
  isVertexChannel = false,
  targetModel = "",
  isToolCallEnabled = false,
  syntheticToolName = "",
  toolFields = null,
  updateResultUI = null,
  signal = null,
  checkAborted = null,
  isAborted = null,
  idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS,
  createThrottledUI = null,
  createStreamToolCallParser = null,
  convertVertexSSEToOpenAIChunk = null,
  convertVertexToOpenAIResponse = null,
  normalizeNonStreamingToolCall = null,
  extractApiErrorMessage = null,
  parseJsonResponseSafely = null,
  hasApiErrorPayload = null
} = {}) {
  const abortedNow = () => Boolean(signal?.aborted || isAborted?.());
  const formatErr = (payload) => typeof extractApiErrorMessage === "function"
    ? extractApiErrorMessage(response, payload)
    : (typeof payload === "string" ? payload : JSON.stringify(payload));
  const checkErr = (data) => typeof hasApiErrorPayload === "function" ? hasApiErrorPayload(data) : false;

  checkAborted?.();
  const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
  const isJsonContentType = contentType.includes("application/json") && !contentType.includes("text/event-stream");
  if (isJsonContentType || !response.body || typeof response.body.getReader !== "function") {
    const rawData = typeof parseJsonResponseSafely === "function"
      ? await parseJsonResponseSafely(response)
      : JSON.parse(await readResponseTextWithAbort(response, { signal, checkAborted }));
    checkAborted?.();
    if (checkErr(rawData)) {
      throw new Error(formatErr(rawData));
    }
    const responseData = isVertexChannel && typeof convertVertexToOpenAIResponse === "function"
      ? convertVertexToOpenAIResponse(rawData, targetModel)
      : rawData;
    if (checkErr(responseData)) {
      throw new Error(formatErr(responseData));
    }
    const fallbackReply = extractNonStreamingReply(responseData, {
      isToolCallEnabled,
      syntheticToolName,
      toolFields,
      normalizeNonStreamingToolCall
    });
    if (fallbackReply && typeof updateResultUI === "function" && !abortedNow()) {
      updateResultUI(fallbackReply);
    }
    return fallbackReply;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let reply = "";
  let hasReasoning = false;
  let reasoningEnded = false;
  let parsedSseEventCount = 0;
  let nonSseText = "";
  let currentSseEvent = "";
  const streamToolCallParser = typeof createStreamToolCallParser === "function"
    ? createStreamToolCallParser(syntheticToolName, toolFields)
    : null;
  const safeUpdateResultUI = typeof updateResultUI === "function" ? (text) => {
    if (abortedNow()) return;
    updateResultUI(text);
  } : null;
  const throttledUI = typeof createThrottledUI === "function"
    ? createThrottledUI(safeUpdateResultUI, 120)
    : {
      update: (text) => safeUpdateResultUI?.(text),
      flush: () => {},
      cancel: () => {}
    };
  const streamRespId = `chatcmpl-${Date.now()}`;
  const streamCreated = Math.floor(Date.now() / 1e3);
  let pendingReject = null;

  const cancelReaderSafely = () => {
    try {
      Promise.resolve(reader.cancel()).catch(() => {});
    } catch (_cancelErr) {
    }
  };

  const onAbort = () => {
    throttledUI.cancel();
    cancelReaderSafely();
    if (pendingReject) {
      const rejectFn = pendingReject;
      pendingReject = null;
      rejectFn(createAbortError());
    }
  };

  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const readNextChunk = () => {
    checkAborted?.();
    let idleTimer = null;
    return new Promise((resolve, reject) => {
      let doneFlag = false;
      const clearTimer = () => {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };
      pendingReject = (err) => {
        if (doneFlag) return;
        doneFlag = true;
        clearTimer();
        reject(err);
      };
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          if (doneFlag) return;
          doneFlag = true;
          pendingReject = null;
          cancelReaderSafely();
          const sec = Math.round(idleTimeoutMs / 1e3);
          reject(new Error(`流式响应超过 ${sec} 秒未收到任何数据，连接可能已被上游或代理断开`));
        }, idleTimeoutMs);
      }
      reader.read().then(
        (result) => {
          if (doneFlag) return;
          doneFlag = true;
          pendingReject = null;
          clearTimer();
          resolve(result);
        },
        (err) => {
          if (doneFlag) return;
          doneFlag = true;
          pendingReject = null;
          clearTimer();
          reject(err);
        }
      );
    });
  };

  const handleParsedChunk = (chunk) => {
    const deltaReasoning = chunk.choices?.[0]?.delta?.reasoning_content;
    if (deltaReasoning) {
      hasReasoning = true;
      reply += deltaReasoning;
      throttledUI.update(reply);
    }
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) {
      if (hasReasoning && !reasoningEnded) {
        reply += "\n\n";
        reasoningEnded = true;
      }
      reply += delta;
      throttledUI.update(reply);
    }
    const toolCalls = chunk.choices?.[0]?.delta?.tool_calls;
    if (streamToolCallParser && Array.isArray(toolCalls) && toolCalls.length > 0) {
      const parsedTool = streamToolCallParser.processDeltaToolCalls(toolCalls);
      if (parsedTool.deltaReasoning) {
        hasReasoning = true;
        reply += parsedTool.deltaReasoning;
        throttledUI.update(reply);
      }
      if (parsedTool.deltaContent) {
        if (hasReasoning && !reasoningEnded) {
          reply += "\n\n";
          reasoningEnded = true;
        }
        reply += parsedTool.deltaContent;
        throttledUI.update(reply);
      }
    }
  };

  const processLine = (rawLine) => {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) {
      currentSseEvent = "";
      return;
    }
    if (trimmedLine.startsWith("event:")) {
      currentSseEvent = trimmedLine.slice(6).trim().toLowerCase();
      return;
    }
    if (trimmedLine.startsWith("data:")) {
      const jsonStr = trimmedLine.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") {
        currentSseEvent = "";
        return;
      }
      if (currentSseEvent === "error") {
        currentSseEvent = "";
        let errPayload = jsonStr;
        try {
          errPayload = JSON.parse(jsonStr);
        } catch (_e) {
        }
        throw new Error(formatErr(errPayload));
      }
      let rawChunk;
      try {
        rawChunk = JSON.parse(jsonStr);
      } catch (parseErr) {
        console.warn("流式解析警告:", parseErr.message);
        return;
      }
      if (checkErr(rawChunk)) {
        throw new Error(formatErr(rawChunk));
      }
      const chunk = isVertexChannel && typeof convertVertexSSEToOpenAIChunk === "function"
        ? convertVertexSSEToOpenAIChunk(jsonStr, targetModel, streamRespId, streamCreated)
        : rawChunk;
      if (chunk) {
        parsedSseEventCount++;
        handleParsedChunk(chunk);
      }
      return;
    }
    if (trimmedLine.startsWith(":") || trimmedLine.startsWith("id:") || trimmedLine.startsWith("retry:")) {
      return;
    }
    if (nonSseText.length < 8e3) {
      nonSseText += (nonSseText ? "\n" : "") + trimmedLine;
    }
  };

  try {
    while (true) {
      const { done, value } = await readNextChunk();
      checkAborted?.();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        checkAborted?.();
        processLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        checkAborted?.();
        processLine(line);
      }
    }
  } catch (streamErr) {
    cancelReaderSafely();
    throw streamErr;
  } finally {
    pendingReject = null;
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    throttledUI.cancel();
    try {
      reader.releaseLock();
    } catch (_lockErr) {
    }
  }

  checkAborted?.();
  if (parsedSseEventCount === 0 && nonSseText.trim()) {
    const rawNonSse = nonSseText.trim();
    let parsedBody = null;
    try {
      parsedBody = JSON.parse(rawNonSse);
    } catch (_e) {
    }
    if (parsedBody !== null) {
      if (checkErr(parsedBody)) {
        throw new Error(formatErr(parsedBody));
      }
      const responseData = isVertexChannel && typeof convertVertexToOpenAIResponse === "function"
        ? convertVertexToOpenAIResponse(parsedBody, targetModel)
        : parsedBody;
      if (checkErr(responseData)) {
        throw new Error(formatErr(responseData));
      }
      reply = extractNonStreamingReply(responseData, {
        isToolCallEnabled,
        syntheticToolName,
        toolFields,
        normalizeNonStreamingToolCall
      });
    } else if (!reply) {
      throw new Error(formatErr(rawNonSse));
    }
  }
  if (hasReasoning && !reasoningEnded) {
    reply += "\n\n";
    reasoningEnded = true;
  }
  if (isToolCallEnabled && streamToolCallParser && (!reply || reply.trim() === "")) {
    const fallback = streamToolCallParser.getFinalFallback();
    if (fallback?.content || fallback?.reasoning) {
      reply = fallback.reasoning ? fallback.reasoning + "\n\n" + fallback.content : fallback.content;
    }
  }
  if (!abortedNow() && reply && safeUpdateResultUI) {
    safeUpdateResultUI(reply);
  }
  return reply;
}

export function createRequestLifecycleManager({
  taskQueue,
  TaskStatus,
  eventSource,
  releaseFabLoading,
  stopFabLoading,
  resetFabLoading,
  getActiveTestController = () => null,
  onAbortAllToast = null
} = {}) {
  const activeRequests = new Map();
  const llmTaskControllers = new Map();
  const llmTaskContexts = new Map();
  const controllerAbortReasons = new WeakMap();

  function abortControllerSafely(controller, reason = "cancelled") {
    if (!controller) return;
    controllerAbortReasons.set(controller, reason);
    if (!controller.signal.aborted) {
      try {
        controller.abort();
      } catch (_e) {
      }
    }
  }

  function finalizeRequestContext(ctx, outcome = {}) {
    if (!ctx || ctx.settled) return false;
    ctx.settled = true;
    if (ctx.requestKey && activeRequests.get(ctx.requestKey) === ctx) {
      activeRequests.delete(ctx.requestKey);
    }
    if (ctx.taskId) {
      llmTaskControllers.delete(ctx.taskId);
      llmTaskContexts.delete(ctx.taskId);
    }
    if (ctx.fabAcquired) {
      ctx.fabAcquired = false;
      releaseFabLoading?.();
    }
    const shouldEmit = outcome.emit !== false && Boolean(ctx.responseEventName);
    if (outcome.status === "success") {
      if (ctx.taskId && taskQueue?.isTaskInQueue?.(ctx.taskId)) {
        taskQueue.completeTask(ctx.taskId, true);
      }
      if (shouldEmit) {
        const payload = ctx.kind === "typed"
          ? { success: true, result: outcome.reply, id: ctx.id, testMode: false }
          : { success: true, result: outcome.reply, id: ctx.id };
        eventSource?.emit?.(ctx.responseEventName, payload);
      }
      return true;
    }
    if (outcome.status === "cancelled") {
      if (ctx.taskId && taskQueue?.isTaskInQueue?.(ctx.taskId)) {
        taskQueue.updateStatus(ctx.taskId, TaskStatus.CANCELLED);
      }
      if (shouldEmit) {
        eventSource?.emit?.(ctx.responseEventName, {
          success: false,
          result: null,
          id: ctx.id,
          error: { name: "AbortError", message: "Request aborted" }
        });
      }
      return true;
    }
    if (outcome.status === "timeout") {
      if (ctx.taskId && taskQueue?.isTaskInQueue?.(ctx.taskId)) {
        taskQueue.completeTask(ctx.taskId, false);
      }
      const timeoutWriter = typeof ctx.rawUpdateResultUI === "function" ? ctx.rawUpdateResultUI : ctx.updateResultUI;
      if (typeof timeoutWriter === "function") {
        const label = ctx.typeName ? `${ctx.typeName}: ` : "";
        timeoutWriter(`${label}请求超时，已自动中止后台请求。`);
      }
      return true;
    }
    if (ctx.taskId && taskQueue?.isTaskInQueue?.(ctx.taskId)) {
      taskQueue.completeTask(ctx.taskId, false);
    }
    if (shouldEmit) {
      eventSource?.emit?.(ctx.responseEventName, {
        success: false,
        result: outcome.errorMessage,
        id: ctx.id
      });
    }
    return true;
  }

  function abortRequestContext(ctx, reason = "cancelled") {
    if (!ctx) return false;
    if (!ctx.abortReason) {
      ctx.abortReason = reason;
    }
    const effectiveReason = ctx.abortReason;
    abortControllerSafely(ctx.controller, effectiveReason);
    return finalizeRequestContext(ctx, {
      status: effectiveReason === "timeout" ? "timeout" : "cancelled"
    });
  }

  function collectMatchingContexts(predicate) {
    const targets = new Set();
    for (const entry of activeRequests.values()) {
      if (entry && predicate(entry)) {
        targets.add(entry);
      }
    }
    for (const entry of llmTaskContexts.values()) {
      if (entry && predicate(entry)) {
        targets.add(entry);
      }
    }
    return targets;
  }

  function abortLLMRequest() {
    const testController = getActiveTestController?.();
    if (testController && !testController.signal.aborted) {
      try {
        testController.abort();
      } catch (_e) {
      }
    }
    const targets = collectMatchingContexts(() => true);
    const hasPending = Boolean(testController) || targets.size > 0 || llmTaskControllers.size > 0;
    if (!hasPending) return;
    for (const entry of targets) {
      abortRequestContext(entry, "cancelled");
    }
    for (const controller of llmTaskControllers.values()) {
      abortControllerSafely(controller, "cancelled");
    }
    llmTaskControllers.clear();
    llmTaskContexts.clear();
    activeRequests.clear();
    onAbortAllToast?.();
  }

  function abortLLMChannelRequest(channel) {
    const targets = collectMatchingContexts((entry) => entry.channel === channel || entry.requestType === channel);
    let aborted = false;
    for (const entry of targets) {
      if (abortRequestContext(entry, "cancelled")) {
        aborted = true;
      }
    }
    return aborted;
  }

  function abortLLMRequestById(id, reason = "cancelled") {
    if (!id) return false;
    const targets = collectMatchingContexts((entry) => entry.id === id);
    let aborted = false;
    for (const entry of targets) {
      if (abortRequestContext(entry, reason)) {
        aborted = true;
      }
    }
    return aborted;
  }

  function cancelLLMTask(taskId) {
    if (taskId) {
      const ctx = llmTaskContexts.get(taskId);
      const controller = llmTaskControllers.get(taskId);
      let cancelled = false;
      if (ctx) {
        cancelled = abortRequestContext(ctx, "cancelled");
      } else if (controller) {
        abortControllerSafely(controller, "cancelled");
        llmTaskControllers.delete(taskId);
        cancelled = true;
      }
      const extraTargets = collectMatchingContexts((entry) => entry.taskId === taskId);
      for (const entry of extraTargets) {
        if (abortRequestContext(entry, "cancelled")) {
          cancelled = true;
        }
      }
      return cancelled ? 1 : 0;
    }
    const testController = getActiveTestController?.();
    if (testController && !testController.signal.aborted) {
      try {
        testController.abort();
      } catch (_e) {
      }
    }
    const targets = collectMatchingContexts(() => true);
    let cancelledCount = 0;
    for (const entry of targets) {
      if (abortRequestContext(entry, "cancelled")) {
        cancelledCount++;
      }
    }
    for (const controller of llmTaskControllers.values()) {
      abortControllerSafely(controller, "cancelled");
      cancelledCount++;
    }
    llmTaskControllers.clear();
    llmTaskContexts.clear();
    activeRequests.clear();
    if (typeof resetFabLoading === "function") {
      resetFabLoading();
    } else if (typeof stopFabLoading === "function" && cancelledCount > 0) {
      stopFabLoading();
    }
    return cancelledCount;
  }

  return {
    activeRequests,
    llmTaskControllers,
    llmTaskContexts,
    controllerAbortReasons,
    finalizeRequestContext,
    abortRequestContext,
    collectMatchingContexts,
    abortLLMRequest,
    abortLLMChannelRequest,
    abortLLMRequestById,
    cancelLLMTask,
    isNonRetryableError,
    shouldRetryError
  };
}
