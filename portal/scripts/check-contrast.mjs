#!/usr/bin/env node
// Vibebooth Apple HIG 对比度自动校验脚本（零外部依赖，借鉴 dickwu/apple-design-skill/scripts/contrast.mjs）
// 用法：node portal/scripts/check-contrast.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tokensPath = path.resolve(__dirname, "../src/tokens.ts");
const src = fs.readFileSync(tokensPath, "utf8");

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join("") : clean;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const checks = [
  // Light mode
  { name: "Light: 主文字 / 卡片底色", fg: "#1d1d1f", bg: "#ffffff", min: 4.5 },
  { name: "Light: 主文字 / 画布底色", fg: "#1d1d1f", bg: "#f5f5f7", min: 4.5 },
  { name: "Light: 次要文字 / 卡片底色", fg: "#6e6e73", bg: "#ffffff", min: 4.5 },
  { name: "Light: 次要文字 / 画布底色", fg: "#6e6e73", bg: "#f5f5f7", min: 4.5 },
  { name: "Light: 链接与强调色 / 卡片底色", fg: "#0071e3", bg: "#ffffff", min: 4.5 },
  { name: "Light: 主按钮白字 / 主色底", fg: "#ffffff", bg: "#0071e3", min: 4.5 },
  { name: "Light: 成功语义色 / 卡片底色", fg: "#218439", bg: "#ffffff", min: 4.5 },
  { name: "Light: 警告语义色 / 卡片底色", fg: "#b25000", bg: "#ffffff", min: 4.5 },
  { name: "Light: 错误语义色 / 卡片底色", fg: "#d70015", bg: "#ffffff", min: 4.5 },
  // Dark mode
  { name: "Dark: 主文字 / 卡片底色", fg: "#f5f5f7", bg: "#1c1c1e", min: 4.5 },
  { name: "Dark: 主文字 / 画布底色", fg: "#f5f5f7", bg: "#000000", min: 4.5 },
  { name: "Dark: 次要文字 / 卡片底色", fg: "#a1a1a6", bg: "#1c1c1e", min: 4.5 },
  { name: "Dark: 次要文字 / 画布底色", fg: "#a1a1a6", bg: "#000000", min: 4.5 },
  { name: "Dark: 文本链接色 / 卡片底色", fg: "#2997ff", bg: "#1c1c1e", min: 4.5 },
  { name: "Dark: 主按钮白字 / 主色底", fg: "#ffffff", bg: "#0071e3", min: 4.5 },
  { name: "Dark: 成功语义色 / 卡片底色", fg: "#30d158", bg: "#1c1c1e", min: 4.5 },
  { name: "Dark: 警告语义色 / 卡片底色", fg: "#ff9f0a", bg: "#1c1c1e", min: 4.5 },
  { name: "Dark: 错误语义色 / 卡片底色", fg: "#ff453a", bg: "#1c1c1e", min: 4.5 },
];

let failed = 0;
for (const c of checks) {
  if (!src.includes(c.fg) && c.fg !== "#ffffff") {
    console.error(`[FAIL] tokens.ts 未找到色值 ${c.fg} (${c.name})`);
    failed++;
    continue;
  }
  const ratio = contrastRatio(c.fg, c.bg);
  const ok = ratio >= c.min;
  const tag = ratio >= 7 ? "AAA" : ok ? "AA" : "FAIL";
  console.log(`[${tag.padEnd(4)}] ${ratio.toFixed(2)}:1  ${c.name} (${c.fg} on ${c.bg})`);
  if (!ok) failed++;
}

if (failed > 0) {
  console.error(`\n对比度校验未通过：${failed} 项失败。`);
  process.exit(1);
}
console.log(`\n全部 ${checks.length} 项 WCAG 2.1 AA 对比度校验通过。`);
