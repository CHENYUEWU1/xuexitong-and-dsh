import "./loadenv.mjs";
import { readFileSync, writeFileSync } from "node:fs";
const courses = JSON.parse(readFileSync("courses.json", "utf8"));
const PORT = process.env.CX_CDP_PORT || 9333;
let list;
try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); }
catch { throw new Error(`BROWSER_NOT_RUNNING: 浏览器调试端口 ${PORT} 未就绪。请先在控制台点「打开浏览器 / 登录」，或运行 start-panel.bat 并登录学习通`); }
const page = list.find(p => p.type === "page" && /chaoxing\.com/.test(p.url)) || list.find(p => p.type === "page");
if (!page) throw new Error("no page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; const t = setTimeout(() => rej(new Error("timeout " + method)), 30000); pend.set(i, m => { clearTimeout(t); m.error ? rej(new Error(method + " " + JSON.stringify(m.error))) : res(m.result); }); ws.send(JSON.stringify({ id: i, method, params })); });

// 统计页默认只渲染第 1 页（16 条），DOM 翻页/筛选在后台标签页还容易被节流；
// 所以直接从 CDP 取浏览器 cookie，在 Node 侧调它自己的数据接口（pageSize 上限 50），翻完 totalPage 拿全。
const { cookies } = await send("Network.getAllCookies");
const cookieHeader = cookies.filter(c => /chaoxing\.com$/.test(c.domain.replace(/^\./, ""))).map(c => c.name + "=" + c.value).join("; ");
if (!cookieHeader) throw new Error("NO_CHAOXING_COOKIES: 浏览器里还没有学习通登录态。请在控制台点「打开浏览器 / 登录」，登录学习通后再扫描");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const out = [];
for (const [idx, c] of courses.entries()) {
  try {
    const u = new URL(c.href);
    const cid = u.searchParams.get("courseid"), clz = u.searchParams.get("clazzid"), cpi = u.searchParams.get("cpi");
    const q = `courseid=${cid}&clazzid=${clz}&cpi=${cpi}`;
    const rows = [];
    const seen = new Set();
    let totalPage = 1, totalResult = 0;
    for (let p = 1; p <= totalPage; p++) {
      const api = `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/tests/data?${q}&ut=s&pEnc=&page=${p}&pageSize=50&status=0`;
      const r = await fetch(api, { headers: { Cookie: cookieHeader, "User-Agent": UA, Accept: "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest", Referer: `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/index?${q}` } });
      const txt = await r.text();
      if (/passport2|用户登录|请登录/i.test(txt.slice(0, 400)) && !txt.trim().startsWith("{")) throw new Error("ANTISPIDER_OR_LOGIN（接口要求重新登录）");
      let j; try { j = JSON.parse(txt); } catch {
        if (r.status === 403 || /长时间没有操作|没有此页面访问权限/.test(txt)) throw new Error("LOGIN_EXPIRED: 学习通登录已过期或需重新进入课程（HTTP " + r.status + "）。请在浏览器窗口重新登录学习通后再试");
        throw new Error("API 非 JSON (HTTP " + r.status + "): " + txt.slice(0, 80));
      }
      if (j.status === false || (j.msg && /登录|频繁/.test(j.msg))) throw new Error("FINISH_OR_LIMIT: " + String(j.msg || "").slice(0, 60));
      const d = j.data || {};
      const pi = d.pageInfo || {};
      if (p === 1) { totalPage = pi.totalPage || 1; totalResult = pi.totalResult || 0; }
      for (const it of (d.results || [])) {
        if (!it || it.title == null) continue; // 章节根节点（name/identif=1）跳过
        const name = String(it.title || "").trim();
        const chapterId = String(it.chapterId || "");
        const k = name + "|" + chapterId;
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push({
          name,
          chapter: String(it.chapterName || "").trim(),
          score: it.fullScore != null ? String(it.fullScore) : "",
          status: String(it.statusStr || "") + (it.scoreStr ? "分数： " + it.scoreStr : ""),
          chapterId,
          workId: String(it.workId || ""),
          questionNum: it.questionNum != null ? Number(it.questionNum) : null,
          redoUnSubmit: it.redoUnSubmit === true,
          allowScore: it.allowScore,
        });
      }
    }
    out.push({ idx, course: (c.t || "").slice(0, 50), cid, clz, cpi, title: "统计-章节测验", head: `共${totalResult}个章节测验`, rows });
    writeFileSync("quiz-catalog.json", JSON.stringify(out, null, 1));
    console.log(`[${idx}] ${(c.t || "").slice(0, 26)} -> ${rows.length} quizzes (API total ${totalResult})`);
    for (const x of rows) console.log(`    ${x.name} | ${x.status} | ch=${x.chapterId}`);
  } catch (e) { console.log(`[${idx}] ERROR ${e.message}`); }
}
console.log("DONE");
ws.close();
