import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectEggCandidateNames, parseEggCastRoster, planEggCast, resolveEggCameoContext } from '../egg-cast.js';

const book = '【同人图鉴_动态绿灯】';
const single = { title:'单人', tags:'solo', targetCharCount:1 };
const group = { title:'聚会', tags:'two friends', targetCharCount:2 };
function data(items, chatKey = 'one') {
  const blocks = items.map((egg, i) => '【主题内容】' + egg.title + i + '：' + egg.tags);
  const content = items.length === 1
    ? '【本轮彩蛋灵感（仅用于最后一张彩蛋图，不回流正文）】\n使用说明：引导\n' + blocks[0]
    : '【本轮彩蛋灵感（共 ' + items.length + ' 条，按顺序分别用于末尾 ' + items.length + ' 张彩蛋图，不回流正文）】\n使用说明：引导\n\n' +
      blocks.map((s, i) => '=== 彩蛋 #' + (i+1) + ' ===\n' + s).join('\n\n');
  const bundle = items.map((item, i) => ({...item, text:blocks[i]}));
  return {
    api: { getActiveBundle: () => bundle, buildPayload: egg => '标题\n使用说明\n' + egg.text },
    books: [{ worldName:book, entries:[
      { comment:'林秋', key:['阿秋'], content:'角色词' },
      { comment:'[手动] 远山', key:['远山'], content:'其他楼' },
      { comment:'[服饰] 水手服', key:['水手服'], content:'衣服' },
      { comment:'彩蛋', key:['__同人图鉴_生图彩蛋__'], content }
    ] }],
    body:'阿秋和小岚、白露换上水手服。', prompt:[{role:'user', content:[{type:'text',text:content}]}],
    roles:() => [{name:'云岚',aliases:['小岚']}, {name:'白露',aliases:[]}, {name:'白露',aliases:[]}],
    chatKey
  };
}
const leads = plan => plan.summary.split('、').map(x => x.split(' → ')[1]);
test('one combined cast per chat cycles before repeating and skips group slots', () => {
  const batch = data([single,group,single,single,single]);
  const plan = planEggCast(batch);
  const names = leads(plan);
  assert.deepEqual(names.slice(0,3).sort(), ['云岚','林秋','白露']);
  assert.equal(names[3], names[0]);
  assert.doesNotMatch(plan.summary, /#2|水手服|远山/);
  assert.match(plan.instruction, /多人彩蛋保留/);
  assert.deepEqual(leads(planEggCast({...batch,preview:true})), leads(planEggCast(batch)));
});
test('one single slot per round does not starve other characters or advance another chat', () => {
  const a = data([single], 'a'), b = data([single], 'b');
  const names = [];
  for (let i = 0; i < 3; i++) {
    names.push(...leads(planEggCast(a)));
    planEggCast(b);
  }
  assert.equal(new Set(names).size, 3);
});
test('all multiplayer, stale Atlas, inactive book and absent payload leave the request alone', () => {
  const all = [group,{charSlots:['a','b']},{tags:'1girl, 1boy'},{tags:'2girls'}];
  assert.equal(planEggCast(data(all)), undefined);
  assert.equal(planEggCast({ ...data(all), specified: '云岚、林秋' }), undefined);
  const batch = data([single,single]);
  for (const override of [{books:[]},{api:null},{prompt:[{content:'没有绿灯'}]},{api:data([group,single]).api}]) {
    assert.equal(planEggCast({...batch,...override}), undefined);
  }
});
test('ambiguous alias does not pick a role and a shared name gets only one turn', () => {
  const batch = data([single,single,single], 'names');
  batch.roles = () => [{name:'云岚',aliases:['小岚']},{name:'云清',aliases:['小岚']},{name:'林秋',aliases:[]}];
  assert.doesNotMatch(planEggCast(batch).summary, /云岚|云清|#/);
  batch.body = '云岚和林秋';
  const names = leads(planEggCast(batch));
  assert.equal(names[0], names[2]);
  assert.notEqual(names[1], names[0]);
});

test('disabled Atlas never injects old eggs, and furniture names do not make a single a group', () => {
  const batch = data([{ title:'双人沙发', tags:'solo' }, single], 'sofa');
  assert.equal(new Set(leads(planEggCast(batch))).size, 2);
  batch.api.getCfg = () => ({enabled:false});
  assert.equal(planEggCast(batch), undefined);
});

test('specified roster excludes floor NPCs, rotates even when absent as bonus cameos, and leaves group eggs untouched', () => {
  const batch = data([single, group, single], 'specified-cameo');
  batch.body = '王大叔独自在酒馆喝酒，窗外下着大雨。';
  batch.roles = () => [{ name: '王大叔', aliases: ['大叔'] }];
  batch.allRoles = () => [
    { name: '王大叔', aliases: ['大叔'] },
    { name: '云岚', aliases: ['小岚'] },
    { name: '贝莉卡·格林', aliases: [] }
  ];
  batch.specified = '小岚、云岚, 贝莉卡·格林 / 卡芙卡';
  const round1 = planEggCast(batch);
  const round2 = planEggCast(batch);
  const seen = [...leads(round1), ...leads(round2)];
  assert.equal(round1.specified, true);
  assert.doesNotMatch(round1.summary, /#2|王大叔|大叔/);
  assert.deepEqual(new Set(seen.slice(0, 3)), new Set(['云岚', '贝莉卡·格林', '卡芙卡']));
  assert.equal(seen[3], seen[0]);
  assert.match(round1.instruction, /作为番外单独出镜/);
  assert.match(round1.instruction, /多人彩蛋不受此单人名单限制/);

  // Even a single specified heroine pins all single eggs without falling back to floor NPCs.
  const soloPin = planEggCast({ ...batch, chatKey: 'solo-pin', specified: ['云岚'] });
  assert.equal(soloPin.summary, '#1 → 云岚、#3 → 云岚');
  assert.deepEqual(soloPin.leads, ['云岚']);

  // Ambiguous short name refuses to guess when two dotted Western names share the given name.
  const ambiguous = planEggCast({
    ...batch,
    chatKey: 'ambiguous-spec',
    allRoles: () => [{ name: '贝莉卡·格林', aliases: [] }, { name: '贝莉卡·韦尔', aliases: [] }],
    specified: '贝莉卡'
  });
  assert.equal(ambiguous.instruction, '');
  assert.match(ambiguous.summary, /重名/);
});

test('roster parser, candidate collector, and read-only Atlas cameo supplement handle off-floor characters cleanly', async () => {
  assert.deepEqual(parseEggCastRoster('贝莉卡·格林、Alice Margatroid, 云岚 / 云岚'), ['贝莉卡·格林', 'Alice Margatroid', '云岚']);
  const candidates = collectEggCandidateNames({
    entries: [{ comment: '[手动] 远山', key: ['远山'], content: 'tags' }, { comment: '[服饰] 旗袍', key: ['旗袍'], content: 'dress' }],
    roles: [{ name: '云岚', aliases: ['小岚'] }],
    wardrobeRoles: ['小岚', '卡芙卡']
  });
  assert.deepEqual(candidates, ['云岚', '远山', '卡芙卡']);

  const atlas = {
    getWardrobeSettings: () => ({ mode: '泳装', gender: '仅女角' }),
    wardrobe: {
      loadChatStore: async () => ({
        roles: {
          云岚: {
            castStatus: 'bound',
            castingPrimaryCid: 'skin_1',
            swimsuitPrompt: 'white bikini',
            lockedSlots: { swimsuit: true }
          }
        }
      }),
      outfitChoice: () => ({ slot: 'swimsuit' }),
      readSkins: async () => new Map([[7, { ctag: 'lumine_(genshin_impact)' }]]),
      faceFor: () => ({ positive: '1.0::lumine_(genshin_impact)::', suspended: false })
    },
    searchChars: q => q.toLowerCase() === '卡芙卡'
      ? [{ idx: 3, cid: 'kafka_hsr', name: '卡芙卡', wtag: 'honkai:_star_rail', keys: ['卡芙卡'] }]
      : [],
    getCharDetail: async cid => cid === 'kafka_hsr'
      ? { idx: 3, cid, content: 'kafka_(honkai:_star_rail), purple hair, purple eyes' }
      : { idx: 7, cid, content: 'lumine_(genshin_impact), blonde hair' }
  };

  const note = await resolveEggCameoContext({
    atlas,
    leads: ['云岚', '卡芙卡', '林秋'],
    books: [{ worldName: book, entries: [{ comment: '林秋', key: ['林秋'], content: 'already in greenlight' }] }],
    dnaRoles: [{ name: '云岚', aliases: ['小岚'] }],
    promptText: ''
  });
  assert.match(note, /【剧组造型与衣柜锁定令（彩蛋番外主演补充）】/);
  assert.match(note, /- 云岚：\[🎭皮套已锁定\] 1\.0::lumine_\(genshin_impact\)::｜\[👗衣柜已锁定\(swimsuit\)\] white bikini/);
  assert.match(note, /kafka_\(honkai:_star_rail\)/);
  assert.doesNotMatch(note, /already in greenlight/);

  // Atlas 6.10+/6.11+ globalHangerMode + three-part hangers[hk] + entry-bound recommended carrier lines.
  const themeAtlas = {
    getWardrobeSettings: () => ({ wardrobeMode: '原装', wardrobeGender: '仅女角' }),
    wardrobe: {
      loadChatStore: async () => ({
        globalHangerMode: 'theme:qipao',
        globalWardrobeGender: '男女全员',
        roles: {
          云岚: {
            castStatus: 'bound',
            castingPrimaryCid: 'skin_1',
            hangers: {
              'theme:qipao': { upper: 'blue qipao', lower: 'side slit', details: 'floral print', dirty: false }
            },
            lockedSlots: {}
          },
          白露: {
            castStatus: 'original',
            hangers: {
              'theme:qipao': { upper: 'stale draft', lower: '', details: '', dirty: true }
            },
            lockedSlots: {}
          }
        }
      }),
      outfitChoice: (_role, _canon, _dna, mode) => ({ hangerKey: mode, slot: mode }),
      readSkins: async () => new Map([[7, { ctag: 'lumine_(genshin_impact)' }]]),
      faceFor: () => ({ positive: '1.0::lumine_(genshin_impact)::', suspended: false })
    },
    getCharDetail: async () => ({ idx: 7, content: 'lumine_(genshin_impact)' })
  };
  const themeNote = await resolveEggCameoContext({
    atlas: themeAtlas,
    leads: ['云岚', '白露'],
    books: [],
    dnaRoles: [{ name: '云岚', aliases: [] }, { name: '白露', aliases: [] }],
    promptText: '【📌本聊天手动绑脸角色备查】\n- 云岚：[🎭皮套已锁定] 1.0::lumine_(genshin_impact)::'
  });
  assert.match(themeNote, /- 云岚：\[🎭皮套已锁定\] 1\.0::lumine_\(genshin_impact\)::｜\[👗衣柜已锁定\(theme:qipao\)\] blue qipao; side slit; floral print/);
  assert.doesNotMatch(themeNote, /stale draft/);

  const carrierEgg = { title: '街拍', tags: 'solo', targetCharCount: 1, text: '【推荐专属载体：📸 拍立得九宫格】\n【主题内容】街拍：solo' };
  const carrierContent = '【本轮彩蛋灵感（仅用于最后一张彩蛋图，不回流正文）】\n使用说明：引导\n' + carrierEgg.text;
  const carrierPlan = planEggCast({
    api: { getActiveBundle: () => [carrierEgg], buildPayload: egg => '标题\n使用说明\n' + egg.text },
    books: [{ worldName: book, entries: [{ comment: '彩蛋', key: ['__同人图鉴_生图彩蛋__'], content: carrierContent }] }],
    body: '',
    prompt: [{ role: 'user', content: carrierContent }],
    allRoles: () => [{ name: '云岚', aliases: [] }],
    specified: '云岚',
    chatKey: 'carrier-single'
  });
  assert.equal(carrierPlan.summary, '#1 → 云岚');
});

test('collectEggCandidateNames filters retired pure-base wardrobe keys while keeping dotted names and DNA bases', () => {
  // Callback path: filters retired key reported by external API, but never drops dotted Western names.
  const viaCallback = collectEggCandidateNames({
    entries: [],
    roles: [{ name: '林秋', aliases: [] }],
    wardrobeRoles: ['林秋', '旧壳A', '贝莉卡·格林', '旧壳A·战斗'],
    isRetiredPureBaseKey: name => name === '旧壳A' || name === '贝莉卡·格林'
  });
  assert.deepEqual(viaCallback, ['林秋', '贝莉卡·格林', '旧壳A·战斗']);

  // Fallback path: ·原形 and activeDnaForms filter retired wardrobe shells without hiding DNA base names.
  const viaFallback = collectEggCandidateNames({
    entries: [],
    roles: [{ name: '云岚', aliases: [] }],
    wardrobeRoles: ['云岚', '青叶', '青叶·原形', '赤羽', '赤羽·冬装', '贝莉卡·韦尔'],
    activeDnaForms: { 云岚: '便服', 赤羽: '冬装' }
  });
  assert.deepEqual(viaFallback, ['云岚', '青叶·原形', '赤羽·冬装', '贝莉卡·韦尔']);

  // Fallback path also retires any pure base key that has a middot-prefixed form, even without ·原形 or activeDnaForms.
  const viaPrefixAndMonster = collectEggCandidateNames({
    entries: [{ comment: '白石', key: ['白石'], content: 'tags' }],
    roles: [{ name: '白石', aliases: [] }],
    wardrobeRoles: ['白石', '青叶', '青叶·战斗', '贝莉卡', '贝莉卡·格林', '深渊魔龙', '巨岩兽', '巨岩兽·狂化'],
    wardrobeStoreRoles: {
      白石: { isNonHumanMonster: false },
      青叶: {},
      '青叶·战斗': {},
      贝莉卡: {},
      '贝莉卡·格林': {},
      深渊魔龙: { isNonHumanMonster: true },
      巨岩兽: {},
      '巨岩兽·狂化': { isNonHumanMonster: true }
    }
  });
  assert.deepEqual(viaPrefixAndMonster, ['白石', '青叶·战斗', '贝莉卡·格林']);
});

test('resolveEggCameoContext forwards DNA records, skin trait, and active multi-form wardrobe records', async () => {
  const hintCalls = [];
  const choiceCalls = [];
  const atlas = {
    getWardrobeSettings: () => ({ wardrobeMode: '原装', wardrobeGender: '仅女角' }),
    wardrobe: {
      loadChatStore: async () => ({
        globalHangerMode: 'theme:qipao',
        globalWardrobeGender: '仅女角',
        activeDnaForms: { 云岚: '冬装' },
        roles: {
          周舟: {
            castStatus: 'original',
            hangers: {
              'theme:qipao': { upper: 'male qipao', lower: '', details: '', dirty: false }
            },
            lockedSlots: {}
          },
          云岚: {
            castStatus: 'original',
            hangers: {
              'theme:qipao': { upper: 'retired shell qipao', lower: '', details: '', dirty: false }
            },
            lockedSlots: {}
          },
          '云岚·冬装': {
            castStatus: 'bound',
            castingPrimaryCid: 'skin_f',
            hangers: {
              'theme:qipao': { upper: 'winter qipao', lower: 'fur trim', details: '', dirty: false }
            },
            lockedSlots: {}
          }
        }
      }),
      readSkins: async () => new Map([[9, { ctag: 'f_skin', trait: 1 }]]),
      getRoleTraitHints: (role, dna) => {
        hintCalls.push({ role, dna });
        return { genderMask: 1 };
      },
      faceFor: () => ({ positive: '1.0::f_skin::', suspended: false }),
      outfitChoice: (_role, _isCanon, dna, mode, gender, trait) => {
        choiceCalls.push({ dna, mode, gender, trait });
        const isMale = /男/.test(String(dna?.['性别/年龄'] || ''));
        const applies = gender === '男女全员' || (gender === '仅女角' ? (trait === 1 || /女/.test(String(dna?.['性别/年龄'] || ''))) : isMale);
        const hk = applies && !isMale ? mode : 'base';
        return { hangerKey: hk, slot: hk };
      }
    },
    getCharDetail: async () => ({ idx: 9, content: 'f_skin' })
  };

  const maleDna = { 姓名: '周舟', '性别/年龄': '男/25' };
  const femaleDna = { 姓名: '云岚·冬装[当前]', 本名: '云岚', '性别/年龄': '女/20' };
  const dnaRoles = [
    { name: '周舟', aliases: [], activeForm: '', dna: maleDna },
    { name: '云岚', aliases: ['小岚'], activeForm: '冬装', dna: femaleDna }
  ];

  const note = await resolveEggCameoContext({
    atlas,
    leads: ['周舟', '云岚'],
    books: [],
    dnaRoles,
    promptText: ''
  });
  assert.equal(hintCalls.length, 1);
  assert.deepEqual(hintCalls[0].dna, femaleDna);
  assert.equal(choiceCalls.length, 2);
  assert.deepEqual(choiceCalls[0], { dna: maleDna, mode: 'theme:qipao', gender: '仅女角', trait: 0 });
  assert.deepEqual(choiceCalls[1], { dna: femaleDna, mode: 'theme:qipao', gender: '仅女角', trait: 1 });
  assert.doesNotMatch(note, /male qipao/);
  assert.doesNotMatch(note, /retired shell qipao/);
  assert.match(note, /- 云岚：\[🎭皮套已锁定\] 1\.0::f_skin::｜\[👗衣柜已锁定\(theme:qipao\)\] winter qipao; fur trim/);

  // Existing active form line in wardrobe relay suppresses duplicate cameo supplement.
  const deduped = await resolveEggCameoContext({
    atlas,
    leads: ['云岚'],
    books: [],
    dnaRoles,
    promptText: '【剧组造型与衣柜锁定令】\n- 云岚·冬装：[👗衣柜已锁定(theme:qipao)] winter qipao; fur trim'
  });
  assert.equal(deduped, '');
});

test('non-human companion egg slots count as single-human eggs and single-lead rules enforce variable format', () => {
  const humanAndMonster = {
    title: '异兽伴行',
    tags: '1girl, 1other, monster',
    targetCharCount: 2,
    charSlots: ['1girl, solo focus, cape', 'no humans, fox, white fur, monster']
  };
  const twoHumans = {
    title: '双人同行',
    tags: '1girl, 1boy',
    targetCharCount: 2,
    charSlots: ['1girl, cape', '1boy, coat']
  };
  const monsterOnly = {
    title: '巨兽独照',
    tags: 'no humans, monster',
    targetCharCount: 2,
    charSlots: ['no humans, fox, monster', 'no humans, dragon, beast']
  };
  const batch = data([humanAndMonster, twoHumans, monsterOnly], 'monster-companion');
  batch.allRoles = () => [
    { name: '青叶.星', aliases: ['青叶'] },
    { name: '云岚', aliases: [] }
  ];
  batch.characterVarRoles = [
    { name: '青叶', aliases: ['青叶', 'Aoba'], varName: 'Aoba' }
  ];
  batch.specified = '青叶.星';
  const plan = planEggCast(batch);
  assert.equal(plan.summary, '#1 → 青叶.星');
  assert.match(plan.instruction, /【彩蛋主演指定】/);
  assert.match(plan.instruction, /固定由「青叶\.星」担任唯一人类主演/);
  assert.match(plan.instruction, /绿灯条数不足时额外自拟的彩蛋/);
  assert.match(plan.instruction, /非人槽位保留原魔兽设定/);
  assert.match(plan.instruction, /【智绘姬角色变量格式铁律】/);
  assert.ok(plan.instruction.includes('青叶.星 → ${"name":"Aoba", "angle":"from front", "upperBody":"sfw", "lowerBody":"sfw"}$'));

  // Ambiguous prefix across two distinct varNames refuses to emit a guessed variable format rule.
  const ambiguousVar = planEggCast({
    ...batch,
    chatKey: 'monster-ambiguous-var',
    characterVarRoles: [
      { name: '青叶', aliases: ['青叶', 'AobaA'], varName: 'AobaA' },
      { name: '青叶', aliases: ['青叶', 'AobaB'], varName: 'AobaB' }
    ]
  });
  assert.equal(ambiguousVar.summary, '#1 → 青叶.星');
  assert.doesNotMatch(ambiguousVar.instruction, /【智绘姬角色变量格式铁律】/);
});
