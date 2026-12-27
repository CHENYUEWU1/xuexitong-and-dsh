// 运行日志：run-log.jsonl（事件流） + issues.jsonl（报错，专门给排查/修脚本用）
// 每条 issue 含 stage / code / message / stack / 上下文（课程、章节、题目帧地址等）。
import { appendFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export const RUNLOG = process.env.CX_RUNLOG || "run-log.jsonl";
export const ISSUELOG = process.env.CX_ISSUELOG || "issues.jsonl";
const ART_DIR = process.env.CX_ERR_ARTIFACTS || "err-artifacts";

function writeLine(file, rec) {
  try { appendFileSync(file, JSON.stringify(rec) + "\n"); } catch {}
}

export function logEvent(type, fields = {}) {
  const rec = { t: new Date().toISOString(), type, ...fields };
  writeLine(RUNLOG, rec);
  return rec;
}

export function logIssue(stage, err, ctx = {}) {
  const raw = err && err.message ? err.message : String(err || "unknown");
  const code = (String(raw).match(/^[A-Z][A-Z0-9_]+/) || [""])[0];
  const rec = {
    t: new Date().toISOString(), type: "issue", stage,
    code, message: String(raw).slice(0, 600),
    stack: String((err && err.stack) || "").split("\n").slice(0, 5).join("\n"),
    ...ctx,
  };
  writeLine(ISSUELOG, rec);
  writeLine(RUNLOG, rec);
  console.error(`[ISSUE] ${stage} ${code} ${rec.message.slice(0, 180)}`);
  return rec;
}

export function saveArtifact(name, content) {
  try {
    mkdirSync(ART_DIR, { recursive: true });
    const p = path.join(ART_DIR, String(name).replace(/[^\w.\-]/g, "_"));
    writeFileSync(p, content);
    return p;
  } catch { return ""; }
}
