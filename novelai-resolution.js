// Text-to-image only. Reference preprocessing uses a separate resolution table.
export const NOVELAI_SIZES = [
  ["壁纸", [[1920, 1088, "电脑壁纸"], [1088, 1920, "手机壁纸"]]],
  ["大图", [[1536, 1024, "横图"], [1024, 1536, "竖图"], [1472, 1472, "方图"]]],
  ["标准", [[1216, 832, "横图"], [832, 1216, "竖图"], [1024, 1024, "方图"]]],
  ["小图", [[768, 512, "横图"], [512, 768, "竖图"], [640, 640, "方图"]]],
  ["扩展尺寸", [[2048, 1152, "16∶9 壁纸"], [2048, 1280, "16∶10 壁纸"], [1024, 576, "16∶9"], [512, 512, "图标"]]]
];

const enabled = value => value === true || value === "true";
const MAX_PIXELS = 3145728;

export function allowPromptSize(settings) {
  return String(settings.aiAutonomousResolution) !== "false" && !enabled(settings.novelai_lock_size);
}

export function sizeWarning(width, height) {
  if (width * height > MAX_PIXELS) return "超过 3,145,728 像素，建议选 2048×1152 后放大。";
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n % 64 === 0)) {
    return "宽高须为 64 的正整数倍。1080p 壁纸可选 1920×1088 或 2048×1152。";
  }
  return "";
}

// https://github.com/rhnu/novelai-bridge/blob/main/docs/anlas-pricing.md
// https://github.com/Mincor34/nai-gateway/blob/main/docs/anlas-calculation.md
// Show both rates rather than assuming a subscription from a saved API key.
export function estimateAnlas(width, height, settings, actual = null) {
  const model = actual?.model ?? settings.novelaimode ?? "";
  const v5 = model.startsWith("nai-diffusion-5");
  const medium = model === "nai-diffusion-5-full-medium" ||
    (model === "nai-diffusion-5-full" && settings.novelai_v5_effort === "medium");
  const steps = medium ? 14 : Number(actual?.steps ?? settings.novelai_steps);
  const warning = sizeWarning(width, height);
  if (warning) return { warning };
  if (!Number.isInteger(steps) || steps < 1) return { warning: "请填写有效的生成步数。" };
  const area = width * height;
  const raw = 2.951823174884865e-6 * area + 5.753298233447344e-7 * area * (medium ? 23 : steps);
  const smea = model === "nai-diffusion-3" && enabled(actual?.sm ?? settings.sm);
  const multiplier = smea ? (enabled(actual?.sm_dyn ?? settings.dyn) ? 1.4 : 1.2) : 1;
  // Medium uses the unrounded 23-step base, despite sampling at 14 steps.
  const base = Math.max(2, Math.ceil((medium ? raw / 1.75 : Math.ceil(raw)) * multiplier * (v5 ? 1.5 : 1)));
  if (base > 140) return { overLimit: true, warning: "基础费用超过单张 140 点，建议减少步数或降低分辨率。" };

  let refs = 0;
  let vibes = 0;
  let randomVibe = false;
  if (settings.client !== "jiuguan") {
    if (actual) {
      refs = actual.director_reference_images_cached?.length || 0;
      vibes = actual.reference_image_multiple_cached?.length || 0;
    } else if (v5 && !medium && enabled(settings.nai5PreciseCharRef)) {
      const group = settings.preciseCharRefGroups?.[settings.preciseCharRefGroupId];
      if (Array.isArray(group?.references)) refs = group.references.filter(ref => ref?.imageId && ref.enabled !== false).length;
    } else if (model.startsWith("nai-diffusion-4-5") && enabled(settings.nai3CharRef)) {
      const group = settings.charRefGroups?.[settings.charRefGroupId];
      if (Array.isArray(group?.references)) refs = group.references.filter(ref => ref?.imageId).length;
    } else if (model.startsWith("nai-diffusion-4") && enabled(settings.enableVibeGroupTransfer)) {
      randomVibe = enabled(settings.randomVibeGroup);
      if (!randomVibe) vibes = settings.vibeGroups?.[settings.vibeGroupId]?.vibes?.length || 0;
    }
  }
  const extra = refs * 5 + Math.max(0, vibes - 4) * 2;
  const eligible = area <= 1048576 && steps <= 28;
  return { steps, base, refs, vibes, randomVibe, extra, total: base + extra,
    opus: eligible ? extra : base + extra, eligible, v5, medium };
}

export function quoteText(quote) {
  if (quote.warning) return quote.warning;
  const { total, opus, eligible, randomVibe } = quote;
  const suffix = randomVibe ? "＋随机氛围费" : "";
  return eligible
    ? `${total} 点 · Opus ${opus} 点${suffix}`
    : `Opus/全档位 ${opus} 点${suffix}`;
}

// Both the model settings and the long-press dialog use the same menu.
export function populateSizes(select) {
  const doc = select.ownerDocument;
  select.replaceChildren();
  for (const [label, sizes] of NOVELAI_SIZES) {
    const group = doc.createElement("optgroup");
    group.label = label;
    for (const [w, h, name] of sizes) {
      const option = doc.createElement("option");
      option.value = `${w}x${h}`;
      option.dataset.name = name;
      group.append(option);
    }
    select.append(group);
  }
  const custom = doc.createElement("option");
  custom.value = "custom";
  custom.textContent = "自定义宽高";
  select.append(custom);
}

export function applySize(select, width, height) {
  if (select.value === "custom") {
    width.focus();
    return;
  }
  if (select.value) [width.value, height.value] = select.value.split("x");
}

export function refreshSizeQuote(select, width, height, output, settings) {
  const w = Number(width.value), h = Number(height.value);
  const key = `${w}x${h}`;
  let selected = "custom";
  for (const option of select.options) {
    if (!option.dataset.name) continue;
    const [x, y] = option.value.split("x").map(Number);
    const quote = estimateAnlas(x, y, settings);
    const price = quote.warning ? (quote.overLimit ? "超出上限" : "待填步数") : quoteText(quote);
    const label = `${x}×${y} ${option.dataset.name} · ${price}`;
    if (option.textContent !== label) option.textContent = label;
    if (option.value === key) selected = key;
  }
  select.value = selected;
  const quote = estimateAnlas(w, h, settings);
  const notes = [];
  const thirdParty = settings.novelaisite && settings.novelaisite !== "官网";
  if (!quote.warning) {
    notes.push(`${w}×${h} · ${quote.steps} 步 · ${quoteText(quote)}`);
    if (quote.extra) notes.push(`含参考附加费 ${quote.extra} 点`);
    if (quote.randomVibe) notes.push("随机组超出 4 张的部分每张加 2 点");
    if (quote.eligible) {
      notes.push(quote.v5 ? "Opus 免费需有可用 V5 额度，Tablet/Scroll 按全额扣点" : "Opus 免费需订阅有效，Tablet/Scroll 按全额扣点");
    } else {
      const overPx = w * h > 1048576;
      const overSteps = quote.steps > 28;
      const reason = overPx && overSteps ? "超出 1024×1024 且超过 28 步" : overPx ? "超出 1024×1024 免费像素上限" : "超过 28 步免费上限";
      notes.push(`${reason}，Opus 无折扣、与 Tablet/Scroll 同价${quote.v5 ? "（直接扣 Anlas，不扣 V5 额度）" : ""}`);
    }
    if (w === 1920 && h === 1088) notes.push("上下各裁 4 像素即为 1080p");
  } else {
    notes.push(quote.warning);
  }
  if (thirdParty) notes.push("第三方以站点实际计费为准");
  output.textContent = "官网单张预估（Anlas） · " + notes.join(" · ");
  output.dataset.warning = String(!!quote.warning);
  return quote;
}
