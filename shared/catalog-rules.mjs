export const COLOR_RULES = [
  { color: "黑色", aliases: ["酒黑色", "黑色", "黑"] },
  { color: "紅色", aliases: ["酒紅色", "紅色", "紅"] },
  { color: "白色", aliases: ["白色", "白"] },
  { color: "藍色", aliases: ["青藍色", "藍色", "藍"] },
  { color: "膚色", aliases: ["皮膚色", "膚色", "裸色", "自然色", "皮膚", "膚", "裸", "自然"] }
];

const PRODUCT_SUFFIX_RE = /\d{3}[._-]?\d{2}$/g;
const EXT_RE = /\.[a-z0-9]+$/i;
const TRYON_SUFFIX_RE = /\(實際穿\)/g;
const COLOR_ALIAS_RE = new RegExp(`(${COLOR_RULES.flatMap((rule) => rule.aliases).join("|")})`, "g");

export function normalizeProductKey(name) {
  return String(name || "")
    .replace(EXT_RE, "")
    .replace(TRYON_SUFFIX_RE, "")
    .replace(PRODUCT_SUFFIX_RE, "")
    .replace(COLOR_ALIAS_RE, "")
    .replace(/\s+/g, "")
    .trim();
}

export function inferColor(name) {
  const text = String(name || "");
  for (const rule of COLOR_RULES) {
    if (rule.aliases.some((alias) => text.includes(alias))) {
      return rule.color;
    }
  }
  return "未標示";
}

export function inferColorToken(name) {
  const color = inferColor(name);
  const rule = COLOR_RULES.find((item) => item.color === color);
  return rule ? rule.aliases[rule.aliases.length - 1] : "";
}

export function filterSameSeries(items, target) {
  if (!target) return items;
  const targetKey = normalizeProductKey(target.fileName || target.name);
  return items.filter((item) => normalizeProductKey(item.fileName || item.name) === targetKey);
}

export function filterSameSeriesWithColor(items, target) {
  const sameSeries = filterSameSeries(items, target);
  if (!target || !sameSeries.length) return sameSeries;
  const sameColor = sameSeries.filter((item) => inferColor(item.fileName || item.name) === target.color);
  return sameColor;
}
