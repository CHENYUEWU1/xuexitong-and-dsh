import { runOneQuiz } from "./quiz-one.mjs";
import { appendFileSync } from "node:fs";
const ids = JSON.parse(process.argv[2]);
const list = await (await fetch(`http://127.0.0.1:${process.env.CX_CDP_PORT || 9333}/json/list`)).json();
const pg = list.find(x => x.type === "page" && /studentstudy/.test(x.url));
if (!pg) throw new Error("no study page");
const u = new URL(pg.url);
const base = { courseId: u.searchParams.get("courseId"), clazzid: u.searchParams.get("clazzid"), cpi: u.searchParams.get("cpi"), enc: u.searchParams.get("enc") };
for (const id of ids) {
  console.log("== chapter", id, new Date().toLocaleTimeString());
  try {
    const res = await runOneQuiz({ chapterId: String(id), ...base });
    console.log("== RESULT", id, JSON.stringify({ score: res.score }));
    appendFileSync("done-log.jsonl", JSON.stringify({ chapterId: String(id), score: res.score, submitted: res.submitted, time: new Date().toISOString() }) + "\n");
  } catch (e) {
    console.log("== ERROR", id, e.message.slice(0, 300));
    appendFileSync("done-log.jsonl", JSON.stringify({ chapterId: String(id), error: e.message.slice(0, 300), time: new Date().toISOString() }) + "\n");
    if (/ANTISPIDER_OR_LOGIN/.test(e.message)) break;
  }
  await new Promise(r => setTimeout(r, 3000 + Math.random() * 3000));
}
console.log("ALL_DONE");
