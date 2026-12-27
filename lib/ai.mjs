/**
 * 答案来源链：本地题库 → DeepSeek（三票自洽 + 置信度）
 * 题库：http://127.0.0.1:8001/api/search
 * AI ：https://api.deepseek.com/v1/chat/completions
 */
import "../loadenv.mjs";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const BANK_API = process.env.CX_API || "http://127.0.0.1:8001/api/search";
const BANK_KEY = process.env.CX_API_KEY || "cx_local_2026";
const AI_KEY = process.env.DEEPSEEK_API_KEY || "";
const AI_URL = "https://api.deepseek.com/v1/chat/completions";
const AI_MODEL = process.env.CX_AI_MODEL || "deepseek-flash";
// 省钱的答案缓存：同一题干+选项不重复调 API（只缓存一致通过的答案）
const CACHE_FILE = "ai-cache.json";
let _cache = null;
function loadCache() { if (_cache) return _cache; try { _cache = JSON.parse(readFileSync(CACHE_FILE, "utf8")); } catch { _cache = {}; } return _cache; }
function saveCache() { try { writeFileSync(CACHE_FILE, JSON.stringify(_cache)); } catch {} }
function logUsage(model, kind, u) {
  if (!u) return;
  try {
    appendFileSync("ai-usage.jsonl", JSON.stringify({
      t: new Date().toISOString(), model: model || AI_MODEL, kind,
      prompt: u.prompt_tokens, cached: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0,
      miss: u.prompt_cache_miss_tokens ?? null, out: u.completion_tokens,
      reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
    }) + "\n");
  } catch {}
}

/** 查本地题库，命中返回答案 */
export async function askBank(stem, type, options) {
  try {
    const r = await fetch(BANK_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: stem, type: String(type), options, key: BANK_KEY }),
    });
    const j = await r.json();
    return j.code === -1 && j.data?.answer ? String(j.data.answer) : null;
  } catch {
    return null;
  }
}

// 课程无关的严格答题提示：不预设"多选=全选"，判断题必须给出立场
const SYSTEM = [
  "你是严谨的高校网课助教，按学科常识与教材标准表述作答。",
  "必须遵守：",
  "1. 题干和选项可能有错别字或OCR噪声（如“枧频”=视频、“辩论”=辩证），先按语义还原再判断。",
  "2. 多选题只勾选【确定正确】的项；不确定的项一律不勾。绝对化、扩大化、张冠李戴、概念偷换的表述通常是错项。",
  "3. 多选题不要因为“看起来全对”就全选，也不要故意漏选；必须逐项给出判定理由。",
  "4. 判断题：判断题干陈述是否与本课程材料的通行表述一致。【不要仅因句子带绝对化措辞（都、必然、完全、比其他…都更）就判错】——这类句子常直接摘自课程材料或学者原话，属于正确表述。只有当题干与定义、事实明显矛盾（概念张冠李戴、因果颠倒、范围错置）时才判“错”。",
  "5. 单选：只选一个最符合教材表述的选项。",
  "6. 输出必须是严格 JSON，不要代码块、不要多余文字。",
].join("\n");

function buildPrompt(stem, options, kind) {
  const optLines = options.map((o, i) => {
    const k = o.k || String.fromCharCode(65 + i);
    return `${k}. ${o.text}`;
  }).join("\n");
  const rule = kind === "multi"
    ? "多选：answer 为所有正确项字母（按字母序连写）；逐项判定。"
    : kind === "judge"
      ? "判断：A=对，B=错，answer 只能是 A 或 B。"
      : kind === "sort"
        ? "排序：answer 为正确顺序的字母序列（按顺序连写，不要分隔符，如 CADB）；不要按字母表顺序排。"
        : kind === "match"
          ? "连线：answer 为按第一组数据顺序排列的对应第二组字母（按顺序连写，如 AB）；不要按字母表顺序排。"
          : "单选：answer 只能是单个字母。";
  const kindName = { multi: "多选题", judge: "判断题", sort: "排序题", match: "连线题", fill: "填空题", short: "简答题" }[kind] || "单选题";
  return [
    `题型：${kindName}`,
    `题干：${stem}`,
    "选项：",
    optLines,
    "",
    rule,
    '输出格式：{"answer":"A","confidence":0-100,"reason":"不超过30字"}',
  ].join("\n");
}

function parseJson(txt, kind) {
  try {
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const ordered = kind === "sort" || kind === "match";
    let a = String(j.answer || "").toUpperCase().replace(ordered ? /[^A-Z]/g : /[^A-E]/g, "");
    if (ordered) { const seen = new Set(); a = [...a].filter(c => !seen.has(c) && seen.add(c)).join(""); }
    else a = [...new Set(a.split(""))].sort().join("");
    return a ? { answer: a, confidence: Number(j.confidence) || 0, reason: String(j.reason || "").slice(0, 60) } : null;
  } catch { return null; }
}

/** 调一次 DeepSeek，返回 {answer, confidence, reason} */
export async function askAI(stem, options, kind, temperature = 0) {
  if (!AI_KEY) return null;
  try {
    const r = await fetch(AI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + AI_KEY },
      body: JSON.stringify({
        model: AI_MODEL,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: buildPrompt(stem, options, kind) },
        ],
        temperature,
        max_tokens: 220,
        // 必须显式关闭思考模式：deepseek-flash 默认会先输出推理 token，按输出价计费
        thinking: { type: "disabled" },
      }),
    });
    if (!r.ok) return { err: "HTTP " + r.status };
    const j = await r.json();
    logUsage(j.model, kind, j.usage);
    const txt = (j.choices?.[0]?.message?.content || "").trim();
    return parseJson(txt, kind) || { err: "解析失败: " + txt.slice(0, 60) };
  } catch (e) {
    return { err: e.message.slice(0, 120) };
  }
}

/** 综合：题库优先；否则三票自洽。返回 {answer, from, conf, reason, votes} */
export async function solve(stem, options, isMulti, kind) {
  const k = kind || (isMulti ? "multi" : "single");
  const bank = await askBank(stem, isMulti ? 1 : 0, options.map((o) => o.text));
  if (bank) return { answer: bank.replace(/[^A-Za-z]/g, "").toUpperCase(), from: "题库", conf: 100 };

  const ckey = createHash("sha1").update(k + "\n" + stem + "\n" + options.map((o) => (o.k || "") + "." + o.text).join("\n")).digest("hex");
  const cache = loadCache();
  if (cache[ckey]) return { answer: cache[ckey].answer, from: "cache", conf: cache[ckey].conf, votes: ["cache"] };

  const VOTES = Number(process.env.CX_AI_VOTES || 3);
  const votes = [];
  for (let i = 0; i < VOTES; i++) {
    const r = await askAI(stem, options, k, i === 0 ? 0 : 0.7);
    if (r && r.answer) votes.push(r);
    else if (r && r.err) votes.push({ err: r.err });
    // 3票模式：前两票一致时提前结束，兼顾准确率与速度
    const okNow = votes.filter(v => v.answer);
    if (VOTES === 3 && i === 1 && okNow.length === 2 && okNow[0].answer === okNow[1].answer) break;
  }
  const ok = votes.filter((v) => v.answer);
  if (!ok.length) return { answer: null, from: "未解出", conf: 0, votes };

  // 计票
  const tally = new Map();
  for (const v of ok) tally.set(v.answer, (tally.get(v.answer) || 0) + 1);
  const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1]);
  const [best, bestN] = ranked[0];
  const unanimous = VOTES === 1 ? true : (bestN === ok.length && ok.length >= 2);
  const avgConf = Math.round(ok.filter((v) => v.answer === best).reduce((s, v) => s + v.confidence, 0) / bestN);
  // 一致性折算置信度
  const conf = unanimous ? Math.max(avgConf, 70) : Math.min(avgConf, 55);
  if (unanimous) { cache[ckey] = { answer: best, conf }; saveCache(); }
  return {
    answer: best,
    from: `AI(${AI_MODEL})${unanimous ? "·一致" : "·分歧"}`,
    conf,
    reason: (ok.find((v) => v.answer === best) || {}).reason || "",
    votes: ranked.map(([a, n]) => a + "×" + n),
  };
}
