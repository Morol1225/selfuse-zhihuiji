import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const indexSource = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function extractBlock(startNeedle, endNeedle) {
    const start = indexSource.indexOf(startNeedle);
    assert.notEqual(start, -1, `missing start marker: ${startNeedle}`);
    const end = indexSource.indexOf(endNeedle, start);
    assert.notEqual(end, -1, `missing end marker: ${endNeedle}`);
    return indexSource.slice(start, end);
}

test('validateAutoWriteBackTarget rejects chat/message/swipe/role/replacement mismatches and bypasses manual writes', () => {
    const snippet = extractBlock('function getMessageGenFinishedKey(msg) {', 'async function insertImagesIntoElement(');
    const ctx = vm.createContext({});
    vm.runInContext(snippet, ctx);

    const { validateAutoWriteBackTarget, getMessageGenFinishedKey } = ctx;
    const baseCtx = {
        chatId: 'chat-1',
        chat: [
            { is_user: true, mes: 'user prompt' },
            { is_user: false, is_system: false, swipe_id: 2, gen_finished: '2026-12-31T10:00:00Z', mes: 'ai text' },
        ],
    };

    assert.equal(validateAutoWriteBackTarget(0, baseCtx, {}).ok, true);
    assert.equal(validateAutoWriteBackTarget(1, baseCtx, {
        isAuto: true,
        expectedChatId: 'chat-1',
        expectedMessageId: 1,
        expectedSwipeId: 2,
        expectedGenFinished: '2026-12-31T10:00:00Z',
    }).ok, true);

    assert.equal(validateAutoWriteBackTarget(1, baseCtx, { isAuto: true, expectedChatId: 'chat-2', expectedMessageId: 1 }).reason, 'chat_changed');
    assert.equal(validateAutoWriteBackTarget(0, baseCtx, { isAuto: true, expectedChatId: 'chat-1', expectedMessageId: 0 }).reason, 'non_assistant_message');
    assert.equal(validateAutoWriteBackTarget(1, baseCtx, { isAuto: true, expectedChatId: 'chat-1', expectedMessageId: 2 }).reason, 'message_id_mismatch');
    assert.equal(validateAutoWriteBackTarget(1, baseCtx, { isAuto: true, expectedChatId: 'chat-1', expectedMessageId: 1, expectedSwipeId: 1 }).reason, 'swipe_changed');
    assert.equal(validateAutoWriteBackTarget(1, baseCtx, { isAuto: true, expectedChatId: 'chat-1', expectedMessageId: 1, expectedGenFinished: '2026-12-31T09:00:00Z' }).reason, 'message_replaced');
    assert.equal(getMessageGenFinishedKey({ gen_finished: vm.runInContext('new Date(1700000000000)', ctx) }), '1700000000000');
});

test('evaluateAutoLLMTrigger strips thinking tags, enforces minLength/first_message, and blocks aborted/stopped/duplicate triggers', () => {
    const removeThinkingSnippet = extractBlock('function removeThinkingTags(text) {', 'function stripChineseAnnotations(');
    const genKeySnippet = extractBlock('function getMessageGenFinishedKey(msg) {', 'function validateAutoWriteBackTarget(');
    const autoSnippet = extractBlock('var DEFAULT_AUTO_LLM_MIN_LENGTH = 500;', 'async function findElement(messageId) {');

    const settings = {
        scriptEnabled: 'true',
        autoLLMImageGen: 'true',
        autoLLMMinLength: 10,
        autoLLMAllowFirstMessage: 'false',
    };
    const ctx = vm.createContext({
        extensionName: 'st-chatu8',
        extension_settings115: { 'st-chatu8': settings },
        debugLog() {},
        debugBranch() {},
    });
    vm.runInContext(removeThinkingSnippet + '\n' + genKeySnippet + '\n' + autoSnippet, ctx);

    const chat = [
        { is_user: false, is_system: false, swipe_id: 0, mes: '<think>' + 'a'.repeat(800) + '</think>短正文' },
        { is_user: false, is_system: false, swipe_id: 0, gen_finished: 't1', mes: '<think>reasoning</think>这是一段足够长的正式剧情正文内容' },
        { is_user: true, is_system: false, mes: '用户输入'.repeat(30) },
    ];

    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 0, type: 'normal', chat }).reason, 'body_too_short');
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'first_message', chat }).reason, 'disallowed_type');
    settings.autoLLMAllowFirstMessage = 'true';
    const okFirst = ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'first_message', chat });
    assert.equal(okFirst.ok, true);
    assert.equal(okFirst.bodyLength, '这是一段足够长的正式剧情正文内容'.length);

    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'normal', chat, generationStopped: true }).reason, 'generation_stopped');
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'normal', chat, streamSnapshot: { isStopped: true } }).reason, 'stream_error');
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'normal', chat, streamSnapshot: { isAborted: true } }).reason, 'stream_aborted');
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'normal', chat, streamSnapshot: { hasToolCalls: true } }).reason, 'stream_tool_calls_intermediate');
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 2, type: 'normal', chat }).reason, 'non_assistant_message');

    ctx.processedAutoLLMKeys.add(okFirst.dedupKey);
    assert.equal(ctx.evaluateAutoLLMTrigger({ messageId: 1, type: 'first_message', chat }).reason, 'already_processed');
});

test('runWithGalleryTransaction and runWithConfigTransaction reconnect once on InvalidStateError', async () => {
    const gallerySnippet = extractBlock('async function runWithGalleryTransaction(', 'function blobToBase64(');
    const configSnippet = extractBlock('async function runWithConfigTransaction(', 'function generateUUID2(');

    let galleryOpens = 0;
    let galleryClosed = 0;
    const staleGalleryDb = {
        transaction() {
            const err = new Error('The database connection is closing.');
            err.name = 'InvalidStateError';
            throw err;
        },
        close() { galleryClosed++; },
    };
    const freshGalleryDb = {
        transaction(names, mode) { return { names, mode, ok: true }; },
        close() {},
    };
    const galleryCtx = vm.createContext({
        db: staleGalleryDb,
        console: { warn() {} },
        async openDB() {
            galleryOpens++;
            galleryCtx.db = galleryOpens === 1 ? staleGalleryDb : freshGalleryDb;
            return galleryCtx.db;
        },
    });
    vm.runInContext(gallerySnippet, galleryCtx);
    const tx1 = await galleryCtx.runWithGalleryTransaction(['tupianhuancun'], 'readonly', (tx) => tx);
    assert.equal(tx1.ok, true);
    assert.equal(galleryOpens, 2);
    assert.equal(galleryClosed, 1);
    assert.equal(galleryCtx.db, freshGalleryDb);

    let configOpens = 0;
    let configClosed = 0;
    const staleConfigDb = {
        transaction() {
            const err = new Error('connection closed');
            err.name = 'InvalidStateError';
            throw err;
        },
        close() { configClosed++; },
    };
    const freshConfigDb = {
        transaction(names, mode) { return { names, mode, ok: true }; },
        close() {},
    };
    const configCtx = vm.createContext({
        configDb: staleConfigDb,
        console: { warn() {} },
        async openConfigDB() {
            configOpens++;
            configCtx.configDb = configOpens === 1 ? staleConfigDb : freshConfigDb;
            return configCtx.configDb;
        },
    });
    vm.runInContext(configSnippet, configCtx);
    const tx2 = await configCtx.runWithConfigTransaction(['config_images'], 'readwrite', (tx) => tx);
    assert.equal(tx2.ok, true);
    assert.equal(configOpens, 2);
    assert.equal(configClosed, 1);
    assert.equal(configCtx.configDb, freshConfigDb);
});

test('tryMountImageFromDB deduplicates concurrent mounts per span and preserves button character highlight', async () => {
    const snippet = extractBlock('function tryMountImageFromDB(', 'async function mountExistingImagesInElement(');

    let getItemImgCalls = 0;
    let highlightCalls = 0;
    let createdCount = 0;
    let triggerCalls = 0;
    let releaseGetItem;
    const span = {
        mounted: false,
        querySelector() { return this.mounted ? {} : null; },
    };
    const button = {
        dataset: { link: 'prompt-key' },
        style: { setProperty() {} },
        textContent: '',
        hasAttribute() { return false; },
    };

    const ctx = vm.createContext({
        pendingSpanMounts: new WeakMap(),
        console: { warn() {} },
        isGenerating() { return false; },
        triggerGeneration() { triggerCalls++; },
        syncButtonCharacterHighlight() { highlightCalls++; },
        createAndShowImage(targetSpan) {
            createdCount++;
            targetSpan.mounted = true;
        },
        getItemImg() {
            getItemImgCalls++;
            return new Promise((resolve) => {
                releaseGetItem = () => resolve(['data:image/png;base64,AA==', 'new-change', 0, false, '', '', 'image']);
            });
        },
    });
    vm.runInContext(snippet, ctx);

    const p1 = ctx.tryMountImageFromDB(button, span, { dbclike: 'false' }, 'Generated Image', false);
    const p2 = ctx.tryMountImageFromDB(button, span, { dbclike: 'false' }, 'Generated Image', false);
    assert.equal(p1, p2);
    assert.equal(getItemImgCalls, 1);
    releaseGetItem();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, true);
    assert.equal(r2, true);
    assert.equal(createdCount, 1);
    assert.equal(highlightCalls, 1);
    assert.equal(triggerCalls, 0);
    assert.equal(ctx.pendingSpanMounts.has(span), false);
});

test('worldbook selection diff helpers and task duration meta text behave as expected', () => {
    const wbSnippet = extractBlock('function areSelectionMapsEqual(', 'function recalculateEffectiveWorldBooks(');
    const wbCtx = vm.createContext({});
    vm.runInContext(wbSnippet, wbCtx);
    assert.equal(wbCtx.areSelectionMapsEqual({ a: true }, { a: true }), true);
    assert.equal(wbCtx.areSelectionMapsEqual({ a: true }, { a: false }), false);
    assert.equal(wbCtx.areEntrySelectionMapsEqual({ w1: { '1': true } }, { w1: { '1': true } }), true);
    assert.equal(wbCtx.areEntrySelectionMapsEqual({ w1: { '1': true } }, { w1: { '1': 'constant' } }), false);

    const taskSnippet = extractBlock('function getTaskMetaText(task) {', 'function stopTaskDurationTimer() {');
    const taskCtx = vm.createContext({
        TaskStatus: { RUNNING: 'running', COMPLETED: 'completed' },
        statusTexts: { running: '运行中', completed: '已完成' },
        typeTexts: { llm: 'LLM 请求' },
        Date: { now: () => 15000 },
    });
    vm.runInContext(taskSnippet, taskCtx);
    assert.equal(taskCtx.getTaskMetaText({ type: 'llm', status: 'running', startedAt: 10000 }), 'LLM 请求 · 运行中 · 运行中 5s');
    assert.equal(taskCtx.getTaskMetaText({ type: 'llm', status: 'completed', startedAt: 10000, completedAt: 12500 }), 'LLM 请求 · 已完成 · 耗时 2.5s');
});
