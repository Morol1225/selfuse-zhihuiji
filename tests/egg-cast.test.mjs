import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planEggCast } from '../egg-cast.js';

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
