#!/usr/bin/env node
// 汇总 issues.jsonl（脚本报错）与 run-log.jsonl：按错误分组 + 最近报错，供据此修改脚本
import { readFileSync, existsSync } from "node:fs";

const ISSUE = process.env.CX_ISSUELOG || "issues.jsonl";
const RUN = process.env.CX_RUNLOG || "run-log.jsonl";
const showAll = process.argv.includes("--all");
const N = 10;

function lines(f) { return existsSync(f) ? readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean) : []; }
function parse(f) { const out = []; for (const l of lines(f)) { try { out.push(JSON.parse(l)); } catch {} } return out; }

const issues = parse(ISSUE);
const events = parse(RUN);

const counts = {};
for (const e of events) counts[e.type] = (counts[e.type] || 0) + 1;
console.log(`run-log.jsonl: ${events.length} 条事件  ${Object.entries(counts).map(([k, v]) => k + "=" + v).join(" ")}`);
console.log(`${ISSUE}: ${issues.length} 条报错`);

if (!issues.length) process.exit(0);

const groups = new Map();
for (const it of issues) {
  const key = `${it.stage || "?"} | ${it.code || ""} | ${String(it.message || "").replace(/\d{5,}/g, "#").slice(0, 80)}`;
  const g = groups.get(key) || { n: 0, chapterIds: new Set(), names: new Set() };
  g.n++;
  if (it.chapterId) g.chapterIds.add(String(it.chapterId));
  if (it.name) g.names.add(it.name);
  groups.set(key, g);
}
console.log("\n按类型分组（阶段 | 错误码 | 消息）:");
for (const [k, g] of [...groups.entries()].sort((a, b) => b[1].n - a[1].n)) {
  console.log(`  x${g.n}  ${k}`);
  console.log(`        章节: ${[...g.chapterIds].join(",") || "-"}  题名: ${[...g.names].join(" / ") || "-"}`);
}

const tail = showAll ? issues : issues.slice(-N);
console.log(`\n最近 ${tail.length} 条（--all 可看全部）:`);
for (const it of tail) {
  console.log(`- ${it.t} [${it.stage}] ${it.code || ""} ${String(it.message || "").slice(0, 160)}`);
  const ctx = ["course", "name", "chapterId", "quizUrl"].filter(k => it[k]).map(k => `${k}=${String(it[k]).slice(0, 80)}`).join("  ");
  if (ctx) console.log(`    ${ctx}`);
}
