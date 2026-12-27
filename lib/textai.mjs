import "../loadenv.mjs";
import { appendFileSync } from "node:fs";
const KEY = process.env.DEEPSEEK_API_KEY || "";
const URL = "https://api.deepseek.com/v1/chat/completions";
const MODEL = process.env.CX_AI_MODEL || "deepseek-flash";

export async function askText(stem, kind, nBlanks = 1) {
  if (!KEY) return null;
  const sys = "你是严谨的中国高校课程助教，按教材标准表述作答。只输出要求的格式，不要解释。";
  const user = kind === "fill"
    ? `题目：${stem}\n\n这是填空题，共 ${nBlanks} 个空。请按顺序给出每个空的答案（简短术语/关键词，不要序号，不要解释）。严格输出 JSON 数组，例如 ["答案1","答案2"]，元素个数必须等于 ${nBlanks}。`
    : `题目：${stem}\n\n这是简答题，请用 2-3 句简洁作答，直接给答案，不要解释过程，不要输出 JSON。`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + KEY },
        body: JSON.stringify({ model: MODEL, messages: [{ role: "system", content: sys }, { role: "user", content: user }], temperature: 0, max_tokens: kind === "fill" ? 200 : 300, thinking: { type: "disabled" } }),
        signal: AbortSignal.timeout(40000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      try {
        if (j.usage) appendFileSync("ai-usage.jsonl", JSON.stringify({
          t: new Date().toISOString(), model: j.model || MODEL, kind: kind + "-text",
          prompt: j.usage.prompt_tokens, cached: j.usage.prompt_cache_hit_tokens ?? j.usage.prompt_tokens_details?.cached_tokens ?? 0,
          miss: j.usage.prompt_cache_miss_tokens ?? null, out: j.usage.completion_tokens,
          reasoning: j.usage.completion_tokens_details?.reasoning_tokens ?? 0,
        }) + "\n");
      } catch {}
      const txt = (j.choices?.[0]?.message?.content || "").trim();
      if (!txt) continue;
      if (kind === "fill") {
        let arr = null;
        const m = txt.match(/\[[\s\S]*\]/);
        if (m) { try { arr = JSON.parse(m[0]); } catch {} }
        if (!Array.isArray(arr)) {
          arr = txt.split(/\n|\|/).map(x => x.replace(/^\s*["'\d.、\-\s]+/, "").replace(/["']\s*$/, "").trim()).filter(Boolean);
        }
        if (!Array.isArray(arr)) continue;
        arr = arr.map(x => String(x == null ? "" : x).trim());
        while (arr.length < nBlanks) arr.push("");
        arr = arr.slice(0, nBlanks);
        if (arr.some(x => !x)) continue;
        return arr;
      }
      return txt.replace(/\s*\n\s*/g, " ").slice(0, 300);
    } catch (e) { /* retry */ }
  }
  return null;
}
