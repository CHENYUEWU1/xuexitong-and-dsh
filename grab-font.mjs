import { attach } from "./lib/browser.mjs";
import { listFrames, evalInFrame } from "./lib/frames.mjs";
import { writeFileSync } from "node:fs";

const c = await attach();
const fr = await listFrames(c.send);
let qf = null;
for (const f of fr) {
  if (/doHomeWorkNew/.test(f.url)) { qf = f; break; }
}
if (!qf) { console.log("无作答页"); c.close(); process.exit(1); }

// 1. 提取字体 base64
const b64 = await evalInFrame(c.send, qf.id, `(() => {
  const styles = [...document.querySelectorAll('style')].map(x => x.textContent || '').join('');
  const m = styles.match(/base64,([A-Za-z0-9+/=]{500,})/);
  return m ? m[1] : null;
})()`).catch(() => null);

if (!b64) { console.log("没提取到字体"); c.close(); process.exit(1); }
console.log("字体 base64 长度:", b64.length);
writeFileSync("font-new.b64", b64, "utf8");

// 2. 同时提取所有题目原始文本
const texts = await evalInFrame(c.send, qf.id, `(() => {
  const nodes = [...document.querySelectorAll('.questionLi, .singleQuesId, .TiMu')];
  const seen = new Set(); const uniq = [];
  for (const n of nodes) {
    const s = n.querySelector('.mark_name') || n.querySelector('.Zy_TItle .qtContent') || n.querySelector('h3') || n;
    const k = (s.innerText || '').trim().slice(0, 80);
    if (!k || seen.has(k)) continue;
    seen.add(k); uniq.push(n);
  }
  return uniq.map((q, i) => {
    const s = q.querySelector('.mark_name') || q.querySelector('.Zy_TItle .qtContent') || q.querySelector('h3') || q;
    const stem = (s.innerText || '').trim().replace(/\\s+/g, ' ');
    const lis = [...q.querySelectorAll('ul.Zy_ulTop li')];
    const opts = lis.map(li => {
      const sp = li.querySelector('.num_option_dx, .num_option');
      const tEl = li.querySelector('a.after') || li.querySelector('.answer_p') || li.querySelector('a');
      return { k: sp ? (sp.getAttribute('data') || '') : '', text: (tEl ? tEl.innerText : '').trim().replace(/\\s+/g, ' ') };
    });
    return { i: i + 1, stem, opts, isMulti: /【多选|多选题/.test(stem) };
  });
})()`).catch(() => null);

console.log("题目数:", (texts || []).length);
writeFileSync("quiz-raw.json", JSON.stringify(texts, null, 1), "utf8");
console.log("已存 quiz-raw.json");
if (texts && texts[0]) {
  console.log("题1 原始:", texts[0].stem.slice(0, 60));
  console.log("题1 选项:", (texts[0].opts || []).map(o => o.k + ':' + o.text.slice(0, 8)).join(' | '));
}
c.close();
