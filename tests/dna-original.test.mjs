import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Test the shipped module against isolated SillyTavern settings, without mounting the UI.
const url = new URL('../dna.js', import.meta.url);
const source = readFileSync(url, 'utf8').replace(/^import .*;$/gm, '')
    .replaceAll('import.meta.url', JSON.stringify(url.href)).replace('export function initializeDna', 'function initializeDna');

function fixture(saved = {}) {
    const ctx = { characterId: 0, characters: [{ avatar: 'A.png' }], chatId: 'one' };
    const settings = { 'st-chatu8-dna': saved };
    const env = {
        URL, extension_settings: settings, getContext: () => ctx, saveSettingsDebounced() {},
        document: { querySelector: () => null },
        fetch: async path => ({ ok: true, json: async () => JSON.parse(readFileSync(new URL(path), 'utf8')) }),
    };
    return runInNewContext(source + '\n({S,ctx:getContext(),settings:extension_settings, tplFields, tplDetailFields, ' +
        'buildContent,buildRecordPrompt,buildSendBlock,parseProfileList,normalizeProfile,hasFanworkSource,' +
        'ensureDefaultPreset,ensureDefaultGenPreset,archiveGuard,currentEntries,pickSendRecords,sendSelOf,saveSendSel,sendWorldDataText,stWorldEntries,photoPromptFor})', env);
}

test('original-only defaults and existing presets preserve card locks and import names', async () => {
    const personal = { entries: [{ role: 'user', content: '私设', enabled: true }] };
    const auto = 'DNA档案记录版', gen = '昆仑DNA建档版 · 世界书角色';
    const d = fixture({
        followMode: 'card', presets: { [auto]: personal }, presetsGen: { [gen]: personal },
        presetNameByCard: { 'A.png': auto }, presetLockByCard: { 'A.png': true },
        genPresetName: gen, genPresetEnabled: false,
    });
    assert.equal(await d.ensureDefaultPreset(), true);
    assert.equal(await d.ensureDefaultGenPreset(), true);
    assert.equal(d.S.presets[auto].entries[0].content, '私设');
    assert.equal(d.S.presetNameByCard['A.png'], auto);
    assert.equal(d.S.presetLockByCard['A.png'], true);
    assert.equal(d.S.genPresetName, gen);
    assert.equal(d.S.genPresetEnabled, false);
    assert.equal(d.S.presetsGen[gen].entries[0].content, '私设');
    assert.equal(await d.ensureDefaultPreset(), false);
    assert.equal(await d.ensureDefaultGenPreset(), false);
    assert.equal(Object.keys(d.S.presets).length, 2);
    assert.equal(Object.keys(d.S.presetsGen).length, 2);
});

test('both installed prompts and the fallback request only original characters with eleven fields', async () => {
    const d = fixture();
    await d.ensureDefaultPreset();
    await d.ensureDefaultGenPreset();
    assert.equal(d.tplFields().length, 11);
    for (const scope of ['lib', 'gen']) {
        const messages = d.buildRecordPrompt('示例正文', {}, scope);
        assert.ok(Array.isArray(messages));
        const text = messages.map(m => m.content).join('\n');
        assert.match(text, /只收录原创角色/);
        assert.match(text, /11 个字段/);
        assert.doesNotMatch(text, /同人标签|作品tag|十二段|12 个字段/);
    }
    d.S.presetEnabled = false;
    assert.match(d.buildRecordPrompt('示例正文', {}), /只收录原创角色/);
    assert.equal(d.parseProfileList('<dna_archives>[]</dna_archives>').length, 0);
    assert.equal(d.hasFanworkSource({ 姓名: '云岚', 同人标签: '无' }), false);
    assert.equal(d.hasFanworkSource({ 姓名: '云岚', ip: 'example' }), true);
    assert.equal(d.hasFanworkSource({ 姓名: '云岚', 同人标签: 'work, character' }), true);
    assert.equal((await d.stWorldEntries('【同人图鉴_动态绿灯】')).length, 0);
});

test('existing and new DNA remain directly readable by Atlas without sending retired tags', () => {
    const local = { 姓名: '云岚', 别称: '小岚', 同人标签: 'old tag', 核心DNA: '瞳色{blue eyes}', 服装DNA: '上身内层{style:shirt}' };
    const d = fixture({ records: {
        'A.png::one': { entries: { 云岚: local } },
        __shared__: { entries: { 云岚: { _global: true, 姓名: '云岚', 核心DNA: 'other' }, 朋友: { _global: true } } }
    }, followMode: 'chat', photoPick: ['同人标签', '核心DNA'] });
    assert.equal(d.currentEntries().云岚, local);
    assert.equal(d.settings['st-chatu8-dna'].records['A.png::one'].entries.云岚.同人标签, 'old tag');
    assert.ok(!d.tplDetailFields(local).includes('同人标签'));
    assert.doesNotMatch(d.photoPromptFor(local), /old tag/);
    const recs = d.pickSendRecords('小岚进门。');
    assert.equal(recs.length, 1);
    assert.match(recs[0].content, /blue eyes/);
    assert.doesNotMatch(recs[0].content, /old tag|other/);
    assert.match(d.buildSendBlock(recs), /严格照此设定/);
    assert.match(d.buildSendBlock(recs, '【剧组造型与衣柜锁定令】\n- 云岚：[🎭皮套已锁定]'), /按本轮图鉴指令/);
    d.S.globalOffCards['A.png'] = true;
    assert.ok(!d.currentEntries().朋友);
    const check = d.archiveGuard();
    d.ctx.chatId = 'two';
    assert.throws(check, /已切换/);
    assert.ok(!d.currentEntries().云岚);
    const r = d.normalizeProfile({ 姓名: '小雨', 别称: '雨姐', 同人标签: '无', 核心DNA: '发色{silver hair}' });
    assert.equal(r.别称, '雨姐');
    assert.equal(r.核心DNA, '发色{silver hair}');
    assert.ok(!Object.hasOwn(r, '同人标签'));
});

test('Atlas relay added by the external script stays out of archive inputs without mutating its settings', () => {
    const relay = '【同人图鉴_动态绿灯】';
    const d = fixture({ sendSource: 'st', followMode: 'chat' });
    const stored = { books: [relay, '设定'], focus: relay, entries: [relay + '::1', '设定::42'] };
    d.S.sendSel['A.png::one'] = stored;
    assert.deepEqual(JSON.parse(JSON.stringify(d.sendSelOf())), {
        books: ['设定'], focus: '', entries: ['设定::42']
    });
    assert.equal(stored.entries.length, 2);
    assert.equal(stored.books[0], relay);
});

test('current appearance is sent once and named variants can be selected without merging their DNA', () => {
    const d = fixture({ followMode: 'card', records: { 'A.png': { entries: {
        '叶秋·便服[当前]': { 姓名: '叶秋·便服[当前]', 核心DNA: '银发' },
        '叶秋·冬装[非当前]': { 姓名: '叶秋·冬装[非当前]', 核心DNA: '黑发' }
    } } } });
    const normal = d.pickSendRecords('叶秋走到湖边。');
    assert.equal(normal.length, 1);
    assert.match(normal[0].content, /银发/);
    const winter = d.pickSendRecords('叶秋换上冬装。');
    assert.equal(winter.length, 1);
    assert.match(winter[0].content, /黑发/);
});

test('retired identity fields in a custom template stay on disk but do not go to the LLM', () => {
    const d = fixture();
    d.S.dnaTemplates.custom = { fields: ['姓名', '同人标签', 'IP', '眼色', '昵称'] };
    d.S.dnaTemplatesByCard['A.png::one'] = 'custom';
    assert.equal(d.tplFields().join(), '姓名,眼色,昵称');
    assert.equal(d.S.dnaTemplates.custom.fields.length, 5);
    assert.doesNotMatch(d.buildContent({ 姓名: '云岚', 同人标签: 'hidden', IP: 'hidden' }), /hidden/);
});

test('Atlas 6.8.4 remapping, editing, reload and explicit clear preserve the correct per-chat selection', () => {
    const relay = '【同人图鉴_动态绿灯】', k = 'A.png::one';
    const d = fixture({ sendSel: { [k]: { books: ['Alpha', 'Bravo'], entries: ['Alpha::1', 'Bravo::2'] } } });
    const before = d.sendSelOf().entries.join();
    const modern = { books: ['Alpha', 'Bravo', relay], focus: 'Bravo', always: ['Alpha::1', 'Bravo::2', relay + '::3'],
        filter: ['Bravo::4'], live: { Alpha: true } };
    d.S.sendSel[k] = modern;
    assert.equal(d.sendSelOf().entries.join(), before);
    const rows = [...modern.always, ...modern.filter].map(key => ({ key, title: key, content: key }));
    assert.match(d.sendWorldDataText(rows), /Alpha::1.*\n.*\n\n.*Bravo::2/);
    assert.doesNotMatch(d.sendWorldDataText(rows), /动态绿灯|Bravo::4/);
    d.saveSendSel({ entries: ['Alpha::1'] });
    const loaded = fixture(JSON.parse(JSON.stringify(d.S)));
    assert.equal(loaded.sendSelOf().entries.join(), 'Alpha::1');
    assert.equal(loaded.S.sendSel[k].always.join(), 'Alpha::1,' + relay + '::3');
    assert.equal(loaded.S.sendSel[k].filter.join(), 'Bravo::4');
    assert.equal(loaded.S.sendSel[k].live.Alpha, true);
    loaded.saveSendSel({ entries: [] });
    assert.equal(loaded.sendSelOf().entries.length, 0);
    loaded.ctx.chatId = 'two';
    loaded.saveSendSel({ books: ['Other'], entries: ['Other::5'] });
    assert.equal(loaded.sendSelOf().entries.join(), 'Other::5');
    assert.equal(loaded.sendSelOf(k).entries.length, 0);
});

test('an empty always list takes precedence over obsolete entries on startup', () => {
    const d = fixture({ sendSel: { 'A.png::one': { books: ['Alpha'], entries: ['Alpha::1'], always: [], filter: ['Alpha::2'] } } });
    assert.equal(d.sendSelOf().entries.length, 0);
    assert.ok(!('entries' in d.S.sendSel['A.png::one']));
});
