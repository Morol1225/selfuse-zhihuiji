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
    return runInNewContext(source + '\n({S,document,LOG,onSendData,dnaMatchSource,refreshLastBody,dnaEggRoles,renderPhotoChars,ctx:getContext(),settings:extension_settings, tplFields, tplDetailFields, ' +
        'buildContent,buildRecordPrompt,buildSendBlock,parseProfileList,normalizeProfile,normalizeTemplate,hasFanworkSource,' +
        'ensureDefaultPreset,ensureDefaultGenPreset,archiveGuard,currentEntries,pickSendRecords,pickOldRecords,formGroups,autoSwitchForms,setCurrentForm,enforceOneCurrent,saveRecord,restoreHistory,sanitizeAliases,mergeEntries,setFieldLock,getSelected:()=>selected,setSelected:(v)=>{selected=v;},normalizeFormName,buildGenPrompt,sendSelOf,saveSendSel,sendWorldDataText,stWorldEntries,photoPromptFor})', env);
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

test('both installed prompts and the fallback request only original characters with twelve fields including weapon equipment DNA', async () => {
    const d = fixture();
    await d.ensureDefaultPreset();
    await d.ensureDefaultGenPreset();
    assert.equal(d.tplFields().length, 12);
    assert.ok(d.tplFields().includes('武器装备DNA'));
    for (const scope of ['lib', 'gen']) {
        const messages = d.buildRecordPrompt('示例正文', {}, scope);
        assert.ok(Array.isArray(messages));
        const text = messages.map(m => m.content).join('\n');
        assert.match(text, /只收录原创角色/);
        assert.match(text, /12 个字段/);
        assert.match(text, /武器装备DNA/);
        assert.doesNotMatch(text, /同人标签|作品tag|十一段|11 个字段|上半身服装|下半身服装/);
    }
    d.S.presetEnabled = false;
    const fallback = d.buildRecordPrompt('示例正文', {});
    assert.match(fallback, /只收录原创角色/);
    assert.match(fallback, /12 个字段/);
    assert.match(fallback, /武器装备DNA/);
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

function archive(entries) {
    return fixture({ followMode: 'card', records: { 'A.png': { entries } } });
}

test('dotted surnames stay independent across archive lookup, sending and automatic form switches', () => {
    const first = '贝莉卡·韦尔', second = '贝莉卡·格林';
    const d = archive({
        [first]: { 姓名: first, 别称: '贝莉卡、韦尔女士', 核心DNA: '银发' },
        [second]: { 姓名: second, 别称: '贝莉卡', 核心DNA: '红发' }
    });
    assert.equal(d.normalizeFormName(first), first);
    assert.equal(d.formGroups().size, 2);
    assert.equal(d.pickSendRecords('贝莉卡来了').length, 0);
    assert.equal(d.pickOldRecords('贝莉卡来了', 1000).length, 0);
    assert.equal(d.pickSendRecords('贝莉卡·格林来了')[0].name, second);
    assert.equal(d.pickOldRecords('韦尔女士来了', 1000)[0].name, first);
    assert.equal(d.pickSendRecords(first + '和' + second).length, 2);
    assert.equal(d.autoSwitchForms(second + '来了').length, 0);
    const unique = archive({ [first]: { 姓名: first } });
    assert.equal(unique.pickSendRecords('贝莉卡来了')[0].name, first);
    assert.equal(unique.pickSendRecords('贝莉卡·格林来了').length, 0);
});

test('only a final form suffix is split and other roles with the same costume stay out', () => {
    const d = archive({
        '贝莉卡·韦尔·山海[当前]': { 核心DNA: '银发' },
        '贝莉卡·韦尔·花朝[非当前]': { 核心DNA: '蓝发' },
        '叶秋·花朝[当前]': { 本名: '叶秋', 核心DNA: '金发' }
    });
    assert.equal(d.formGroups().get('贝莉卡·韦尔').length, 2);
    const hits = d.pickSendRecords('贝莉卡·韦尔·花朝走来。');
    assert.equal(hits.length, 1);
    assert.match(hits[0].content, /蓝发/);
    assert.equal(d.pickSendRecords('贝莉卡来了。')[0].name, '贝莉卡·韦尔·山海[当前]');
    assert.equal(d.normalizeFormName('贝莉卡·韦尔·觉醒'), '贝莉卡·韦尔·觉醒[当前]');
});

test('Atlas changes only the named wardrobe for this request and the send log mirrors the filtered prompt', () => {
    const d = archive({
        林秋: { 姓名: '林秋', 核心DNA: '蓝眼睛', 服装DNA: '白衬衣', 服装串: 'white shirt', '当前衣着/装扮': '银色背心' },
        林秋雨: { 姓名: '林秋雨', 服装串: 'red dress' }
    });
    const records = d.pickSendRecords('林秋与林秋雨');
    const header = '【剧组造型与衣柜锁定令（优先级高于末尾原始DNA）】\n- 林秋：';
    for (const directive of [
        '[👙待定妆泳装] @need_wardrobe_save=swimsuit',
        '@need_wardrobe_save=erotic',
        '@need_wardrobe_save=lingerie_peek',
        '[✨待定妆主题] @need_wardrobe_save=theme:qipao',
        '[👗衣柜已锁定(base)] uniform'
    ]) {
        const log = [];
        const text = d.buildSendBlock(records, header + directive, log);
        assert.doesNotMatch(text, /白衬衣|white shirt|银色背心/);
        assert.match(text, /蓝眼睛/);
        assert.match(text, /red dress/);
        assert.doesNotMatch(log.find(row => row.name === '林秋').content, /white shirt/);
    }
    for (const directive of ['🛡️锁原装', '[🎭皮套已锁定] foo', '@need_wardrobe_save=base']) {
        assert.match(d.buildSendBlock(records, header + directive), /white shirt/);
    }
    assert.match(d.buildSendBlock(records, '普通正文\n- 林秋：@need_wardrobe_save=swimsuit'), /white shirt/);
    // Standby manually-bound section triggers Atlas deference header only when a sent character is in that section.
    const unrelatedStandby = '【剧组造型与衣柜锁定令】\n【🏞️场景场记】室内\n【📌本聊天手动绑脸角色备查】\n- 其他人：[🎭皮套已锁定] foo';
    assert.match(d.buildSendBlock(records, unrelatedStandby), /严格照此设定/);
    const matchedStandby = '【剧组造型与衣柜锁定令】\n【🏞️场景场记】室内\n【📌本聊天手动绑脸角色备查】\n- 林秋：[🎭皮套已锁定] foo';
    assert.match(d.buildSendBlock(records, matchedStandby), /按本轮图鉴指令执行/);
    assert.equal(d.currentEntries().林秋.服装串, 'white shirt');
});

test('manual prompt reads fresh characters and outfits without changing the chosen keys', () => {
    const d = fixture({ genChars: ['A'], genOutfits: ['外套'] });
    const host = d.settings['st-chatu8'] = { characterPresets: { A: { nameCN: '兰兰' } }, outfitPresets: { 外套: { owner: '兰兰' } } };
    assert.equal(d.buildGenPrompt('chars').chars[0].name, '兰兰');
    host.characterPresets = { A: { nameCN: '青雨' } };
    host.outfitPresets = { 外套: { owner: '青雨' } };
    assert.equal(d.buildGenPrompt('mix').outs[0].owner, '青雨');
    assert.equal(d.buildGenPrompt('chars').chars[0].name, '青雨');
    delete host.characterPresets.A;
    assert.equal(d.buildGenPrompt('chars').chars.length, 0);
    assert.equal(d.S.genChars.join(), 'A');
});

test('an explicit form never changes the clothes of another person in the same sentence', () => {
    const d = archive(Object.fromEntries(['林秋', '小雨', '梨'].flatMap(name => [
        [name + '·冬装[非当前]', { 核心DNA: '冬装' }],
        [name + '·常服[当前]', { 核心DNA: '常服' }],
    ])));
    const sent = d.pickSendRecords('林秋·冬装和小雨打招呼。');
    assert.deepEqual(Array.from(sent, r => r.name), ['林秋·冬装[非当前]', '小雨·常服[当前]']);
    assert.equal(d.pickSendRecords('梨·冬装走来。')[0].name, '梨·冬装[非当前]');
});

test('photo prompt and preview follow the actual chat even when the selected name is unchanged', () => {
    const d = fixture({ followMode: 'chat', records: {
        'A.png::one': { entries: { 云岚: { 外貌串: 'brown eyes' } } },
        'A.png::two': { entries: { 云岚: { 外貌串: 'green eyes' } } },
    } });
    const nodes = {
        photoPrompt: { value: '' }, photoCount: {}, photoPick: {}, photoInfo: {}, photoSave: {},
        photoImg: { style: {}, removeAttribute(key) { delete this[key]; } }, photoEmpty: { style: {} },
        photoChar: { value: '', dataset: {}, set innerHTML(html) { this.value = html.match(/value="([^"]*)"/)[1]; } }
    };
    const tab = { querySelector: selector => nodes[selector.match(/"([^"]+)"/)[1]] };
    d.document.querySelector = () => tab;
    d.renderPhotoChars();
    assert.equal(nodes.photoPrompt.value, 'brown eyes');
    nodes.photoPrompt.value = 'my edit';
    nodes.photoImg.src = 'old';
    d.renderPhotoChars();
    assert.equal(nodes.photoPrompt.value, 'my edit');
    d.ctx.chatId = 'two';
    d.renderPhotoChars();
    assert.equal(nodes.photoPrompt.value, 'green eyes');
    assert.equal(nodes.photoImg.src, undefined);
    assert.equal(nodes.photoSave.disabled, true);
    d.ctx.chatId = 'empty';
    d.renderPhotoChars();
    assert.equal(nodes.photoPrompt.value, '');
    assert.equal(nodes.photoCount.textContent, '0');
    assert.doesNotMatch(nodes.photoPick.innerHTML, /green eyes/);
});

function floorFixture() {
    const d = fixture({ enabled: true, sendEnabled: true, useRegex: false, followMode: 'chat',
        records: { 'A.png::one': { entries: {
            云岚: { 姓名: '云岚', 别称: '小岚', 核心DNA: '瞳色{green eyes}' },
            白露: { 姓名: '白露', 核心DNA: '瞳色{blue eyes}' },
        } } } });
    d.ctx.chat = [{ mes: '云岚进门' }, { mes: '小岚', is_user: true }, { mes: '白露离开' }];
    return d;
}

test('direct generation and visual prep use the requested body, never names in history or the latest floor', () => {
    const d = floorFixture();
    for (const kind of ['image_gen', 'visual_mat_prep']) {
        const data = { targetDnaText: '小岚进门', prompt: [{ role: 'user', content: '历史：白露离开' }] };
        d.onSendData(kind, data);
        d.onSendData(kind, data);
        const sent = data.prompt[0].content;
        assert.equal(sent.match(/green eyes/g)?.length, 1);
        assert.doesNotMatch(sent, /blue eyes/);
        assert.match(d.LOG.at(-1), /目标楼层正文/);
    }
    const empty = { targetDnaText: '', prompt: [{role: 'user', content: '白露'}] };
    d.onSendData('image_gen', empty);
    assert.equal(empty.prompt[0].content, '白露');
});

test('scene requests keep preceding names and legacy requests respect floor zero and pending sources', () => {
    const d = floorFixture();
    const data = { sceneDnaText: '云岚进门。\n她坐下。', targetDnaText: '她坐下。', prompt: [{role: 'user', content: '她坐下。'}] };
    d.onSendData('image_gen', data);
    assert.match(data.prompt[0].content, /green eyes/);
    const pending = '<待编译源文本>旧示例</待编译源文本>\n<待编译源文本>正文</待编译源文本>';
    const body = floorId => d.dnaMatchSource('image_gen', {floorId}, pending).text;
    assert.equal(body('0'), '云岚进门');
    assert.equal(body(0), '云岚进门');
    for (const id of [null, '', false, undefined, 1, 2.5, -1, 500]) assert.equal(body(id), '正文');
    assert.equal(d.dnaMatchSource('image_gen', {}, '').text, '白露离开');
});

test('same floor numbers cannot reuse DNA across chats or swipes', async () => {
    const d = floorFixture();
    await d.refreshLastBody();
    d.ctx.chatId = 'other';
    d.ctx.chat = [{mes:'a'}, {mes:'b'}, {mes:'小岚来了'}];
    assert.equal(d.dnaMatchSource('image_gen', {}, '').text, '小岚来了');
    await d.refreshLastBody();
    d.ctx.chat[2].mes = '又改写了';
    assert.equal(d.dnaMatchSource('image_gen', {}, '').text, '又改写了');
});

test('egg cast respects DNA aliases, send switch, sealed forms, unmentioned forced entries, and off-floor specified cameos', () => {
    const d = floorFixture();
    const rows = d.currentEntries();
    rows.白露._forceSend = true;
    rows['青云·旧装[永久封印]'] = { 姓名:'青云·旧装[永久封印]', 本名:'青云' };
    rows.王大叔 = { 姓名:'王大叔', 核心DNA:'络腮胡{beard}' };
    const roles = d.dnaEggRoles('小岚去找青云');
    assert.equal(roles.length, 1);
    assert.equal(roles[0].name, '云岚');
    assert.ok(roles[0].aliases.includes('小岚'));

    // Full library lookup lists all unsealed roles for specified cast selection, excluding sealed-only roles.
    const allRoles = Array.from(d.dnaEggRoles(null), r => r.name).sort();
    assert.deepEqual(allRoles, ['云岚', '王大叔', '白露']);

    // Off-floor specified egg lead sends DNA marked as bonus cameo without affecting visual_mat_prep.
    delete rows.白露._forceSend;
    const imgReq = {
        targetDnaText: '王大叔独自喝酒',
        eggDnaNames: ['云岚'],
        prompt: [{ role: 'user', content: '【剧组造型与衣柜锁定令（彩蛋番外主演补充）】\n- 云岚：[👗衣柜已锁定(swimsuit)] white bikini' }]
    };
    d.onSendData('image_gen', imgReq);
    const sent = imgReq.prompt[0].content;
    assert.match(sent, /▍王大叔\n[\s\S]*beard/);
    assert.doesNotMatch(sent, /▍王大叔\n（本层正文未出场/);
    assert.match(sent, /▍云岚\n（本层正文未出场，此档案仅供本轮指定单人彩蛋番外使用，正片插图勿画该角色）\n本轮服装按图鉴衣柜指令执行。\n[\s\S]*green eyes/);
    assert.doesNotMatch(sent, /blue eyes/);
    assert.match(d.LOG.at(-1), /目标楼层正文 \+ 彩蛋指定主演/);

    const prepReq = { targetDnaText: '王大叔独自喝酒', eggDnaNames: ['云岚'], prompt: [{ role: 'user', content: '正文' }] };
    d.onSendData('visual_mat_prep', prepReq);
    assert.doesNotMatch(prepReq.prompt[0].content, /green eyes/);

    d.S.sendEnabled = false;
    assert.equal(d.dnaEggRoles('小岚').length, 0);
    assert.equal(d.dnaEggRoles(null).length, 0);
    assert.equal(d.dnaEggRoles(null, { requireSend: false }).length, 3);
});

test('form switching syncs internal name, locks, selected item and timestamps across local and global libraries', () => {
    const d = fixture({
        followMode: 'card',
        records: {
            'A.png': {
                updated: 10,
                entries: {
                    叶秋: { 姓名: '叶秋', 本名: '叶秋', 核心DNA: '银发' },
                    '叶秋·冬装[非当前]': { 姓名: '叶秋·冬装[非当前]', 本名: '', 核心DNA: '黑发' },
                },
            },
            __shared__: {
                updated: 20,
                entries: {
                    '云岚·便服[当前]': { _global: true, _fieldLocks: { 核心DNA: true }, 姓名: '云岚·便服[当前]', 本名: '云岚', 核心DNA: '金发' },
                    '云岚·战斗[非当前]': { _global: true, 姓名: '云岚·战斗[非当前]', 本名: '', 核心DNA: '红发' },
                    '云岚·常服[当前]': { 姓名: '云岚·常服[当前]', 本名: '云岚', 核心DNA: '非全局' },
                },
            },
        },
    });
    d.setFieldLock('叶秋', '核心DNA', true);
    d.setSelected('叶秋·冬装[非当前]');
    const switched = d.autoSwitchForms('叶秋·冬装走进大厅。');
    assert.equal(switched.length, 1);
    const local = d.S.records['A.png'];
    assert.equal(local.entries['叶秋'], undefined);
    assert.equal(local.entries['叶秋·原形[非当前]'].姓名, '叶秋·原形[非当前]');
    assert.equal(local.entries['叶秋·原形[非当前]'].本名, '');
    assert.equal(local.entries['叶秋·冬装[当前]'].姓名, '叶秋·冬装[当前]');
    assert.equal(local.entries['叶秋·冬装[当前]'].本名, '叶秋');
    assert.equal(d.S.fieldLocks['叶秋·原形[非当前]\u0001核心DNA'], true);
    assert.equal(d.S.fieldLocks['叶秋\u0001核心DNA'], undefined);
    assert.equal(d.getSelected(), '叶秋·冬装[当前]');
    assert.ok(local.updated > 10);

    // Passing shared entries isolates _global records from non-global entries in the same bucket.
    const shared = d.S.records.__shared__;
    d.setSelected('云岚·便服[当前]');
    const gChanged = d.setCurrentForm('云岚', '云岚·战斗[非当前]', shared.entries);
    assert.equal(gChanged.length, 2);
    assert.equal(shared.entries['云岚·便服[当前]'], undefined);
    assert.equal(shared.entries['云岚·便服[非当前]'].姓名, '云岚·便服[非当前]');
    assert.equal(shared.entries['云岚·便服[非当前]'].本名, '');
    assert.deepEqual(shared.entries['云岚·便服[非当前]']._fieldLocks, { 核心DNA: true });
    assert.equal(shared.entries['云岚·战斗[当前]'].姓名, '云岚·战斗[当前]');
    assert.equal(shared.entries['云岚·战斗[当前]'].本名, '云岚');
    assert.equal(shared.entries['云岚·常服[当前]'].核心DNA, '非全局');
    assert.equal(d.getSelected(), '云岚·便服[非当前]');
    assert.ok(shared.updated > 20);
});

test('form switching preflight blocks locked forms, name/base field locks, and duplicate conflicts without partial writes', () => {
    const d1 = archive({
        '林秋·常服[当前]': { _locked: true, 姓名: '林秋·常服[当前]', 本名: '林秋' },
        '林秋·冬装[非当前]': { 姓名: '林秋·冬装[非当前]', 本名: '' },
    });
    assert.equal(d1.setCurrentForm('林秋', '林秋·冬装[非当前]').length, 0);
    assert.ok(d1.S.records['A.png'].entries['林秋·常服[当前]']);
    assert.ok(d1.S.records['A.png'].entries['林秋·冬装[非当前]']);
    assert.match(d1.LOG.at(-1), /锁定/);

    // S.fieldLocks blocks rename on 姓名 and base update on 本名.
    const d2 = archive({
        '林秋·常服[当前]': { 姓名: '林秋·常服[当前]', 本名: '林秋' },
        '林秋·冬装[非当前]': { 姓名: '林秋·冬装[非当前]', 本名: '' },
    });
    d2.setFieldLock('林秋·常服[当前]', '姓名', true);
    assert.equal(d2.setCurrentForm('林秋', '林秋·冬装[非当前]').length, 0);
    assert.ok(d2.S.records['A.png'].entries['林秋·常服[当前]']);
    assert.ok(d2.S.records['A.png'].entries['林秋·冬装[非当前]']);

    const d3 = archive({
        '林秋·常服[当前]': { 姓名: '林秋·常服[当前]', 本名: '林秋' },
        '林秋·冬装[非当前]': { 姓名: '林秋·冬装[非当前]', 本名: '' },
    });
    d3.setFieldLock('林秋·冬装[非当前]', '本名', true);
    assert.equal(d3.setCurrentForm('林秋', '林秋·冬装[非当前]').length, 0);
    assert.ok(d3.S.records['A.png'].entries['林秋·常服[当前]']);

    // Embedded rec._fieldLocks also blocks global form switching.
    const d4 = fixture({
        followMode: 'card',
        records: {
            __shared__: {
                entries: {
                    '云岚·便服[当前]': { _global: true, _fieldLocks: { 姓名: true }, 姓名: '云岚·便服[当前]', 本名: '云岚' },
                    '云岚·战斗[非当前]': { _global: true, 姓名: '云岚·战斗[非当前]', 本名: '' },
                },
            },
        },
    });
    assert.equal(d4.setCurrentForm('云岚', '云岚·战斗[非当前]', d4.S.records.__shared__.entries).length, 0);
    assert.ok(d4.S.records.__shared__.entries['云岚·便服[当前]']);
    assert.ok(d4.S.records.__shared__.entries['云岚·战斗[非当前]']);

    // Name collision aborts the entire group switch instead of overwriting.
    const d5 = archive({
        '林秋·常服[当前]': { 姓名: '林秋·常服[当前]', 本名: '林秋', 核心DNA: '旧常服' },
        '林秋·常服[非当前]': { 姓名: '林秋·常服[非当前]', 本名: '', 核心DNA: '冲突旧档' },
        '林秋·冬装[非当前]': { 姓名: '林秋·冬装[非当前]', 本名: '', 核心DNA: '冬装' },
    });
    assert.equal(d5.setCurrentForm('林秋', '林秋·冬装[非当前]').length, 0);
    assert.equal(d5.S.records['A.png'].entries['林秋·常服[非当前]'].核心DNA, '冲突旧档');
    assert.ok(d5.S.records['A.png'].entries['林秋·常服[当前]']);
    assert.match(d5.LOG.at(-1), /冲突/);
});

test('enforceOneCurrent updates global records cleanly and preserves conflicting or field-locked forms', () => {
    const d = fixture({
        followMode: 'card',
        records: {
            'A.png': {
                updated: 10,
                entries: {},
            },
            __shared__: {
                updated: 10,
                entries: {
                    '云岚·日常[当前]': { _global: true, 姓名: '云岚·日常[当前]', 本名: '云岚', 核心DNA: '银发' },
                },
            },
        },
    });
    d.setSelected('云岚·日常[当前]');
    const res = d.saveRecord({ 姓名: '云岚·觉醒[当前]', 本名: '', 核心DNA: '金发' }, '2');
    assert.equal(res, 'created');
    const shared = d.S.records.__shared__;
    assert.equal(shared.entries['云岚·日常[当前]'], undefined);
    assert.equal(shared.entries['云岚·日常[非当前]'].姓名, '云岚·日常[非当前]');
    assert.equal(shared.entries['云岚·日常[非当前]'].本名, '');
    assert.equal(d.S.records['A.png'].entries['云岚·觉醒[当前]'].本名, '云岚');
    assert.equal(d.getSelected(), '云岚·日常[非当前]');
    assert.ok(shared.updated > 10);

    // Conflicting non-current entry keeps both records and logs warning.
    const dConflict = archive({
        '林秋·日常[当前]': { 姓名: '林秋·日常[当前]', 本名: '林秋', 核心DNA: '旧当前' },
        '林秋·日常[非当前]': { 姓名: '林秋·日常[非当前]', 本名: '', 核心DNA: '已有非当前' },
        '林秋·战斗[当前]': { 姓名: '林秋·战斗[当前]', 本名: '', 核心DNA: '新当前' },
    });
    dConflict.enforceOneCurrent('林秋', '林秋·战斗[当前]');
    const entries = dConflict.S.records['A.png'].entries;
    assert.equal(entries['林秋·战斗[当前]'].本名, '林秋');
    assert.equal(entries['林秋·日常[当前]'].核心DNA, '旧当前');
    assert.equal(entries['林秋·日常[非当前]'].核心DNA, '已有非当前');
    assert.match(dConflict.LOG.at(-1), /形态改名冲突/);

    // Field lock on 姓名 or 本名 skips demotion without deleting the old form.
    const dLock = archive({
        '林秋·日常[当前]': { _fieldLocks: { 姓名: true }, 姓名: '林秋·日常[当前]', 本名: '林秋' },
        '林秋·战斗[当前]': { 姓名: '林秋·战斗[当前]', 本名: '林秋' },
    });
    dLock.enforceOneCurrent('林秋', '林秋·战斗[当前]');
    assert.ok(dLock.S.records['A.png'].entries['林秋·日常[当前]']);
    assert.equal(dLock.S.records['A.png'].entries['林秋·日常[非当前]'], undefined);
});

test('dnaEggRoles exposes activeForm and a cloned DNA snapshot for multi-form characters', () => {
    const d = floorFixture();
    const rows = d.currentEntries();
    rows['阿璃·常服[非当前]'] = { 姓名: '阿璃·常服[非当前]', 本名: '', 别称: '璃儿', '性别/年龄': '女/18', 核心DNA: '短发' };
    rows['阿璃·冬装[当前]'] = { 姓名: '阿璃·冬装[当前]', 本名: '阿璃', 别称: '阿璃姐', '性别/年龄': '男/21', 核心DNA: '围巾' };

    const all = Array.from(d.dnaEggRoles(null));
    const currentHit = all.find(r => r.name === '阿璃');
    assert.ok(currentHit);
    assert.equal(currentHit.activeForm, '冬装');
    assert.equal(currentHit.dna['性别/年龄'], '男/21');

    currentHit.dna['性别/年龄'] = '外部修改';
    assert.equal(rows['阿璃·冬装[当前]']['性别/年龄'], '男/21');

    const mentioned = Array.from(d.dnaEggRoles('阿璃换上常服'));
    const formHit = mentioned.find(r => r.name === '阿璃');
    assert.ok(formHit);
    assert.equal(formHit.activeForm, '常服');
    assert.equal(formHit.dna['性别/年龄'], '女/18');
});

test('weapon equipment DNA preserves old values when omitted, clears on explicit empty string, and stays when outfits change', () => {
    const d = archive({
        林秋: {
            姓名: '林秋', 核心DNA: '银发', 服装DNA: '白衬衣', 服装串: 'white shirt',
            武器装备DNA: '武器1{ownership:signature | type:longsword | state:sheathed}',
        },
    });
    const omitted = d.normalizeProfile({ 姓名: '林秋', 核心DNA: '银发', 服装DNA: '风衣' });
    assert.equal(Object.hasOwn(omitted, '武器装备DNA'), false);
    assert.equal(d.saveRecord(omitted, '3'), 'updated');
    assert.match(d.currentEntries().林秋.武器装备DNA, /longsword/);

    const lowered = d.normalizeProfile({ 姓名: '林秋', 核心DNA: '银发', 武器装备dna: '武器1{ownership:regular | type:dagger | state:equipped}' });
    assert.equal(d.saveRecord(lowered, '4'), 'updated');
    assert.match(d.currentEntries().林秋.武器装备DNA, /dagger/);

    const cleared = d.normalizeProfile({ 姓名: '林秋', 核心DNA: '银发', 武器装备DNA: '' });
    assert.equal(Object.hasOwn(cleared, '武器装备DNA'), true);
    assert.equal(d.saveRecord(cleared, '5'), 'updated');
    assert.equal(d.currentEntries().林秋.武器装备DNA, '');
    assert.doesNotMatch(d.buildContent(d.currentEntries().林秋, true), /武器装备DNA/);

    const withGear = { 姓名: '林秋', 核心DNA: '银发', 服装DNA: '白衬衣', 武器装备DNA: '装备1{ownership:regular | type:shield}' };
    const noClothes = d.buildContent(withGear, true, true);
    assert.match(noClothes, /武器装备DNA：装备1/);
    assert.doesNotMatch(noClothes, /白衬衣/);

    const tpl = d.normalizeTemplate({ name: '自定义', fields: ['姓名', '武器装备dna', '核心DNA', '武器装备DNA'] });
    assert.deepEqual(Array.from(tpl.fields), ['姓名', '武器装备DNA', '核心DNA']);
});

test('restoreHistory blocks locked records, preserves field locks, and rebuilds form base name', () => {
    const d = archive({
        '林秋·常服[当前]': {
            姓名: '林秋·常服[当前]',
            本名: '林秋',
            核心DNA: '当前银发',
            服装DNA: '当前大衣',
            _hist: [{ 姓名: '林秋·常服[非当前]', 本名: '', 核心DNA: '旧版黑发', 服装DNA: '旧版衬衣' }],
        },
        锁档: {
            _locked: true,
            姓名: '锁档',
            核心DNA: '锁住的值',
            _hist: [{ 姓名: '锁档', 核心DNA: '旧值' }],
        },
    });
    assert.equal(d.restoreHistory('锁档', 0), false);
    assert.equal(d.currentEntries().锁档.核心DNA, '锁住的值');

    d.setFieldLock('林秋·常服[当前]', '核心DNA', true);
    assert.equal(d.restoreHistory('林秋·常服[当前]', 0), true);
    const cur = d.currentEntries()['林秋·常服[当前]'];
    assert.equal(cur.核心DNA, '当前银发');
    assert.equal(cur.服装DNA, '旧版衬衣');
    assert.equal(cur.本名, '林秋');
});

test('saveRecord blocks unsealing sealed forms, enforces locked current preflight, and syncs selected on rename', () => {
    const d = fixture({
        followMode: 'card',
        records: {
            'A.png': {
                entries: {
                    '青云·旧态[永久封印]': { 姓名: '青云·旧态[永久封印]', 本名: '', 核心DNA: '封印内容' },
                    '林秋·常服[当前]': { _locked: true, 姓名: '林秋·常服[当前]', 本名: '林秋', 核心DNA: '锁定常服' },
                    '叶秋·常服[非当前]': { 姓名: '叶秋·常服[非当前]', 本名: '', 核心DNA: '旧常服' },
                },
            },
            __shared__: {
                entries: {
                    '白露·旧态[永久封印]': { _global: true, 姓名: '白露·旧态[永久封印]', 本名: '', 核心DNA: '全局封印' },
                },
            },
        },
    });
    // Cannot unseal local or global sealed forms by changing tag.
    assert.equal(d.saveRecord({ 姓名: '青云·旧态[当前]', 本名: '青云', 核心DNA: '企图解封' }, '1'), 'locked');
    assert.equal(d.saveRecord({ 姓名: '白露·旧态[当前]', 本名: '白露', 核心DNA: '企图解封' }, '1'), 'locked');
    assert.equal(d.S.records['A.png'].entries['青云·旧态[当前]'], undefined);
    assert.equal(d.S.records['A.png'].entries['白露·旧态[当前]'], undefined);

    // Locked current form blocks creating a competing [当前] form before any write happens.
    assert.equal(d.saveRecord({ 姓名: '林秋·战斗[当前]', 本名: '林秋', 核心DNA: '新战斗' }, '2'), 'locked');
    assert.equal(d.S.records['A.png'].entries['林秋·战斗[当前]'], undefined);

    // Renaming via saveRecord syncs selected and sets 本名 properly; field-locked 姓名 blocks rename.
    d.setSelected('叶秋·常服[非当前]');
    assert.equal(d.saveRecord({ 姓名: '叶秋·常服[当前]', 本名: '', 核心DNA: '新常服' }, '3'), 'updated');
    assert.equal(d.getSelected(), '叶秋·常服[当前]');
    assert.equal(d.S.records['A.png'].entries['叶秋·常服[当前]'].本名, '叶秋');

    d.setFieldLock('叶秋·常服[当前]', '姓名', true);
    assert.equal(d.saveRecord({ 姓名: '叶秋·常服[非当前]', 本名: '', 核心DNA: '不应改名' }, '4'), 'locked');
    assert.ok(d.S.records['A.png'].entries['叶秋·常服[当前]']);
});

test('sanitizeAliases skips locked and sealed records while cleaning unlocked entries', () => {
    const d = archive({
        锁档: { _locked: true, 姓名: '锁档', 别称: '老板、阿锁' },
        '封印·旧态[永久封印]': { 姓名: '封印·旧态[永久封印]', 别称: '老板、阿封' },
        普通: { 姓名: '普通', 别称: '老板、小普' },
    });
    assert.equal(d.sanitizeAliases(), 1);
    assert.equal(d.currentEntries().锁档.别称, '老板、阿锁');
    assert.equal(d.currentEntries()['封印·旧态[永久封印]'].别称, '老板、阿封');
    assert.equal(d.currentEntries().普通.别称, '小普');
});

test('mergeEntries protects locked, sealed, field-locked, global-shadow, and dual-current records on import', () => {
    const d = fixture({
        followMode: 'card',
        records: {
            'A.png': {
                entries: {
                    锁档: { _locked: true, 姓名: '锁档', 核心DNA: '本地锁住' },
                    '封印·旧态[永久封印]': { 姓名: '封印·旧态[永久封印]', 本名: '', 核心DNA: '本地封印' },
                    '林秋·常服[当前]': { 姓名: '林秋·常服[当前]', 本名: '林秋', 核心DNA: '锁定银发', 服装DNA: '旧衣' },
                },
            },
            __shared__: {
                entries: {
                    全局角色: { _global: true, 姓名: '全局角色', 核心DNA: '全局设定' },
                },
            },
        },
    });
    d.setFieldLock('林秋·常服[当前]', '核心DNA', true);
    const localLib = d.S.records['A.png'];
    const res = d.mergeEntries(localLib, {
        锁档: { 姓名: '锁档', 核心DNA: '外来覆盖' },
        '封印·旧态[当前]': { 姓名: '封印·旧态[当前]', 本名: '封印', 核心DNA: '绕过封印' },
        全局角色: { 姓名: '全局角色', 核心DNA: '影子副本' },
        '林秋·战斗[当前]': { 姓名: '林秋·战斗[当前]', 本名: '林秋', 核心DNA: '双当前冲突' },
        '林秋·常服[当前]': { 姓名: '林秋·常服[当前]', 本名: '', 核心DNA: '被锁不应改', 服装DNA: '新衣', 武器装备dna: '武器1{type:staff}' },
        新角色: { _global: true, 姓名: '新角色', 核心DNA: '全新', 武器装备dna: '武器1{type:bow}' },
    });
    assert.deepEqual(JSON.parse(JSON.stringify(res)), { added: 1, replaced: 1, skipped: 4 });
    assert.equal(localLib.entries.锁档.核心DNA, '本地锁住');
    assert.equal(localLib.entries['封印·旧态[当前]'], undefined);
    assert.equal(localLib.entries.全局角色, undefined);
    assert.equal(localLib.entries['林秋·战斗[当前]'], undefined);
    assert.equal(localLib.entries['林秋·常服[当前]'].核心DNA, '锁定银发');
    assert.equal(localLib.entries['林秋·常服[当前]'].服装DNA, '新衣');
    assert.equal(localLib.entries['林秋·常服[当前]'].本名, '林秋');
    assert.equal(localLib.entries['林秋·常服[当前]'].武器装备DNA, '武器1{type:staff}');
    assert.equal(localLib.entries['林秋·常服[当前]'].武器装备dna, undefined);
    assert.equal(localLib.entries.新角色._global, undefined);
    assert.equal(localLib.entries.新角色.武器装备DNA, '武器1{type:bow}');
});

test('Atlas 【⚔️武器装备】 relay override omits DNA 武器装备DNA without dropping unaffected clothes or roles', () => {
    const d = fixture({
        records: {
            'A.png': {
                name: 'A',
                entries: {
                    林秋: {
                        姓名: '林秋',
                        核心DNA: '银发蓝眼',
                        服装DNA: '白衬衣黑长裤',
                        武器装备DNA: '武器1{ownership:signature | type:longsword}',
                    },
                    沈墨: {
                        姓名: '沈墨',
                        核心DNA: '黑发灰眼',
                        服装DNA: '深灰风衣',
                        武器装备DNA: '装备1{ownership:regular | type:compass}',
                    },
                },
            },
        },
    });
    const recs = [
        { name: '林秋', base: '林秋', content: d.buildContent(d.currentEntries().林秋, true) },
        { name: '沈墨', base: '沈墨', content: d.buildContent(d.currentEntries().沈墨, true) },
    ];

    const equipOnly = d.buildSendBlock(
        recs,
        '【剧组造型与衣柜锁定令（优先级高于末尾原始DNA）】\n- 林秋：[📌锁原装] 【⚔️武器装备】武器1{type:magic_staff}'
    );
    assert.match(equipOnly, /本轮武器装备按图鉴衣柜指令执行。/);
    assert.match(equipOnly, /服装DNA：白衬衣黑长裤/);
    assert.doesNotMatch(equipOnly, /type:longsword/);
    assert.match(equipOnly, /type:compass/);

    const both = d.buildSendBlock(
        recs,
        '【剧组造型与衣柜锁定令（优先级高于末尾原始DNA）】\n- 林秋：[👗衣柜已锁定(swimsuit)] white bikini 【⚔️武器装备】武器1{type:parasol}'
    );
    assert.match(both, /本轮服装与武器装备按图鉴衣柜指令执行。/);
    assert.doesNotMatch(both, /白衬衣黑长裤/);
    assert.doesNotMatch(both, /type:longsword/);
    assert.match(both, /深灰风衣/);
    assert.match(both, /type:compass/);

    const clothesOnly = d.buildSendBlock(
        recs,
        '【剧组造型与衣柜锁定令（优先级高于末尾原始DNA）】\n- 林秋：[👗衣柜已锁定(swimsuit)] white bikini'
    );
    assert.match(clothesOnly, /本轮服装按图鉴衣柜指令执行。/);
    assert.doesNotMatch(clothesOnly, /白衬衣黑长裤/);
    assert.match(clothesOnly, /type:longsword/);
});


