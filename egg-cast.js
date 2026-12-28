// Use the entries selected for this request. Atlas may already be showing the next roll.
const BOOK = "【同人图鉴_动态绿灯】";
const EGG = "__同人图鉴_生图彩蛋__";
const turns = new Map();

function roleName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= 80 && !/[\r\n<>]/.test(name) ? name : "";
}

export function parseEggCastRoster(value) {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(/[、,，;；/|｜\r\n\t]+|\s{2,}/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const name = roleName(item);
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function greenlightName(row) {
  const keys = Array.isArray(row?.key) ? row.key : [];
  if (row?.disable || !row?.content || keys.some(k => String(k).startsWith("__同人图鉴_"))) return "";
  const name = roleName(row.comment?.replace(/^\[手动\]\s*/, ""));
  return name && !/^[【\[]/.test(name) ? name : "";
}

function roleIndex(entries = [], roles = []) {
  const owners = new Map();
  const canonical = new Set();
  function bindAlias(alias, name) {
    const key = roleName(alias);
    if (key.length < 2) return;
    if (!owners.has(key)) owners.set(key, name);
    else if (owners.get(key) !== name) owners.set(key, "");
  }
  function add(name, aliases = []) {
    name = roleName(name);
    if (!name) return;
    canonical.add(name);
    for (const alias of aliases) bindAlias(alias, name);
    if (name.includes("·")) bindAlias(name.split("·")[0], name);
  }
  for (const role of roles || []) if (role) add(role.name, role.aliases);
  for (const row of entries || []) {
    const name = greenlightName(row);
    if (name) add(name, Array.isArray(row.key) ? row.key : []);
  }
  for (const name of canonical) owners.set(name, name);
  return { owners, canonical };
}

function isRetiredWardrobeBaseKey(name, rolesMapOrSet, activeDnaForms = null, externalCheck = null) {
  if (!name || name.includes("·")) return false;
  if (typeof externalCheck === "function") {
    try {
      if (externalCheck(name)) return true;
    } catch {}
  }
  const prefix = `${name}·`;
  if (rolesMapOrSet instanceof Set) {
    for (const key of rolesMapOrSet) {
      if (typeof key === "string" && key.startsWith(prefix)) return true;
    }
  } else if (rolesMapOrSet && typeof rolesMapOrSet === "object") {
    if (Object.keys(rolesMapOrSet).some(key => key.startsWith(prefix))) return true;
  }
  if (activeDnaForms && typeof activeDnaForms === "object" && Object.hasOwn(activeDnaForms, name) && activeDnaForms[name]) {
    return true;
  }
  return false;
}

export function collectEggCandidateNames({
  entries = [],
  roles = [],
  wardrobeRoles = [],
  wardrobeStoreRoles = null,
  activeDnaForms = null,
  isRetiredPureBaseKey = null
} = {}) {
  const { owners, canonical } = roleIndex(entries, roles);
  const rawWardrobe = wardrobeRoles?.length
    ? wardrobeRoles
    : (wardrobeStoreRoles && typeof wardrobeStoreRoles === "object" ? Object.keys(wardrobeStoreRoles) : []);
  const normalizedWardrobe = [];
  const wardrobeSet = new Set();
  for (const raw of rawWardrobe) {
    const key = roleName(raw);
    if (!key) continue;
    normalizedWardrobe.push(key);
    wardrobeSet.add(key);
  }
  const retirementSource = wardrobeStoreRoles && typeof wardrobeStoreRoles === "object" ? wardrobeStoreRoles : wardrobeSet;
  const seen = new Set();
  const out = [];
  const push = raw => {
    const key = roleName(raw);
    if (!key) return;
    const resolved = owners.has(key) ? owners.get(key) : key;
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  };
  for (const name of canonical) push(name);
  for (const name of normalizedWardrobe) {
    if (wardrobeStoreRoles && Object.hasOwn(wardrobeStoreRoles, name) && wardrobeStoreRoles[name]?.isNonHumanMonster === true) continue;
    if (isRetiredWardrobeBaseKey(name, retirementSource, activeDnaForms, isRetiredPureBaseKey)) continue;
    push(name);
  }
  return out;
}

function castNames(body, entries, roles) {
  const { owners } = roleIndex(entries, roles);
  // Match long names first, including ambiguous aliases which must not select either role.
  const found = new Set();
  let rest = body;
  for (const word of [...owners.keys()].sort((a, b) => b.length - a.length)) {
    if (!rest.includes(word)) continue;
    const name = owners.get(word);
    const parts = rest.split(word);
    if (name && parts.slice(1).some(t => !t.startsWith("·"))) found.add(name);
    rest = parts.join("\n");
  }
  return [...found].sort();
}

function resolveSpecified(customRaw, entries, roles) {
  const { owners } = roleIndex(entries, roles);
  const names = [];
  const ambiguous = [];
  const seen = new Set();
  for (const token of customRaw) {
    if (owners.has(token)) {
      const target = owners.get(token);
      if (!target) {
        ambiguous.push(token);
        continue;
      }
      if (!seen.has(target)) {
        seen.add(target);
        names.push(target);
      }
    } else if (!seen.has(token)) {
      seen.add(token);
      names.push(token);
    }
  }
  return { names, ambiguous };
}

const EGG_HUMAN_SLOT_RE = /\b(?:[1-9]\+?\s*)?(?:girls?|boys?|women|woman|men|man|futanari|femboy|loli|shota|humanoid|anthro|person|people)\b|女|男|少女|少年|人类|人形|双人|两人|三人|多人/i;
const EGG_NON_HUMAN_SLOT_RE = /\b(?:other|1\s*other|[2-9]\+?\s*others|no\s+humans?|non[- ]?human|monster|creature|beast|animal|dragon|fox|wolf|dog|cat|horse|tentacles?|slime|golem|mecha|robot|demon\s+beast|mythical\s+creature|feral)\b|非人|魔兽|怪物|巨兽|触手|史莱姆|巨龙|魔龙|妖兽|异兽/i;

function isNonHumanEggSlot(slotText) {
  const raw = String(slotText || "");
  if (!raw.trim()) return false;
  const cleaned = raw.replace(/\b(?:no\s+humans?|non[- ]?human)\b|非人/gi, " ");
  if (EGG_HUMAN_SLOT_RE.test(cleaned)) return false;
  const explicitOther = /\b(?:no\s+humans?|non[- ]?human)\b|非人/i.test(raw) || /^\s*(?:1\s*)?other\b/i.test(raw);
  if (!explicitOther && /\b(?:male|female)s?\b/i.test(cleaned)) return false;
  return EGG_NON_HUMAN_SLOT_RE.test(raw);
}

function isGroup(item) {
  const tags = ((item.title || "") + " " + (item.tags || "")).toLowerCase()
    .replace(/(?:双人|两人|三人|[2-9]人)(?:床|沙发|座|椅|桌|房|间|浴缸|伞|秋千|帐篷|车|套餐|份)/g, "");
  const explicitMultiHuman = /\b(?:[2-9]\s*(?:girls?|boys?|people)|multiple[ _](?:girls|boys)|couple)\b|双人|两人|多人|三人|[2-9]人/.test(tags)
    || (/\b1\s*girl\b/.test(tags) && /\b1\s*boy\b/.test(tags));
  if (explicitMultiHuman) return true;
  if (Array.isArray(item.charSlots) && item.charSlots.length > 0) {
    const humanCount = item.charSlots.filter(slot => !isNonHumanEggSlot(slot)).length;
    return humanCount !== 1;
  }
  if (item.targetCharCount > 1) {
    const singleHumanWithNonHuman = (/\b1\s*girl\b/.test(tags) !== /\b1\s*boy\b/.test(tags)) && EGG_NON_HUMAN_SLOT_RE.test(tags);
    if (!singleHumanWithNonHuman) return true;
  }
  return false;
}

function normalizeRoleToken(value) {
  return String(value || "").replace(/\[(?:当前|非当前)\]\s*$/, "").trim().toLowerCase();
}

function resolveCharacterVarBindings(leads, varRoles) {
  if (!Array.isArray(leads) || !leads.length || !Array.isArray(varRoles) || !varRoles.length) return [];
  const entries = [];
  const seenEntries = new Set();
  for (const role of varRoles) {
    const varName = typeof role?.varName === "string" ? role.varName.trim() : "";
    if (!varName) continue;
    const rawAliases = [role.name, ...(Array.isArray(role.aliases) ? role.aliases : []), varName];
    const aliases = [...new Set(rawAliases.map(normalizeRoleToken).filter(Boolean))];
    const dedupeKey = JSON.stringify([varName, aliases]);
    if (seenEntries.has(dedupeKey)) continue;
    seenEntries.add(dedupeKey);
    entries.push({ varName, aliases });
  }
  const bindings = [];
  for (const lead of leads) {
    const cleanLead = String(lead || "").replace(/\[(?:当前|非当前)\]\s*$/, "").trim();
    const q = cleanLead.toLowerCase();
    if (!q) continue;
    const exact = new Set();
    for (const entry of entries) {
      if (entry.aliases.includes(q)) exact.add(entry.varName);
    }
    if (exact.size === 1) {
      bindings.push([cleanLead, [...exact][0]]);
      continue;
    }
    if (exact.size === 0 && /[·.]/.test(q)) {
      const head = q.split(/[·.]/)[0].trim();
      const prefixMatches = new Set();
      for (const entry of entries) {
        if ((head && entry.aliases.includes(head))
            || entry.aliases.some(alias => alias.startsWith(`${q}.`) || alias.startsWith(`${q}·`))) {
          prefixMatches.add(entry.varName);
        }
      }
      if (prefixMatches.size === 1) {
        bindings.push([cleanLead, [...prefixMatches][0]]);
      }
    }
  }
  return bindings;
}

function formatCharacterVarRule(bindings) {
  if (!bindings.length) return "";
  const formatted = bindings
    .map(([lead, varName]) => `${lead} → \${"name":${JSON.stringify(varName)}, "angle":"from front", "upperBody":"sfw", "lowerBody":"sfw"}\$`)
    .join("；");
  return "【智绘姬角色变量格式铁律】以下彩蛋主演已绑定智绘姬角色预设，其角色槽位必须保留原变量调用格式（按画面视角与着装填写 angle/upperBody/lowerBody，服装魔改、闭眼、表情或形态变化词直接追加在变量之后，严禁因微调擅自拆散变量改写为纯手写外貌标签）：" + formatted + "。";
}

function rememberTurn(chatKey, roster, next, preview) {
  if (preview) return;
  turns.delete(chatKey);
  turns.set(chatKey, { roster, next });
  if (turns.size > 32) turns.delete(turns.keys().next().value);
}

// Create one plan per prompt, outside the retry loop. A preview never advances the queue.
export function planEggCast({ books, api, body, prompt, chatKey, roles, allRoles, characterVarRoles = [], specified, preview }) {
  const entries = books.find(b => b.worldName === BOOK)?.entries;
  const relay = entries?.find(e => e.key?.includes(EGG))?.content?.trim();
  const customRaw = parseEggCastRoster(specified);
  if (!relay || (!body && !customRaw.length) || !api?.getActiveBundle || !api.buildPayload || api.getCfg?.()?.enabled === false) return;
  const items = api.getActiveBundle();
  if (!items?.length || items.length > 5) return;
  const header = relay.split("\n", 1)[0].trim();
  if (!header.startsWith("【本轮彩蛋灵感") || !prompt.some(m =>
    typeof m.content === "string" ? m.content.includes(header) :
      Array.isArray(m.content) && m.content.some(p => p.type === "text" && p.text?.includes(header)))) return;
  const sections = relay.split(/^=== 彩蛋 #\d+ ===\s*$/m);
  const parts = sections.length === 1 ? [relay.split("\n").slice(2).join("\n")] : sections.slice(1);
  if (parts.length !== items.length) return;
  const singles = [];
  for (const [i, item] of items.entries()) {
    const text = api.buildPayload(item).split("\n").slice(2).join("\n").trim();
    if (!text || parts[i].trim() !== text) return;
    if (!isGroup(item)) singles.push(i + 1);
  }
  if (!singles.length) return;
  const resolvedAllRoles = (allRoles || roles)?.() || [];
  const varRolePool = [...(characterVarRoles || []), ...resolvedAllRoles]
    .filter(r => r && typeof r.varName === "string" && r.varName.trim());
  if (customRaw.length) {
    const { names, ambiguous } = resolveSpecified(customRaw, entries, resolvedAllRoles);
    if (!names.length) {
      return {
        instruction: "",
        summary: "指定名单存在重名（" + ambiguous.join("、") + "），请改填全名",
        leads: [],
        specified: true
      };
    }
    const prev = turns.get(chatKey);
    const roster = JSON.stringify(["specified", ...names]);
    const start = names.length === 1 ? 0 : (prev?.roster === roster ? prev.next : Math.floor(Math.random() * names.length));
    const picked = singles.map((id, i) => [id, names[(start + i) % names.length]]);
    const leads = [...new Set(picked.map(([, name]) => name))];
    const summary = picked.map(([id, name]) => "#" + id + " → " + name).join("、");
    rememberTurn(chatKey, roster, (start + singles.length) % names.length, preview);
    const rules = names.length === 1
      ? [
        "【彩蛋主演指定】仅作用于本轮彩蛋。正片、选区、总张数、彩蛋顺序和输出格式不变。",
        "所有单人彩蛋（含仅 1 名人类角色搭配 1other/魔兽的彩蛋，以及绿灯条数不足时额外自拟的彩蛋）固定由「" + names[0] + "」担任唯一人类主演，禁止改用或擅自加入其他人类角色。本层未出场时允许直接作为番外单独出镜，不改写正片人物与剧情。",
        "沿用其外貌和衣柜设定，不混用他人特征；若含非人生物/魔兽槽位，仅将人类主角槽代入「" + names[0] + "」，非人槽位保留原魔兽设定。双人及以上人类互动的多人彩蛋不受此单人名单限制，保留原规则、原人数与互动，不占单人轮次。",
        "单人彩蛋编号对应主演（编号从第一条彩蛋开始）：" + summary + "。"
      ]
      : [
        "【彩蛋主演轮换】仅作用于本轮彩蛋。正片、选区、总张数、彩蛋顺序和输出格式不变。",
        "单人彩蛋（含仅 1 名人类角色搭配 1other/魔兽的彩蛋，以及绿灯条数不足时额外自拟的单人彩蛋）仅从指定名单（" + names.join("、") + "）中轮换主演，禁止改用名单外的本层出场人物。指定主演本层未出场时，允许直接作为番外单独出镜，不改写正片人物与剧情。",
        "沿用各自的外貌和衣柜设定，不混用他人特征；若含非人生物/魔兽槽位，仅将人类主角槽代入对应主演，非人槽位保留原魔兽设定。双人及以上人类互动的多人彩蛋不受此单人名单限制，保留原规则、原人数与互动，不占单人轮次。",
        "单人彩蛋编号对应主演（编号从第一条彩蛋开始）：" + summary + "。"
      ];
    const varRule = formatCharacterVarRule(resolveCharacterVarBindings(leads, varRolePool));
    if (varRule) rules.push(varRule);
    return { instruction: rules.join("\n"), summary, leads, specified: true };
  }
  const names = castNames(body || "", entries, roles?.() || []);
  const rules = [
    "【彩蛋主演轮换】仅作用于本轮已有彩蛋。正片、选区、总张数、彩蛋顺序和输出格式不变。",
    "单人彩蛋（含仅 1 名人类角色搭配 1other/魔兽的彩蛋，非人槽位保留原魔兽设定）从本层实际出场人物中轮流选主演，原创与同人机会相同。每人一次后才可重复，不按资料顺序默认选第一人。",
    "沿用各自的外貌和衣柜设定，不混用他人特征。多人彩蛋保留原人数与互动，不占单人轮次。明确指定的角色或人数优先。"
  ];
  let summary = "由模型按正文分配";
  let leads = [];
  if (names.length >= 2) {
    const prev = turns.get(chatKey);
    const roster = JSON.stringify(names);
    const start = prev?.roster === roster ? prev.next : Math.floor(Math.random() * names.length);
    const picked = singles.map((id, i) => [id, names[(start + i) % names.length]]);
    leads = [...new Set(picked.map(([, name]) => name))];
    summary = picked.map(([id, name]) => "#" + id + " → " + name).join("、");
    rules.push("单人彩蛋编号对应主演（编号从第一条彩蛋开始）：" + summary + "。");
    rememberTurn(chatKey, roster, (start + singles.length) % names.length, preview);
    const varRule = formatCharacterVarRule(resolveCharacterVarBindings(leads, varRolePool));
    if (varRule) rules.push(varRule);
  }
  return { instruction: rules.join("\n"), summary, leads, specified: false };
}

function existingWardrobeNames(promptText) {
  const found = new Set();
  let inside = false;
  for (const line of String(promptText || "").split(/\r?\n/)) {
    if (line.includes("【剧组造型与衣柜锁定令")) { inside = true; continue; }
    if (!inside || !line.trim()) continue;
    const row = line.match(/^\s*-\s+(.+?)：/);
    if (!row) { inside = false; continue; }
    found.add(row[1].trim());
  }
  return found;
}

// Read-only supplement for specified single-egg leads absent from this floor's triggered data.
export async function resolveEggCameoContext({
  atlas,
  leads = [],
  books = [],
  dnaRoles = [],
  promptText = "",
  extraWorldEntries = [],
  extraCharacterTexts = []
} = {}) {
  if (!leads.length) return "";
  const entries = books.find(b => b.worldName === BOOK)?.entries || [];
  const inGreenlight = new Set();
  for (const row of entries) {
    const name = greenlightName(row);
    if (name) inGreenlight.add(name);
  }
  const inWardrobe = existingWardrobeNames(promptText);
  const { owners: dnaOwners, canonical: dnaNames } = roleIndex([], dnaRoles);
  const dnaByCanonical = new Map();
  for (const item of dnaRoles || []) {
    const key = roleName(item?.name);
    if (key && !dnaByCanonical.has(key)) dnaByCanonical.set(key, item);
  }
  const resolveDnaMeta = lead => {
    if (dnaByCanonical.has(lead)) return dnaByCanonical.get(lead);
    const mapped = dnaOwners.get(lead);
    return mapped ? dnaByCanonical.get(mapped) || null : null;
  };
  const wardrobeLines = [];
  const charBlocks = [];

  for (const text of extraCharacterTexts) if (text?.trim()) charBlocks.push(text.trim());
  for (const row of extraWorldEntries) if (row?.content?.trim()) charBlocks.push(row.content.trim());

  if (atlas && typeof atlas === "object") {
    let store = null;
    try { store = await atlas.wardrobe?.loadChatStore?.(); } catch {}
    const storeRoles = store?.roles && typeof store.roles === "object" ? store.roles : null;
    const externalRetiredCheck = typeof atlas.wardrobe?.isRetiredPureBaseKey === "function"
      ? name => atlas.wardrobe.isRetiredPureBaseKey(name, storeRoles, store?.activeDnaForms)
      : null;
    const checkRetired = name => isRetiredWardrobeBaseKey(name, storeRoles, store?.activeDnaForms, externalRetiredCheck);
    const activeWorks = new Set();
    try {
      for (const hit of atlas.wardrobe?.getCurrentHits?.() || []) if (hit?.wtag) activeWorks.add(hit.wtag);
      for (const r of Object.values(storeRoles || {})) {
        if (r?.castStatus === "canon" && r.boundCanonCid && typeof atlas.searchChars === "function") {
          for (const h of atlas.searchChars(r.boundCanonCid, 5) || []) {
            if (h.cid === r.boundCanonCid && h.wtag) activeWorks.add(h.wtag);
          }
        }
      }
    } catch {}
    const ws = (() => { try { return atlas.getWardrobeSettings?.() || {}; } catch { return {}; } })();
    const effMode = store?.globalHangerMode || ws.wardrobeMode || ws.mode || "原装";
    const effGender = store?.globalWardrobeGender || ws.wardrobeGender || ws.gender || "仅女角";
    const formatHanger = hanger => {
      if (!hanger || typeof hanger !== "object") return "";
      const upper = String(hanger.upper || "").trim();
      const lower = String(hanger.lower || "").trim();
      const details = String(hanger.details || "").trim();
      if (!lower && !details) return upper;
      return [upper, lower, details].join("; ").replace(/(?:;\s*)+$/, "").trim();
    };
    const ownRole = key => (key && storeRoles && Object.hasOwn(storeRoles, key) ? storeRoles[key] : null);

    for (const lead of leads) {
      const dnaMeta = resolveDnaMeta(lead);
      const dnaRec = dnaMeta?.dna && typeof dnaMeta.dna === "object" ? dnaMeta.dna : null;
      const activeForm = (!lead.includes("·") && (store?.activeDnaForms?.[lead] || dnaMeta?.activeForm)) || "";
      const activeFormKey = activeForm ? `${lead}·${activeForm}` : "";
      const alreadyInWardrobe = inWardrobe.has(lead) || Boolean(activeFormKey && inWardrobe.has(activeFormKey));
      const role = storeRoles
        ? (ownRole(activeFormKey) ||
          (!checkRetired(lead) && ownRole(lead)) ||
          (!lead.includes("·") && ownRole(`${lead}·原形`)) ||
          ownRole(lead) ||
          null)
        : null;
      if (role && !alreadyInWardrobe) {
        const isCanon = role.castStatus === "canon" && Boolean(role.boundCanonCid);
        const parts = [];
        let skinTrait = Number(role.skinMetaSnap?.trait) || 0;
        try {
          if (isCanon && !inGreenlight.has(lead) && !(activeFormKey && inGreenlight.has(activeFormKey))) {
            const detail = await atlas.getCharDetail?.(role.boundCanonCid);
            if (detail?.content?.trim()) charBlocks.push(`▍${lead}\n${detail.content.trim()}`);
          } else if (!isCanon && role.castingPrimaryCid) {
            const detail = await atlas.getCharDetail?.(role.castingPrimaryCid);
            let skinTag = "";
            if (detail && typeof detail.idx === "number" && typeof atlas.wardrobe?.readSkins === "function" && typeof atlas.wardrobe?.faceFor === "function") {
              const skins = await atlas.wardrobe.readSkins([detail.idx]);
              const skin = skins?.get?.(detail.idx);
              if (Number(skin?.trait)) skinTrait = Number(skin.trait);
              const hints = atlas.wardrobe.getRoleTraitHints?.(role, dnaRec) || {};
              const plan = atlas.wardrobe.faceFor(role, hints, skin, false);
              if (plan?.positive && !plan.suspended) {
                skinTag = "[🎭皮套已锁定] " + plan.positive + (plan.negative ? " | uc:" + plan.negative : "");
              }
            }
            if (!skinTag && detail?.content?.trim()) {
              skinTag = "[🎭皮套已锁定] " + detail.content.trim().split(/\r?\n/, 1)[0];
            }
            if (skinTag) parts.push(skinTag);
          }
          const choice = atlas.wardrobe?.outfitChoice?.(role, isCanon, dnaRec, effMode, effGender, skinTrait);
          const hk = choice?.hangerKey || choice?.slot || "base";
          const slot = choice?.slot || (hk === "theme:swimsuit" ? "swimsuit" : hk);
          const hanger = role.hangers?.[hk];
          const rawOutfit = formatHanger(hanger) || (role[slot + "Prompt"] ? String(role[slot + "Prompt"]).trim() : "");
          const dirty = hanger ? Boolean(hanger.dirty) : Boolean(role[slot + "Dirty"]);
          const locked = Boolean(role.lockedSlots?.[hk] || role.lockedSlots?.[slot]);
          const outfitPrompt = rawOutfit && (locked || !dirty) ? rawOutfit : "";
          if (outfitPrompt) parts.push(`[👗衣柜已锁定(${hk})] ${outfitPrompt}`);
        } catch {}
        if (parts.length) wardrobeLines.push(`- ${lead}：${parts.join("｜")}`);
        continue;
      }
      if (!role && !alreadyInWardrobe && !inGreenlight.has(lead) && !dnaNames.has(lead)
          && typeof atlas.searchChars === "function" && typeof atlas.getCharDetail === "function") {
        try {
          const q = lead.toLowerCase();
          const hits = (atlas.searchChars(lead, 30) || []).filter(r =>
            (String(r.name || "").toLowerCase() === q || (r.keys || []).some(k => String(k).toLowerCase() === q))
            && !store?.mutedGreenlightNames?.[lead]
            && !store?.blockedMatches?.[lead + "::" + r.cid]);
          if (hits.length) {
            const inWork = hits.filter(h => h.wtag && activeWorks.has(h.wtag));
            const pool = inWork.length ? inWork : hits;
            const cids = [...new Set(pool.map(h => h.cid).filter(Boolean))];
            if (cids.length === 1) {
              const detail = await atlas.getCharDetail(cids[0]);
              if (detail?.content?.trim()) charBlocks.push(`▍${lead}\n${detail.content.trim()}`);
            }
          }
        } catch {}
      }
    }
  }

  const sections = [];
  if (wardrobeLines.length) {
    sections.push("【剧组造型与衣柜锁定令（彩蛋番外主演补充）】\n" + wardrobeLines.join("\n"));
  }
  if (charBlocks.length) {
    sections.push("【彩蛋番外主演资料（仅用于本轮指定单人彩蛋，严禁混入正片与多人彩蛋）】\n" + charBlocks.join("\n\n"));
  }
  return sections.join("\n\n");
}

