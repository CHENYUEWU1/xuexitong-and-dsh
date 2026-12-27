// 读题（自动解密）→ 输出 JSON，供 AI 作答
import { attach } from "./lib/browser.mjs";
import { listFrames, evalInFrame } from "./lib/frames.mjs";
import { decode } from "./decode.mjs";
import { writeFileSync } from "node:fs";

const c = await attach();
const fr = await listFrames(c.send);
let qf = null;
for (const f of fr) { if (/doHomeWorkNew/.test(f.url)) { qf = f; break; } }
if (!qf) { console.log("无作答页"); c.close(); process.exit(1); }

const raw = await evalInFrame(c.send, qf.id, `(() => {
  const nodes = [...document.querySelectorAll('.questionLi, .singleQuesId, .TiMu')];
  const seen = new Set(); const uniq = [];
  for (const n of nodes) {
    const s = n.querySelector('.mark_name') || n.querySelector('.Zy_TItle .qtContent') || n.querySelector('h3') || n;
    const k = (s.innerText||'').trim().slice(0,80);
    if (!k || seen.has(k)) continue;
    seen.add(k); uniq.push(n);
  }
  return uniq.map((q,i) => {
    const s = q.querySelector('.mark_name') || q.querySelector('.Zy_TItle .qtContent') || q.querySelector('h3') || q;
    const stem = (s.innerText||'').trim().replace(/\\s+/g,' ');
    const opts = [...q.querySelectorAll('ul.Zy_ulTop li')].map(li => {
      const sp = li.querySelector('.num_option_dx, .num_option');
      const t = li.querySelector('a.after') || li.querySelector('.answer_p') || li.querySelector('a');
      const on = /check_answer/.test(sp ? sp.className : '');
      return { k: sp ? sp.getAttribute('data') : '', text: (t?t.innerText:'').trim().replace(/\\s+/g,' '), on };
    });
    const picked = opts.filter(o=>o.on).map(o=>o.k).join('');
    // 填空/简答
    let filled = '';
    for (const f of q.querySelectorAll('iframe')) {
      try {
        const d = f.contentDocument;
        if (d && d.body) {
          const t = (d.body.innerText||'').trim();
          if (t.length > 0) filled = t;
        }
      } catch(e) {}
    }
    return { i: i+1, stem, opts, picked, filled };
  });
})()`).catch(() => []);

const out = raw.map(q => ({
  i: q.i,
  stem: decode(q.stem),
  opts: q.opts.map(o => ({ k: o.k, text: decode(o.text) })),
  picked: q.picked,
  filled: decode(q.filled).slice(0, 40),
}));

writeFileSync("quiz-decoded.json", JSON.stringify(out, null, 1), "utf8");
console.log("题目数:", out.length);
console.log("已存 quiz-decoded.json");
for (const q of out.slice(0, 3)) {
  console.log(`
题${q.i} [当前:${q.picked || q.filled || '空'}]`);
  console.log("  " + q.stem.slice(0, 70));
  for (const o of q.opts) console.log("    " + o.k + ". " + o.text.slice(0, 40));
}
c.close();
