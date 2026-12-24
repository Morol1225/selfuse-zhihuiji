// Use the entries selected for this request. Atlas may already be showing the next roll.
const BOOK = "【同人图鉴_动态绿灯】";
const EGG = "__同人图鉴_生图彩蛋__";
const turns = new Map();

function roleName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= 80 && !/[\r\n<>]/.test(name) ? name : "";
}

function castNames(body, entries, roles) {
  const owners = new Map();
  const canonical = new Set();
  function add(name, aliases = []) {
    name = roleName(name);
    if (!name) return;
    canonical.add(name);
    for (const alias of aliases) {
      const key = roleName(alias);
      if (key.length < 2) continue;
      if (!owners.has(key)) owners.set(key, name);
      else if (owners.get(key) !== name) owners.set(key, "");
    }
  }
  for (const { name, aliases } of roles) add(name, aliases);
  for (const row of entries) {
    const keys = Array.isArray(row.key) ? row.key : [];
    if (!row.content || keys.some(k => String(k).startsWith("__同人图鉴_"))) continue;
    const name = row.comment?.replace(/^\[手动\]\s*/, "").trim();
    if (!name || /^[【\[]/.test(name)) continue;
    add(name, keys);
  }
  for (const name of canonical) owners.set(name, name);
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

function isGroup(item) {
  if (item.targetCharCount > 1 || item.charSlots?.length > 1) return true;
  const tags = (item.title + " " + item.tags).toLowerCase()
    .replace(/(?:双人|两人|三人|[2-9]人)(?:床|沙发|座|椅|桌|房|间|浴缸|伞|秋千|帐篷|车|套餐|份)/g, "");
  return /\b(?:[2-9]\s*(?:girls?|boys?|people)|multiple[ _](?:girls|boys)|couple)\b|双人|两人|多人|三人|[2-9]人/.test(tags)
    || (/\b1girl\b/.test(tags) && /\b1boy\b/.test(tags));
}

// Create one plan per prompt, outside the retry loop. A preview never advances the queue.
export function planEggCast({ books, api, body, prompt, chatKey, roles, preview }) {
  const entries = books.find(b => b.worldName === BOOK)?.entries;
  const relay = entries?.find(e => e.key?.includes(EGG))?.content?.trim();
  if (!relay || !body || !api?.getActiveBundle || !api.buildPayload || api.getCfg?.()?.enabled === false) return;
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
  const names = castNames(body, entries, roles());
  const rules = [
    "【彩蛋主演轮换】仅作用于本轮已有彩蛋。正片、选区、总张数、彩蛋顺序和输出格式不变。",
    "单人彩蛋从本层实际出场人物中轮流选主演，原创与同人机会相同。每人一次后才可重复，不按资料顺序默认选第一人。",
    "沿用各自的外貌和衣柜设定，不混用他人特征。多人彩蛋保留原人数与互动，不占单人轮次。明确指定的角色或人数优先。"
  ];
  let summary = "由模型按正文分配";
  if (names.length >= 2) {
    const prev = turns.get(chatKey);
    const roster = JSON.stringify(names);
    const start = prev?.roster === roster ? prev.next : Math.floor(Math.random() * names.length);
    summary = singles.map((id, i) => "#" + id + " → " + names[(start + i) % names.length]).join("、");
    rules.push("单人彩蛋编号对应主演（编号从第一条彩蛋开始）：" + summary + "。");
    if (!preview) {
      turns.delete(chatKey);
      turns.set(chatKey, { roster, next: (start + singles.length) % names.length });
      if (turns.size > 32) turns.delete(turns.keys().next().value);
    }
  }
  return { instruction: rules.join("\n"), summary };
}
