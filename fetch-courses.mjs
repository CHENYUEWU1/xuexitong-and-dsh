// 读取当前登录账号的课程卡片，生成 courses.json。只读页面，不保存账号信息。
import { pages, attachTo, humanClick } from "./lib/browser.mjs";
import { listFrames, evalInFrame } from "./lib/frames.mjs";
import { writeFileSync } from "node:fs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ps = await pages();
if (!ps.length) throw new Error("没有可用浏览器标签页，请先启动浏览器并登录学习通。");
let pg = ps.find(p => /chaoxing\.com/.test(p.url)) || ps[0];
let c = await attachTo(pg);
let fr = await listFrames(c.send);
let cf = fr.find(f => /interaction/.test(f.url));

if (!cf) {
  if (!/i\.chaoxing\.com\/base/.test(pg.url)) {
    await c.send("Page.navigate", { url: "https://i.chaoxing.com/base" });
    await sleep(5000);
  }
  fr = await listFrames(c.send);
  cf = fr.find(f => /interaction/.test(f.url));
  if (!cf) {
    // 个人空间左侧「课程」菜单，点开后课程列表在 iframe 中
    const r = await c.send("Runtime.evaluate", {
      expression: `(()=>{const els=[...document.querySelectorAll("*")].filter(e=>e.children.length===0&&(e.textContent||"").trim()==="课程");const e=els.find(x=>x.offsetParent!==null)||els[0];if(!e)return null;e.scrollIntoView({block:"center"});return e;})()`
    });
    if (r.result.objectId) {
      const qd = await c.send("DOM.getContentQuads", { objectId: r.result.objectId });
      const q = qd.quads && qd.quads[0];
      if (q) {
        await humanClick(c.send, Math.round((q[0] + q[4]) / 2), Math.round((q[1] + q[5]) / 2));
        await sleep(4000);
      }
    }
    fr = await listFrames(c.send);
    cf = fr.find(f => /interaction/.test(f.url));
  }
}

if (!cf) {
  const txt = await evalInFrame(c.send, fr.find(f => f.depth === 0).id, `(document.body?document.body.innerText:"").slice(0,200)`).catch(() => "");
  c.close();
  throw new Error("找不到课程列表，请确认已在浏览器中登录 i.chaoxing.com。页面：" + txt.slice(0, 100));
}

const courses = await evalInFrame(c.send, cf.id, `[...document.querySelectorAll(".course")].map(d => ({
  t: (d.querySelector(".course-name")?.getAttribute("title") || d.querySelector(".course-name")?.innerText || "").trim(),
  href: d.querySelector("a.color1")?.href || "",
  progress: (d.querySelector(".course-info")?.innerText || "").replace(/\\s+/g, " ").slice(0, 80)
})).filter(x => x.t && x.href)`);
writeFileSync("courses.json", JSON.stringify(courses, null, 1));
console.log(`已写入 courses.json，共 ${courses.length} 门课程`);
for (let i = 0; i < courses.length; i++) console.log(`  [${i}] ${courses[i].t}`);
c.close();
