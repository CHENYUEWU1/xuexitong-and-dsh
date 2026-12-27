// 极简 .env 读取（避免引依赖）
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const p = join(here, ".env");
if (existsSync(p)) {
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
export const ENV = {
  aiKey: process.env.DEEPSEEK_API_KEY || "",
  api: process.env.CX_API || "",
  apiKey: process.env.CX_API_KEY || "",
  model: process.env.CX_AI_MODEL || "deepseek-chat",
  port: Number(process.env.CX_CDP_PORT || 9333),
};
