import { attachTo, humanClick } from "./lib/browser.mjs";
import { runOneQuiz } from "./quiz-one.mjs";
import { readFileSync, existsSync, appendFileSync, writeFileSync } from "node:fs";
import { logEvent, logIssue } from "./lib/runlog.mjs";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const BASE = `http://127.0.0.1:${process.env.CX_CDP_PORT || 9333}`;
const catalog = JSON.parse(readFileSync("quiz-catalog.json", "utf8"));
logEvent("run_start", { courses: catalog.length });
const doneSet = new Set();
if (existsSync("done-log.jsonl")) {
  for (const line of readFileSync("done-log.jsonl", "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { const j = JSON.parse(line); if (j.chapterId && !j.error && j.submitted !== false) doneSet.add(String(j.chapterId)); } catch {}
  }
}
// 手工补录已完成

// 可选：只跑选中的课程（CX_ONLY_COURSES=课程序号,逗号分隔）或选中的题目（CX_ONLY_QUIZZES=chapterId,逗号分隔）
const onlyCourses = new Set(String(process.env.CX_ONLY_COURSES || "").split(",").map(s => s.trim()).filter(Boolean));
const onlyQuizzes = new Set(String(process.env.CX_ONLY_QUIZZES || "").split(",").map(s => s.trim()).filter(Boolean));
const hasFilter = onlyCourses.size > 0 || onlyQuizzes.size > 0;
if (hasFilter) { logEvent("run_filter", { courses: [...onlyCourses], quizzes: [...onlyQuizzes] }); console.log("FILTER courses=" + [...onlyCourses].join(",") + " quizzes=" + [...onlyQuizzes].join(",")); }

async function listPages() {
  let j;
  try { j = await (await fetch(BASE + "/json/list")).json(); }
  catch { throw new Error("BROWSER_NOT_RUNNING: 浏览器调试端口 " + BASE + " 未就绪。请先在控制台点「打开浏览器 / 登录」，或运行 start-panel.bat 并登录学习通"); }
  return j.filter(p => p.type === "page");
}
async function singlePageConn() {
  const ps = await listPages();
  if (!ps.length) throw new Error("NO_PAGE");
  const pg = ps.find(p => /studentstudy/.test(p.url)) || ps[0];
  return { pg, c: await attachTo(pg) };
}

let { pg, c } = await singlePageConn();

for (const course of catalog) {
  let todo = course.rows.filter(r => !/^已完成/.test(r.status) && !doneSet.has(String(r.chapterId)));
  if (hasFilter) {
    const cSel = onlyCourses.has(String(course.idx));
    todo = todo.filter(r => cSel || onlyQuizzes.has(String(r.chapterId)));
  }
  if (!todo.length) { console.log(`SKIP [${course.idx}] ${course.course.slice(0,20)} no unfinished`); continue; }
  console.log(`=== COURSE [${course.idx}] ${course.course.slice(0,30)} todo=${todo.length}`);
  let enc;
  try {
  // 获取该课程的 enc：打开统计页 → 点第一个查看 → 新标签带 enc
  const statUrl = `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/index?courseid=${course.cid}&clazzid=${course.clz}&cpi=${course.cpi}`;
  await c.send("Page.navigate", { url: statUrl });
  await sleep(6000 + rnd(0, 1500));
  const loc = await c.send("Runtime.evaluate", { expression: `location.href`, returnByValue: true }).then(r => r.result.value).catch(() => "");
  if (/antispider|passport2|login/i.test(String(loc))) throw new Error("ANTISPIDER_OR_LOGIN_STAT " + loc);
  // 找到第一个查看链接并滚到可见
  let obj = null;
  for (let i = 0; i < 3 && !obj; i++) {
    const r = await c.send("Runtime.evaluate", { expression: `(()=>{const a=document.querySelector('a[onclick*=toMoocChapter]');if(a)a.scrollIntoView({block:'center'});return a||null})()` });
    if (r.result.objectId) obj = r.result.objectId; else await sleep(1000);
  }
  if (!obj) throw new Error("NO_STAT_LINK course " + course.idx);
  await sleep(700);
  const r3 = await c.send("Runtime.evaluate", { expression: `document.querySelector('a[onclick*=toMoocChapter]')` });
  if (!r3.result.objectId) throw new Error("NO_STAT_LINK2");
  const q = (await c.send("DOM.getContentQuads", { objectId: r3.result.objectId })).quads[0];
  await humanClick(c.send, Math.round((Math.min(q[0], q[2], q[4], q[6]) + Math.max(q[0], q[2], q[4], q[6])) / 2 + rnd(-2, 2)), Math.round((Math.min(q[1], q[3], q[5], q[7]) + Math.max(q[1], q[3], q[5], q[7])) / 2 + rnd(-2, 2)));
  await sleep(5500 + rnd(0, 1200));
  const ps = await listPages();
  const newPg = ps.find(p => /studentstudy/.test(p.url) && p.id !== pg.id);
  if (!newPg) throw new Error("NO_NEW_STUDY_TAB course " + course.idx + " pages=" + ps.map(p => p.url.slice(0,40)).join(","));
  enc = new URL(newPg.url).searchParams.get("enc");
  console.log("  enc ok, closing old tab");
  try { await fetch(BASE + "/json/close/" + pg.id); } catch {}
  try { c.close(); } catch {}
  pg = newPg;
  c = await attachTo(pg);

  } catch (e) {
    if (/ANTISPIDER_OR_LOGIN/.test(e.message)) throw e;
    console.log("  COURSE_SKIP", e.message.slice(0, 200));
    logIssue("course", e, { courseIdx: course.idx, course: course.course.slice(0, 60) });
    try { c.close(); } catch {}
    const ps2 = await listPages();
    const next = ps2.find(p => /studentstudy/.test(p.url)) || ps2.find(p => /stat2-ans/.test(p.url)) || ps2[0];
    if (!next) throw e;
    pg = next;
    c = await attachTo(pg);
    continue;
  }

  // 逐个未完成测验
  for (const qz of todo) {
    console.log(`-- quiz ${qz.chapterId} ${qz.name} (${qz.status}) @${new Date().toLocaleTimeString()}`);
    try {
      const res = await runOneQuiz({ chapterId: String(qz.chapterId), courseId: course.cid, clazzid: course.clz, cpi: course.cpi, enc });
      console.log(`   => score=${res.score}`);
      appendFileSync("done-log.jsonl", JSON.stringify({ chapterId: String(qz.chapterId), courseIdx: course.idx, name: qz.name, score: res.score, submitted: res.submitted !== false, time: new Date().toISOString() }) + "\n");
      if (res.submitted !== false) doneSet.add(String(qz.chapterId));
    } catch (e) {
      console.log("   ERROR", e.message.slice(0, 200));
      logIssue("auto-all", e, { courseIdx: course.idx, course: course.course.slice(0, 60), chapterId: String(qz.chapterId), name: qz.name });
      appendFileSync("done-log.jsonl", JSON.stringify({ chapterId: String(qz.chapterId), courseIdx: course.idx, name: qz.name, error: e.message.slice(0, 300), time: new Date().toISOString() }) + "\n");
      if (/ANTISPIDER_OR_LOGIN/.test(e.message)) throw e;
    }
    // 每个测验之间停顿
    await sleep(4000 + rnd(0, 4000));
  }
  console.log(`=== COURSE [${course.idx}] done`);
}
logEvent("run_end", {});
console.log("ALL_COURSES_DONE");
try { c.close(); } catch {}
