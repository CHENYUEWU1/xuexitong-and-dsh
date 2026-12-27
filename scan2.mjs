import "./loadenv.mjs";
import { writeFileSync } from "node:fs";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fs = await import("node:fs");
const courses = JSON.parse(fs.readFileSync("courses.json", "utf8"));
const list = await (await fetch(`http://127.0.0.1:${process.env.CX_CDP_PORT || 9333}/json/list`)).json();
const page = list.find(p => p.type === "page" && /interaction/.test(p.url)) || list.find(p => p.type === "page" && /chaoxing\.com/.test(p.url));
if (!page) throw new Error("no page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; const t = setTimeout(() => rej(new Error("timeout " + method)), 30000); pend.set(i, m => { clearTimeout(t); m.error ? rej(new Error(method + " " + JSON.stringify(m.error))) : res(m.result); }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Page.enable"); await send("Runtime.enable");
const out = [];
for (const [idx, c] of courses.entries()) {
  try {
    const u = new URL(c.href);
    const cid = u.searchParams.get("courseid"), clz = u.searchParams.get("clazzid"), cpi = u.searchParams.get("cpi");
    const statUrl = `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/index?courseid=${cid}&clazzid=${clz}&cpi=${cpi}`;
    await send("Page.navigate", { url: statUrl });
    await sleep(4500 + Math.random() * 1500);
    const r = await send("Runtime.evaluate", { expression: `(() => {
      const rows = [...document.querySelectorAll("tr")].map(tr => {
        const a = tr.querySelector("a[onclick*=toMoocChapter]");
        if (!a) return null;
        const m = /toMoocChapter\\((\\d+)\\)/.exec(a.getAttribute("onclick") || "");
        const tds = [...tr.querySelectorAll("td")].map(td => (td.innerText || "").replace(/\\s+/g, " ").trim());
        return { name: tds[0] || "", chapter: tds[1] || "", score: tds[2] || "", status: tds[4] || "", chapterId: m ? m[1] : "" };
      }).filter(Boolean);
      const head = (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 180);
      return { rows, head, title: document.title };
    })()`, returnByValue: true });
    const val = r.result.value;
    out.push({ idx, course: (c.t || "").slice(0, 50), cid, clz, cpi, title: val.title, head: val.head, rows: val.rows });
    writeFileSync("quiz-catalog.json", JSON.stringify(out, null, 1));
    console.log(`[${idx}] ${(c.t || "").slice(0, 26)} -> ${val.rows.length} quizzes`);
    for (const q of val.rows) console.log(`    ${q.name} | ${q.status} | ch=${q.chapterId}`);
  } catch (e) { console.log(`[${idx}] ERROR ${e.message}`); }
  await sleep(1000 + Math.random() * 1000);
}
console.log("DONE");
ws.close();
