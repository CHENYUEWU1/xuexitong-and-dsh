import "./loadenv.mjs";
import { writeFileSync } from "node:fs";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fs = await import("node:fs");
const courses = JSON.parse(fs.readFileSync("courses.json", "utf8"));
const PORT = process.env.CX_CDP_PORT || 9333;
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(p => p.type === "page" && /interaction/.test(p.url)) || list.find(p => p.type === "page" && /chaoxing\.com/.test(p.url));
if (!page) throw new Error("no page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; const t = setTimeout(() => rej(new Error("timeout " + method)), 30000); pend.set(i, m => { clearTimeout(t); m.error ? rej(new Error(method + " " + JSON.stringify(m.error))) : res(m.result); }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Page.enable"); await send("Runtime.enable");

// 统计页默认按“已完成”过滤且只显示第 1 页；必须切到“全部”并翻完所有页，否则会漏掉大量未做测验。
const READ_ROWS = `(() => {
  const rows = [...document.querySelectorAll("tr")].map(tr => {
    const a = tr.querySelector("a[onclick*=toMoocChapter]");
    if (!a) return null;
    const m = /toMoocChapter\\((\\d+)\\)/.exec(a.getAttribute("onclick") || "");
    const tds = [...tr.querySelectorAll("td")].map(td => (td.innerText || "").replace(/\\s+/g, " ").trim());
    return { name: tds[0] || "", chapter: tds[1] || "", score: tds[2] || "", status: tds[4] || "", chapterId: m ? m[1] : "" };
  }).filter(Boolean);
  const pager = [...document.querySelectorAll("#timePage li")].map(li => (li.innerText || "").trim()).filter(Boolean).map(Number).filter(n => Number.isFinite(n) && n > 0);
  return { rows, pager, head: (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 180), title: document.title };
})()`;

const out = [];
for (const [idx, c] of courses.entries()) {
  try {
    const u = new URL(c.href);
    const cid = u.searchParams.get("courseid"), clz = u.searchParams.get("clazzid"), cpi = u.searchParams.get("cpi");
    const statUrl = `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/index?courseid=${cid}&clazzid=${clz}&cpi=${cpi}`;
    await send("Page.navigate", { url: statUrl });
    await sleep(4500 + Math.random() * 1500);
    // 切到“全部”过滤
    await send("Runtime.evaluate", { expression: `(() => { const li = [...document.querySelectorAll("li")].find(x => /^全部$/.test([...x.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim())); if (li && !li.classList.contains("active")) li.click(); return !!li; })()` });
    await sleep(1500);
    let r = await send("Runtime.evaluate", { expression: READ_ROWS, returnByValue: true });
    const base = r.result.value;
    const total = Math.max(1, ...(base.pager.length ? base.pager : [1]));
    const rows = [];
    const seen = new Set();
    const push = rs => { for (const x of rs) { const k = x.name + "|" + x.chapterId; if (!seen.has(k)) { seen.add(k); rows.push(x); } } };
    push(base.rows);
    for (let p = 2; p <= total; p++) {
      const clicked = await send("Runtime.evaluate", { expression: `(() => { const li = [...document.querySelectorAll("#timePage li")].find(x => (x.innerText || "").trim() === "${p}"); if (!li) return 0; li.click(); return 1; })()`, returnByValue: true });
      if (!clicked.result.value) break;
      await sleep(2200 + Math.random() * 600);
      r = await send("Runtime.evaluate", { expression: READ_ROWS, returnByValue: true });
      push(r.result.value.rows);
    }
    out.push({ idx, course: (c.t || "").slice(0, 50), cid, clz, cpi, title: base.title, head: base.head, rows });
    writeFileSync("quiz-catalog.json", JSON.stringify(out, null, 1));
    console.log(`[${idx}] ${(c.t || "").slice(0, 26)} -> ${rows.length} quizzes (总数 ${total} 页)`);
    for (const q of rows) console.log(`    ${q.name} | ${q.status} | ch=${q.chapterId}`);
  } catch (e) { console.log(`[${idx}] ERROR ${e.message}`); }
  await sleep(1000 + Math.random() * 1000);
}
console.log("DONE");
ws.close();
