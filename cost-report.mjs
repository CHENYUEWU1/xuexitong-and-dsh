#!/usr/bin/env node
// 读取 ai-usage.jsonl，汇总 token 并按 DeepSeek 官方价目估算花费（单位：元）
import { readFileSync, existsSync } from "node:fs";

const FILE = process.env.CX_USAGE_FILE || "ai-usage.jsonl";
if (!existsSync(FILE)) {
  console.log("没有 " + FILE + "（还没有产生用量记录）");
  process.exit(0);
}

// 官方价目（USD / 1M tokens，2026-12 抓取）：[低峰, 高峰]
// 高峰：UTC 01:00-04:00、06:00-10:00，周一至周五（中国法定节假日按低峰；这里未做节假日表）
const PRICES = {
  "deepseek-flash": { hit: [0.003, 0.006], miss: [0.15, 0.3], out: [0.6, 1.2] },
  "deepseek-v4-pro": { hit: [0.022, 0.044], miss: [0.66, 1.32], out: [1.98, 3.96] },
};
const RATE = Number(process.env.USD_CNY || 7.1);

function isPeak(d) {
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}
function priceOf(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("v4-pro")) return PRICES["deepseek-v4-pro"];
  return PRICES["deepseek-flash"];
}

const total = { calls: 0, prompt: 0, cached: 0, out: 0, reasoning: 0, usd: 0 };
const byModel = {};

for (const line of readFileSync(FILE, "utf8").split(/\r?\n/)) {
  if (!line.trim()) continue;
  let j; try { j = JSON.parse(line); } catch { continue; }
  if (!j || !j.prompt) continue;
  const p = priceOf(j.model);
  const peak = isPeak(new Date(j.t)) ? 1 : 0;
  const cached = Math.min(j.prompt, j.cached || 0);
  const miss = j.miss != null ? j.miss : j.prompt - cached;
  const out = j.out || 0;
  const usd = (cached * p.hit[peak] + miss * p.miss[peak] + out * p.out[peak]) / 1e6;
  const k = String(j.model || "unknown");
  byModel[k] = byModel[k] || { calls: 0, prompt: 0, cached: 0, out: 0, usd: 0 };
  const b = byModel[k];
  b.calls++; b.prompt += j.prompt; b.cached += cached; b.out += out; b.usd += usd;
  total.calls++; total.prompt += j.prompt; total.cached += cached; total.out += out;
  total.reasoning += j.reasoning || 0; total.usd += usd;
}

console.log("模型                 调用   输入tokens  缓存命中   输出tokens   估算(¥)");
for (const [m, b] of Object.entries(byModel).sort((a, c) => c[1].usd - a[1].usd)) {
  console.log(`${m.padEnd(18)} ${String(b.calls).padStart(5)} ${String(b.prompt).padStart(11)} ${String(b.cached).padStart(10)} ${String(b.out).padStart(11)}   ${(b.usd * RATE).toFixed(4)}`);
}
console.log("-------------------------------------------------------------");
console.log(`合计 ${total.calls} 次调用 | 输入 ${total.prompt}（缓存命中 ${total.cached}）| 输出 ${total.out}（推理 ${total.reasoning}）`);
console.log(`估算花费：$${total.usd.toFixed(5)} ≈ ¥${(total.usd * RATE).toFixed(4)}（汇率 ${RATE}，高峰/低峰按官方时段逐条判断）`);
