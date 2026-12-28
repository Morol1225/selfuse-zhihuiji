import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCharacterHighlightToButton,
  buildButtonColorPalette,
  buildCharacterButtonColorCSS,
  normalizeButtonColor,
  resolveCharacterButtonHighlight
} from '../char-btn-color.js';

function createSettings(overrides = {}) {
  return {
    characterPresetId: 'Sin',
    characterEnablePresetId: '默认启用列表',
    characterCommonPresetId: '默认通用角色列表',
    characterEnablePresets: {
      默认启用列表: {
        characters: [{ characterPresetName: 'Sin' }]
      }
    },
    characterCommonPresets: {
      默认通用角色列表: {
        characters: []
      }
    },
    characterPresets: {
      Sin: {
        nameCN: '辛',
        nameEN: 'Sin',
        buttonColor: '#e53935'
      },
      Ally: {
        nameCN: '伙伴',
        nameEN: 'Ally',
        buttonColor: '#0ea5e9'
      },
      NoColor: {
        nameCN: '路人',
        nameEN: 'Passerby',
        buttonColor: ''
      }
    },
    ...overrides
  };
}

test('user example: single character JSON plus outfit JSON highlights the character color', () => {
  const settings = createSettings();
  const prompt = '${"name":"Sin", "angle":"from front", "upperBody":"sfw", "lowerBody":"hidden"}$, ${"name":"Seeker Mage Leather Buckle Robe and Trousers", "upperBody":"visible", "lowerBody":"hidden"}$';
  const match = resolveCharacterButtonHighlight(prompt, settings);
  assert.ok(match);
  assert.equal(match.presetId, 'Sin');
  assert.equal(match.displayName, '辛');
  assert.equal(match.color, '#e53935');
  assert.equal(match.palette.mid, '#e53935');
  assert.equal(match.palette.text, '#ffffff');
  assert.match(match.palette.start, /^#[0-9a-f]{6}$/);
  assert.match(match.palette.end, /^#[0-9a-f]{6}$/);
  assert.notEqual(match.palette.start, match.palette.end);
});

test('multi-character mode (1A): ignores UC tags, rejects >=2 slots/counts/roles, merges duplicate same role', () => {
  const settings = createSettings();

  // UC negative containing 2girls must not cancel single-character highlight.
  const singleWithUc = 'Scene Composition: 1girl, solo; Character 1 Prompt: ${"name":"Sin", "angle":"from front", "upperBody":"sfw", "lowerBody":"hidden"}$, standing; Character 1 UC: 2girls, multiple girls;';
  assert.equal(resolveCharacterButtonHighlight(singleWithUc, settings)?.presetId, 'Sin');

  // Two non-empty character slots -> keep default color even if second character has no preset/color.
  const twoSlots = 'Scene Composition: indoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$; Character 2 Prompt: ${"name":"UnknownNPC", "angle":"from front"}$;';
  assert.equal(resolveCharacterButtonHighlight(twoSlots, settings), null);

  // Explicit multi-person tag in Scene Composition or prompt body -> keep default color.
  const twoGirlsTag = 'Scene Composition: 2girls, indoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$;';
  assert.equal(resolveCharacterButtonHighlight(twoGirlsTag, settings), null);
  assert.equal(resolveCharacterButtonHighlight('1girl, 1boy, ${"name":"Sin", "angle":"from front"}$', settings), null);
  assert.equal(resolveCharacterButtonHighlight('multiple girls, ${"name":"Sin", "angle":"from front"}$', settings), null);

  // Two distinct character placeholders (including unconfigured/uncolored) -> keep default color.
  assert.equal(
    resolveCharacterButtonHighlight('${"name":"Sin", "angle":"from front"}$, ${"name":"Passerby", "angle":"from side"}$', settings),
    null
  );
  assert.equal(
    resolveCharacterButtonHighlight('${"name":"Sin", "angle":"from front"}$, ${"name":"Stranger", "angle":"from front"}$', settings),
    null
  );

  // Same character referenced twice resolves to a single identity.
  const duplicated = '${"name":"Sin", "angle":"from front", "upperBody":"sfw"}$, ${"name":"辛", "angle":"from front", "lowerBody":"sfw"}$';
  assert.equal(resolveCharacterButtonHighlight(duplicated, settings)?.presetId, 'Sin');
});

test('non-human 1other and monster companion slots still highlight the solo human character', () => {
  const settings = createSettings();

  // 1girl/1boy paired with 1other or 2others keeps single-character highlight.
  assert.equal(resolveCharacterButtonHighlight('1girl, 1other, ${"name":"Sin", "angle":"from front"}$', settings)?.presetId, 'Sin');
  assert.equal(resolveCharacterButtonHighlight('1boy, 1other, ${"name":"Sin", "angle":"from front"}$', settings)?.presetId, 'Sin');
  assert.equal(resolveCharacterButtonHighlight('1girl, 2others, ${"name":"Sin", "angle":"from front"}$', settings)?.presetId, 'Sin');

  // Non-human Character 2 Prompt slots are exempted.
  const withFoxMonster = 'Scene Composition: 1girl, 1other; Character 1 Prompt: ${"name":"Sin", "angle":"from front", "upperBody":"sfw", "lowerBody":"sfw"}$; Character 2 Prompt: no humans, fox, white fur, monster, multiple eyes, 2::huge monster::;';
  assert.equal(resolveCharacterButtonHighlight(withFoxMonster, settings)?.presetId, 'Sin');

  const withOtherBeast = 'Scene Composition: outdoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$; Character 2 Prompt: other, dragon, beast;';
  assert.equal(resolveCharacterButtonHighlight(withOtherBeast, settings)?.presetId, 'Sin');

  // Humanoid monster girl, untagged human NPC, or 2 humans + 1 monster still return null.
  const withMonsterGirl = 'Scene Composition: outdoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$; Character 2 Prompt: 1girl, fox girl;';
  assert.equal(resolveCharacterButtonHighlight(withMonsterGirl, settings), null);

  const withUntaggedNpc = 'Scene Composition: outdoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$; Character 2 Prompt: white hair, red eyes, standing;';
  assert.equal(resolveCharacterButtonHighlight(withUntaggedNpc, settings), null);

  const twoHumansAndMonster = 'Scene Composition: outdoors; Character 1 Prompt: ${"name":"Sin", "angle":"from front"}$; Character 2 Prompt: no humans, monster; Character 3 Prompt: 1boy, sword;';
  assert.equal(resolveCharacterButtonHighlight(twoHumansAndMonster, settings), null);

  // Rule 2A: plain prompt without $...$ variable still never matches even with 1other.
  assert.equal(resolveCharacterButtonHighlight('Sin, 1girl, 1other, monster', settings), null);
});

test('variable-only matching (2A), legacy syntax, priority order, and color normalization', () => {
  const settings = createSettings({
    characterEnablePresets: {
      默认启用列表: { characters: [{ characterPresetName: 'SinEnabled' }] }
    },
    characterCommonPresets: {
      默认通用角色列表: { characters: ['SinCommon'] }
    },
    characterPresets: {
      SinFallback: { nameCN: '兜底辛', nameEN: 'Sin', buttonColor: '#10b981' },
      SinCommon: { nameCN: '通用辛', nameEN: 'Sin', buttonColor: '#0ea5e9' },
      SinEnabled: { nameCN: '启用辛', nameEN: 'Sin', buttonColor: '#e53935' },
      NoColor: { nameCN: '无色', nameEN: 'NoColor', buttonColor: '' }
    }
  });

  // Plain prompt without $...$ variable must never match under rule 2A.
  assert.equal(resolveCharacterButtonHighlight('Sin, 1girl, solo, looking at viewer', settings), null);

  // Legacy suffix variable matches character while pure outfit variable is ignored.
  assert.equal(resolveCharacterButtonHighlight('$Sin from behind-sfw-upperbody$, $Seeker Mage-upperbody$', settings)?.presetId, 'SinEnabled');

  // Priority: enabled > common > fallback-all.
  settings.characterEnablePresets.默认启用列表.characters = [];
  assert.equal(resolveCharacterButtonHighlight('${"name":"Sin", "angle":"from front"}$', settings)?.presetId, 'SinCommon');
  settings.characterCommonPresets.默认通用角色列表.characters = [];
  assert.equal(resolveCharacterButtonHighlight('${"name":"Sin", "angle":"from front"}$', settings)?.presetId, 'SinFallback');

  // Missing or invalid buttonColor returns null.
  assert.equal(resolveCharacterButtonHighlight('${"name":"NoColor", "angle":"from front"}$', settings), null);
  assert.equal(normalizeButtonColor('#F0A'), '#ff00aa');
  assert.equal(normalizeButtonColor('red'), '');
  assert.equal(buildButtonColorPalette('invalid'), null);
  assert.equal(buildButtonColorPalette('#fde047').text, '#1a1a1a');
  assert.equal(buildButtonColorPalette('#e53935').text, '#ffffff');
});

test('generated CSS scopes strictly to chat buttons, protects loading state, and adapts style categories', () => {
  const styles = ['星空紫', '极简文字', '手绘风格', '科技霓虹', '霓虹图标', '全息立方', '玻璃拟态', '冰封水晶', '悬浮胶囊', '星空图标', '宝石图标', '流光宝石', '云朵白', '极简黑白', '赛博方块', '赛博几何'];
  for (const name of styles) {
    const css = buildCharacterButtonColorCSS(name, true);
    assert.match(css, /button\.st-chatu8-image-button\[data-char-btn-color\]/);
    assert.doesNotMatch(css, /\.st-chatu8-precise-ref-bar|\.ch-egg-bar/);
    if (/(?:^|[\s;{])color\s*:/m.test(css)) {
      assert.match(css, /:not\(\[data-loading="true"\]\)/, `${name} must guard color rules against loading state`);
    }
  }
  const starCss = buildCharacterButtonColorCSS('星空紫', true);
  assert.match(starCss, /linear-gradient\(135deg, var\(--st-chatu8-char-start\)/);
  assert.doesNotMatch(starCss, /::before|::after/, '星空紫 pseudo-elements (stars and ✦) must remain untouched');
});

test('applyCharacterHighlightToButton sets and clears dataset, CSS vars, and managed title safely', () => {
  const vars = new Map();
  const btn = {
    dataset: {},
    title: '',
    style: {
      setProperty: (k, v) => vars.set(k, v),
      removeProperty: (k) => vars.delete(k)
    }
  };
  const match = resolveCharacterButtonHighlight('${"name":"Sin", "angle":"from front"}$', createSettings());
  applyCharacterHighlightToButton(btn, match);
  assert.equal(btn.dataset.charBtnColor, '#e53935');
  assert.equal(btn.dataset.charBtnName, '辛');
  assert.equal(btn.title, '单人角色：辛');
  assert.equal(btn.dataset.charBtnTitleManaged, 'true');
  assert.equal(vars.get('--st-chatu8-char-solid'), '#e53935');
  assert.equal(vars.get('--st-chatu8-char-text'), '#ffffff');

  applyCharacterHighlightToButton(btn, null);
  assert.equal(btn.dataset.charBtnColor, undefined);
  assert.equal(btn.dataset.charBtnName, undefined);
  assert.equal(btn.title, '');
  assert.equal(vars.size, 0);

  // External custom title must be preserved across apply and clear.
  btn.title = '自定义提示';
  applyCharacterHighlightToButton(btn, match);
  assert.equal(btn.title, '自定义提示');
  applyCharacterHighlightToButton(btn, null);
  assert.equal(btn.title, '自定义提示');
});
