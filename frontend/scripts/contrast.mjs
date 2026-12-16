// WCAG contrast of the theme's text colours on the backgrounds they sit on
// (src/tokens.css), for both themes. Exit 1 when a pair is under its target.
// Run: node scripts/contrast.mjs
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");

function block(selector) {
  const vars = {};
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!m[1].split(",").map((s) => s.trim()).includes(selector)) continue;
    for (const d of m[2].matchAll(/--axor-([\w-]+):\s*([^;]+);/g)) vars[d[1]] = d[2].trim();
  }
  return vars;
}

function rgb(v, under) {
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
  const a = v.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/);
  if (a && under) return [1, 2, 3].map((i, k) => Math.round(+a[i] * +a[4] + under[k] * (1 - +a[4])));
  throw new Error(`cannot read colour ${v}`);
}

const lum = (c) => {
  const [r, g, b] = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const PAIRS = [
  ["ink", "canvas"], ["muted", "canvas"], ["subtle", "canvas"], ["ink", "surface"], ["muted", "surface"],
  ["subtle", "surface"], ["on-primary", "primary"], ["ink", "selection"], ["success", "success-bg"],
  ["warning", "warning-bg"], ["danger", "danger-bg"], ["info", "info-bg"], ["terminal-ink", "terminal"],
  ["success", "surface"], ["warning", "surface"], ["danger", "surface"], ["info", "surface"], ["violet", "surface"],
  ["sev-fabricated", "surface"], ["sev-policy", "surface"], ["sev-omission", "surface"], ["sev-consistent", "surface"],
  ["sev-omission", "canvas"], ["focus", "canvas", 3],
];

const base = block(":root");
let failed = 0;
for (const [theme, sel] of [["light", '[data-theme="light"]'], ["dark", '[data-theme="dark"]']]) {
  const t = { ...base, ...block(sel) };
  for (const [fg, bg, target = 4.5] of PAIRS) {
    const under = rgb(t.surface);
    const r = ratio(rgb(t[fg], under), rgb(t[bg], under));
    const ok = r >= target;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${theme.padEnd(5)} ${fg.padEnd(15)} on ${bg.padEnd(11)} ${r.toFixed(2)}:1 (≥ ${target})`);
  }
}
process.exit(failed ? 1 : 0);
