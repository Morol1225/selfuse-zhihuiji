const CHAR_BTN_SELECTOR = "button.st-chatu8-image-button[data-char-btn-color]";
const CHAR_BTN_TEXT_SELECTOR = `${CHAR_BTN_SELECTOR}:not([data-loading="true"])`;

const LEGACY_CHARACTER_SUFFIXES = [
  "-sfw-upperbody-sfw-lowerbody",
  "-sfw-upperbody-nsfw-lowerbody",
  "-nsfw-upperbody-sfw-lowerbody",
  "-nsfw-upperbody-nsfw-lowerbody",
  "-sfw-upperbody-sfw-fullbody",
  "-sfw-upperbody-nsfw-fullbody",
  "-nsfw-upperbody-sfw-fullbody",
  "-nsfw-upperbody-nsfw-fullbody",
  "-sfw-upperbody",
  "-nsfw-upperbody",
  "-sfw-lowerbody",
  "-nsfw-lowerbody"
];

const MULTI_CHAR_TAG_RE = /\b(?:[2-9]\+?\s*(?:girls?|boys?|people|persons|characters|women|men)|multiple\s+(?:girls|boys|people|persons|characters)|crowd|group\s+shot)\b/i;
const HUMAN_SLOT_RE = /\b(?:[1-9]\+?\s*)?(?:girls?|boys?|women|woman|men|man|futanari|femboy|loli|shota|humanoid|anthro|bystander|crowd|person|people)\b/i;
const NON_HUMAN_SLOT_RE = /\b(?:other|1\s*other|[2-9]\+?\s*others|no\s+humans?|non[- ]?human|monster|creature|beast|animal|dragon|fox|wolf|dog|cat|horse|tentacles?|slime|golem|mecha|robot|demon\s+beast|mythical\s+creature|feral)\b/i;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/-/g, " ")
    .replace(/[''`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function calculateMatchScore(inputName, presetName) {
  if (!inputName || !presetName || typeof inputName !== "string" || typeof presetName !== "string") {
    return 0;
  }
  if (inputName === presetName) return 1000 + presetName.length;
  if (inputName.includes(presetName)) return 100 + presetName.length;
  if (presetName.includes(inputName)) return 50 + inputName.length;
  return 0;
}

function collectCharacterCandidates(inputName, characterPresets, characterIds) {
  const candidates = [];
  for (const charId of characterIds) {
    const char = characterPresets?.[charId];
    if (!char || typeof char !== "object") continue;
    for (const field of ["nameEN", "nameCN"]) {
      if (!char[field]) continue;
      for (const rawName of String(char[field]).split("|")) {
        const trimmedName = rawName.trim();
        if (!trimmedName) continue;
        const score = calculateMatchScore(inputName, normalizeName(trimmedName));
        if (score > 0) {
          candidates.push({ presetId: charId, preset: char, score, matchedName: trimmedName });
        }
      }
    }
  }
  return candidates;
}

function findBestCharacterEntry(inputName, characterPresets, enabledCharacters, commonCharacters) {
  const presetNames = (entries) => (Array.isArray(entries) ? entries : [])
    .map((entry) => typeof entry === "string" ? entry : entry?.characterPresetName)
    .filter(Boolean);
  const pools = [
    presetNames(enabledCharacters),
    presetNames(commonCharacters),
    Object.keys(characterPresets || {})
  ];
  for (const pool of pools) {
    const candidates = collectCharacterCandidates(inputName, characterPresets, pool);
    if (candidates.length > 0) {
      return candidates.reduce((best, current) => current.score > best.score ? current : best);
    }
  }
  return null;
}

export function normalizeButtonColor(value) {
  const raw = String(value ?? "").trim();
  const match = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) return "";
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

function hexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16)
  };
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;
  if (delta === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / delta + 2) * 60;
  else h = ((rn - gn) / delta + 4) * 60;
  return { h, s, l };
}

function hslToHex(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hue < 60) [rn, gn, bn] = [c, x, 0];
  else if (hue < 120) [rn, gn, bn] = [x, c, 0];
  else if (hue < 180) [rn, gn, bn] = [0, c, x];
  else if (hue < 240) [rn, gn, bn] = [0, x, c];
  else if (hue < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  const toHex = (v) => Math.round(clamp((v + m) * 255, 0, 255)).toString(16).padStart(2, "0");
  return `#${toHex(rn)}${toHex(gn)}${toHex(bn)}`;
}

function relativeLuminance(r, g, b) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function buildButtonColorPalette(hex) {
  const solid = normalizeButtonColor(hex);
  if (!solid) return null;
  const { r, g, b } = hexToRgb(solid);
  const { h, s, l } = rgbToHsl(r, g, b);
  const startSat = s >= 0.08 ? clamp(s * 1.05, 0.2, 1) : s;
  const endSat = s >= 0.08 ? clamp(s * 1.02, 0.2, 1) : s;
  const start = hslToHex(h - 10, startSat, clamp(l - 0.16, 0.12, 0.85));
  const end = hslToHex(h + 12, endSat, clamp(l + 0.12, 0.22, 0.92));
  const text = relativeLuminance(r, g, b) > 0.56 ? "#1a1a1a" : "#ffffff";
  return { solid, start, mid: solid, end, rgb: `${r}, ${g}, ${b}`, text };
}

export function buildCharacterButtonColorCSS(styleName, _isDark = true) {
  const sel = CHAR_BTN_SELECTOR;
  const selTxt = CHAR_BTN_TEXT_SELECTOR;
  const selNotLoad = `${sel}:not([data-loading="true"])`;
  switch (styleName) {
    case "极简文字":
      return `
        ${sel} {
          background: transparent !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-solid) !important;
        }
        ${selNotLoad}::after {
          background-color: var(--st-chatu8-char-solid) !important;
        }
        ${selTxt}:hover {
          color: var(--st-chatu8-char-end) !important;
        }
      `;
    case "手绘风格":
      return `
        ${sel} {
          background: transparent !important;
          border-color: var(--st-chatu8-char-solid) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-solid) !important;
        }
      `;
    case "科技霓虹":
      return `
        ${sel} {
          border-color: rgba(var(--st-chatu8-char-rgb), 0.72) !important;
          box-shadow:
            0 0 8px rgba(var(--st-chatu8-char-rgb), 0.42),
            0 2px 10px rgba(0, 0, 0, 0.3),
            inset 0 1px 0 rgba(var(--st-chatu8-char-rgb), 0.16) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-end) !important;
          text-shadow: 0 0 6px rgba(var(--st-chatu8-char-rgb), 0.65) !important;
        }
        ${selNotLoad}::before {
          background: rgba(var(--st-chatu8-char-rgb), 0.58) !important;
          box-shadow:
            0 -6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.34),
            0 6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.34),
            12px 0 0 0 rgba(var(--st-chatu8-char-rgb), 0.44),
            12px -6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.24) !important;
        }
        ${selNotLoad}::after {
          background: rgba(var(--st-chatu8-char-rgb), 0.58) !important;
          box-shadow:
            0 -6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.34),
            0 6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.34),
            -12px 0 0 0 rgba(var(--st-chatu8-char-rgb), 0.44),
            -12px 6px 0 0 rgba(var(--st-chatu8-char-rgb), 0.24) !important;
        }
        ${sel}:hover {
          box-shadow:
            0 0 16px rgba(var(--st-chatu8-char-rgb), 0.62),
            0 4px 15px rgba(0, 0, 0, 0.35),
            inset 0 1px 0 rgba(var(--st-chatu8-char-rgb), 0.26) !important;
        }
      `;
    case "霓虹图标":
      return `
        ${sel} {
          border-color: rgba(var(--st-chatu8-char-rgb), 0.72) !important;
          box-shadow:
            0 0 10px rgba(var(--st-chatu8-char-rgb), 0.42),
            0 4px 12px rgba(0, 0, 0, 0.4),
            inset 0 0 8px rgba(var(--st-chatu8-char-rgb), 0.16) !important;
        }
        ${selNotLoad}::before {
          color: var(--st-chatu8-char-end) !important;
          text-shadow: 0 0 8px rgba(var(--st-chatu8-char-rgb), 0.85) !important;
        }
        ${sel}:hover {
          border-color: var(--st-chatu8-char-end) !important;
          box-shadow:
            0 0 18px rgba(var(--st-chatu8-char-rgb), 0.62),
            0 6px 15px rgba(0, 0, 0, 0.4),
            inset 0 0 12px rgba(var(--st-chatu8-char-rgb), 0.22) !important;
        }
      `;
    case "全息立方":
      return `
        ${sel} {
          background: rgba(var(--st-chatu8-char-rgb), 0.14) !important;
          border-color: rgba(var(--st-chatu8-char-rgb), 0.55) !important;
          box-shadow: 0 0 15px rgba(var(--st-chatu8-char-rgb), 0.25) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-end) !important;
          text-shadow: 0 0 6px rgba(var(--st-chatu8-char-rgb), 0.85) !important;
        }
        ${selNotLoad}::before {
          background: rgba(var(--st-chatu8-char-rgb), 0.14) !important;
          border-color: rgba(var(--st-chatu8-char-rgb), 0.58) !important;
          box-shadow: inset 0 0 10px rgba(var(--st-chatu8-char-rgb), 0.26) !important;
        }
        ${selNotLoad}::after {
          background: rgba(var(--st-chatu8-char-rgb), 0.12) !important;
          border-color: rgba(var(--st-chatu8-char-rgb), 0.36) !important;
        }
        ${sel}:hover {
          background: rgba(var(--st-chatu8-char-rgb), 0.22) !important;
          box-shadow: 0 0 30px rgba(var(--st-chatu8-char-rgb), 0.48) !important;
        }
      `;
    case "玻璃拟态":
    case "冰封水晶":
    case "悬浮胶囊":
      return `
        ${sel} {
          background: rgba(var(--st-chatu8-char-rgb), 0.30) !important;
          border-color: rgba(var(--st-chatu8-char-rgb), 0.72) !important;
          box-shadow:
            0 4px 15px rgba(var(--st-chatu8-char-rgb), 0.32),
            inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${sel}:hover {
          background: rgba(var(--st-chatu8-char-rgb), 0.42) !important;
          box-shadow:
            0 6px 20px rgba(var(--st-chatu8-char-rgb), 0.48),
            inset 0 1px 0 rgba(255, 255, 255, 0.38) !important;
        }
        ${styleName === "悬浮胶囊" ? `
        ${selNotLoad}::after {
          background: var(--st-chatu8-char-end) !important;
          box-shadow: 0 0 10px rgba(var(--st-chatu8-char-rgb), 0.75) !important;
        }` : ""}
      `;
    case "魔法图标":
    case "森林图标":
    case "少女图标":
    case "星空图标":
    case "宝石图标":
      return `
        ${sel} {
          background: ${styleName === "宝石图标" ? "radial-gradient(circle at 30% 30%, rgba(255, 255, 255, 0.35) 0%, rgba(255, 255, 255, 0) 40%), " : ""}linear-gradient(135deg, var(--st-chatu8-char-start) 0%, var(--st-chatu8-char-mid) 50%, var(--st-chatu8-char-end) 100%) !important;
          box-shadow:
            0 4px 15px rgba(var(--st-chatu8-char-rgb), 0.45),
            inset 0 2px 0 rgba(255, 255, 255, 0.25) !important;
        }
        ${sel}:hover {
          box-shadow:
            0 6px 20px rgba(var(--st-chatu8-char-rgb), 0.58),
            inset 0 2px 0 rgba(255, 255, 255, 0.32) !important;
        }
      `;
    case "流光宝石":
      return `
        ${sel} {
          background:
            radial-gradient(circle at 25% 25%, rgba(255, 255, 255, 0.4) 0%, rgba(255, 255, 255, 0) 35%),
            linear-gradient(135deg, var(--st-chatu8-char-start) 0%, var(--st-chatu8-char-mid) 50%, var(--st-chatu8-char-end) 100%) !important;
          box-shadow:
            0 6px 20px rgba(var(--st-chatu8-char-rgb), 0.40),
            0 3px 8px rgba(0, 0, 0, 0.15),
            inset 0 1px 0 rgba(255, 255, 255, 0.35),
            inset 0 -2px 4px rgba(0, 0, 0, 0.15) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${sel}:hover {
          box-shadow:
            0 8px 25px rgba(var(--st-chatu8-char-rgb), 0.55),
            0 4px 12px rgba(0, 0, 0, 0.2),
            inset 0 1px 0 rgba(255, 255, 255, 0.4),
            inset 0 -2px 4px rgba(0, 0, 0, 0.18) !important;
        }
      `;
    case "云朵白":
      return `
        ${sel} {
          background: linear-gradient(180deg, var(--st-chatu8-char-end) 0%, var(--st-chatu8-char-mid) 55%, var(--st-chatu8-char-start) 100%) !important;
          box-shadow:
            0 6px 20px rgba(var(--st-chatu8-char-rgb), 0.36),
            0 2px 6px rgba(0, 0, 0, 0.08),
            inset 0 2px 0 rgba(255, 255, 255, 0.35),
            inset 0 -2px 4px rgba(0, 0, 0, 0.08) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${selNotLoad}::before,
        ${selNotLoad}::after {
          background: linear-gradient(180deg, var(--st-chatu8-char-end) 0%, var(--st-chatu8-char-mid) 100%) !important;
        }
      `;
    case "极简黑白":
      return `
        ${sel} {
          background: var(--st-chatu8-char-solid) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
      `;
    case "赛博方块":
      return `
        ${sel} {
          background: linear-gradient(to bottom, var(--st-chatu8-char-mid), var(--st-chatu8-char-start)) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${sel}:hover {
          background: linear-gradient(to bottom, var(--st-chatu8-char-end), var(--st-chatu8-char-mid)) !important;
        }
        ${selTxt}:hover {
          color: var(--st-chatu8-char-end) !important;
          text-shadow: 0 0 5px rgba(var(--st-chatu8-char-rgb), 0.9) !important;
        }
        ${selNotLoad}::before {
          background: var(--st-chatu8-char-end) !important;
        }
        ${selNotLoad}:hover::before {
          box-shadow: 0 0 10px var(--st-chatu8-char-end) !important;
        }
      `;
    case "赛博几何":
      return `
        ${sel} {
          background: var(--st-chatu8-char-solid) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${sel}:hover {
          background: var(--st-chatu8-char-end) !important;
        }
      `;
    default:
      return `
        ${sel} {
          background: linear-gradient(135deg, var(--st-chatu8-char-start) 0%, var(--st-chatu8-char-mid) 50%, var(--st-chatu8-char-end) 100%) !important;
          box-shadow:
            0 4px 15px rgba(var(--st-chatu8-char-rgb), 0.42),
            inset 0 1px 0 rgba(255, 255, 255, 0.22) !important;
        }
        ${selTxt} {
          color: var(--st-chatu8-char-text) !important;
        }
        ${sel}:hover {
          box-shadow:
            0 6px 20px rgba(var(--st-chatu8-char-rgb), 0.56),
            inset 0 1px 0 rgba(255, 255, 255, 0.28) !important;
        }
      `;
  }
}

function extractCharacterNamesFromText(text) {
  const extractedNames = [];
  const tokenRe = /\$([^$]+)\$/g;
  let tokenMatch;
  while ((tokenMatch = tokenRe.exec(text)) !== null) {
    const trimmed = String(tokenMatch[1] || "").trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && typeof parsed.name === "string" && parsed.name.trim()) {
          if (Object.hasOwn(parsed, "angle")) {
            extractedNames.push(parsed.name.trim());
          }
          continue;
        }
      } catch {}
    }
    const lower = trimmed.toLowerCase();
    for (const suffix of LEGACY_CHARACTER_SUFFIXES) {
      if (lower.endsWith(suffix)) {
        const rawName = trimmed.slice(0, -suffix.length)
          .replace(/\s+(?:from\s+behind|from\s+front|from\s+side|from\s+above|from\s+below|side\s+view|back\s+view|front\s+view)\s*$/i, "")
          .trim();
        if (rawName) extractedNames.push(rawName);
        break;
      }
    }
  }
  return extractedNames;
}

function isNonHumanCharacterSlot(slotText) {
  if (!slotText || extractCharacterNamesFromText(slotText).length > 0) return false;
  const plain = String(slotText).replace(/\$[^$]+\$/g, " ");
  const forHumanCheck = plain.replace(/\b(?:no\s+humans?|non[- ]?human)\b/gi, " ");
  if (HUMAN_SLOT_RE.test(forHumanCheck)) return false;
  const explicitOther = /\b(?:no\s+humans?|non[- ]?human)\b/i.test(plain) || /^\s*(?:1\s*)?other\b/i.test(plain);
  if (!explicitOther && /\b(?:male|female)s?\b/i.test(forHumanCheck)) return false;
  return NON_HUMAN_SLOT_RE.test(plain);
}

export function resolveCharacterButtonHighlight(promptText, settings) {
  const cleaned = String(promptText || "").replace(/\\n/g, "\n").trim();
  if (!cleaned || !settings || typeof settings !== "object") return null;

  const withoutUc = cleaned.replace(/Character\s+\d+\s+UC:[\s\S]*?(?:;|$)/gi, " ");
  const humanCharSlots = new Set();
  const charSlotRe = /Character\s+(\d+)\s+Prompt:([\s\S]*?)(?:\s*\|\s*centers\s*:[^;]+)?\s*(?:;|$)/gi;
  let slotMatch;
  while ((slotMatch = charSlotRe.exec(withoutUc)) !== null) {
    const slotBody = String(slotMatch[2] || "").trim();
    if (slotBody && !isNonHumanCharacterSlot(slotBody)) {
      humanCharSlots.add(parseInt(slotMatch[1], 10));
    }
  }
  if (humanCharSlots.size > 1) return null;

  const tagText = withoutUc.replace(/\$[^$]+\$/g, " ");
  const humanSoloKinds = [/\b1\s*girl\b/i, /\b1\s*boy\b/i].filter((re) => re.test(tagText)).length;
  if (MULTI_CHAR_TAG_RE.test(tagText) || humanSoloKinds >= 2) return null;

  const extractedNames = extractCharacterNamesFromText(withoutUc);
  if (extractedNames.length === 0) return null;

  const characterPresets = settings.characterPresets || {};
  const enabledCharacters = settings.characterEnablePresetId
    ? settings.characterEnablePresets?.[settings.characterEnablePresetId]?.characters || []
    : [];
  const commonCharacters = settings.characterCommonPresetId
    ? settings.characterCommonPresets?.[settings.characterCommonPresetId]?.characters || []
    : [];

  const identities = new Map();
  for (const rawName of extractedNames) {
    const normalized = normalizeName(rawName);
    if (!normalized) continue;
    const hit = findBestCharacterEntry(normalized, characterPresets, enabledCharacters, commonCharacters);
    const identityKey = hit ? `preset:${hit.presetId}` : `unmatched:${normalized}`;
    if (!identities.has(identityKey)) identities.set(identityKey, hit);
  }
  if (identities.size !== 1) return null;

  const onlyHit = [...identities.values()][0];
  if (!onlyHit?.preset) return null;
  const color = normalizeButtonColor(onlyHit.preset.buttonColor);
  const palette = buildButtonColorPalette(color);
  if (!palette) return null;

  const displayName = String(onlyHit.preset.nameCN || onlyHit.preset.nameEN || onlyHit.presetId)
    .split("|")[0]
    .trim();
  return { presetId: onlyHit.presetId, displayName, color, palette };
}

export function applyCharacterHighlightToButton(button, match) {
  if (!button) return;
  const cssVars = {
    "--st-chatu8-char-solid": match?.palette?.solid,
    "--st-chatu8-char-start": match?.palette?.start,
    "--st-chatu8-char-mid": match?.palette?.mid,
    "--st-chatu8-char-end": match?.palette?.end,
    "--st-chatu8-char-rgb": match?.palette?.rgb,
    "--st-chatu8-char-text": match?.palette?.text
  };
  if (match?.palette) {
    button.dataset.charBtnColor = match.color;
    button.dataset.charBtnName = match.displayName;
    for (const [key, val] of Object.entries(cssVars)) {
      button.style?.setProperty?.(key, val);
    }
    if (!button.title || button.dataset.charBtnTitleManaged === "true") {
      button.title = `单人角色：${match.displayName}`;
      button.dataset.charBtnTitleManaged = "true";
    }
    return;
  }
  delete button.dataset.charBtnColor;
  delete button.dataset.charBtnName;
  for (const key of Object.keys(cssVars)) {
    button.style?.removeProperty?.(key);
  }
  if (button.dataset.charBtnTitleManaged === "true") {
    button.title = "";
    delete button.dataset.charBtnTitleManaged;
  }
}
