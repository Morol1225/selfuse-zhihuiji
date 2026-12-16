import assert from "node:assert/strict";
import test from "node:test";
import { NOVELAI_SIZES, allowPromptSize, estimateAnlas, quoteText, sizeWarning } from "../novelai-resolution.js";

const v5 = { novelaimode: "nai-diffusion-5-full", novelai_steps: 23 };
const medium = { ...v5, novelai_v5_effort: "medium" };
const v45 = { ...v5, novelaimode: "nai-diffusion-4-5-full" };

test("11 standard presets, legacy square and extra widescreen sizes", () => {
  const sizes = NOVELAI_SIZES.slice(0, 4).flatMap(([, group]) => group);
  assert.equal(new Set(sizes.map(([w, h]) => w + "x" + h)).size, 11);
  for (const [, group] of NOVELAI_SIZES) {
    for (const [w, h] of group) assert.equal(sizeWarning(w, h), "");
  }
  assert.match(sizeWarning(1920, 1080), /64/);
  assert.match(sizeWarning(2560, 1440), /64|像素/);
  assert.match(sizeWarning(2560, 1536), /像素/);
  assert.equal(sizeWarning(2048, 1536), "");
});

test("pricing uses actual steps, V5 multiplier, Medium formula and V3 SMEA", () => {
  for (const [w, h, high, med, old] of [
    [640, 640, 11, 6, 7], [832, 1216, 26, 15, 17], [1024, 1024, 26, 15, 17],
    [1536, 1024, 39, 22, 26], [1472, 1472, 54, 31, 36],
    [1920, 1088, 51, 29, 34], [2048, 1152, 59, 33, 39],
  ]) {
    assert.equal(estimateAnlas(w, h, v5).total, high);
    assert.equal(estimateAnlas(h, w, medium).total, med);
    assert.equal(estimateAnlas(w, h, v45).total, old);
  }
  const v3 = { novelaimode: "nai-diffusion-3", novelai_steps: "28", sm: "true" };
  assert.equal(estimateAnlas(1024, 1024, v3).total, 24);
  assert.equal(estimateAnlas(1024, 1024, { ...v3, dyn: true }).total, 28);
  assert.match(estimateAnlas(2048, 1536, { ...v5, novelai_steps: 60 }).warning, /140/);
});

test("Opus waiver applies to base only, and only within both limits", () => {
  const s = { ...v5, novelai_steps: 28, nai5PreciseCharRef: "true", preciseCharRefGroupId: "A",
    preciseCharRefGroups: { A: { references: [{ imageId: "1" }, { imageId: "2", enabled: false }, {}] } } };
  assert.equal(estimateAnlas(1024, 1024, s).opus, 5);
  assert.equal(estimateAnlas(1024, 1024, { ...s, novelai_steps: 29 }).eligible, false);
  assert.equal(estimateAnlas(1920, 1088, s).eligible, false);
  assert.equal(estimateAnlas(1920, 1088, { ...s, novelai_v5_effort: "medium" }).total, 29);
  assert.equal(estimateAnlas(1024, 1024, { ...s, client: "jiuguan" }).opus, 0);
  assert.equal(estimateAnlas(1024, 1024, s, { steps: 23, director_reference_images_cached: [] }).opus, 0);
  assert.equal(estimateAnlas(1024, 1024, v45, { reference_image_multiple_cached: Array(6) }).opus, 4);
});

test("quoteText always shows Opus pricing including high-resolution sizes", () => {
  assert.equal(quoteText(estimateAnlas(832, 1216, v5)), "26 点 · Opus 0 点");
  assert.equal(quoteText(estimateAnlas(1536, 1024, v5)), "Opus/全档位 39 点");
  assert.equal(quoteText(estimateAnlas(1920, 1088, medium)), "Opus/全档位 29 点");
  assert.equal(quoteText(estimateAnlas(1024, 1024, { ...v5, novelai_steps: 29 })), "Opus/全档位 32 点");
});

test("NovelAI size lock does not require changing global AI preferences", () => {
  assert.equal(allowPromptSize({}), true);
  assert.equal(allowPromptSize({ aiAutonomousResolution: "false" }), false);
  assert.equal(allowPromptSize({ novelai_lock_size: "true", aiAutonomousResolution: true }), false);
  assert.equal(allowPromptSize({ novelai_lock_size: false, aiAutonomousResolution: "true" }), true);
});
