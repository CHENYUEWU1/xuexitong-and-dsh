// 用 font-map-v3.json 解密题目文本
import { readFileSync } from "node:fs";

const MAP = JSON.parse(readFileSync("font-map-v3.json", "utf8"));
const table = {};
for (const [cp, v] of Object.entries(MAP)) {
  if (v && v.char) table[Number(cp)] = v.char;
}

export function decode(text) {
  if (!text) return "";
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    out += Object.prototype.hasOwnProperty.call(table, cp) ? table[cp] : ch;
  }
  return out;
}
