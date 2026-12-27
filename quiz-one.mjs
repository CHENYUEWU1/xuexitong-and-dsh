// 对当前 studentstudy 页的一个章节：打开测验 → 解密读题 → AI 作答 → 真实鼠标点选 → 校验 → 提交 → 读分
import { attachTo, humanClick } from "./lib/browser.mjs";
import { listFrames, evalInFrame } from "./lib/frames.mjs";
import { solve } from "./lib/ai.mjs";
import { askText } from "./lib/textai.mjs";
import { execSync } from "node:child_process";
import { readFileSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { logEvent, logIssue, saveArtifact } from "./lib/runlog.mjs";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const WRONG_RATIO = Number(process.env.WRONG_RATIO || 0.08);

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${process.env.CX_CDP_PORT || 9333}/json/list`)).json();
  const pg = list.find(x => x.type === "page" && /studentstudy/.test(x.url)) || list.find(x => x.type === "page");
  if (!pg) throw new Error("no page");
  return { pg, c: await attachTo(pg) };
}

let stage = "init";
let quizFrameUrl = "";

async function runOneQuizInner({ chapterId, courseId, clazzid, cpi, enc, openc = "", doWrong = true }) {
  stage = "navigate";
  const { pg, c } = await connect();
  const studyUrl = `https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=${chapterId}&courseId=${courseId}&clazzid=${clazzid}&enc=${enc}&mooc2=1&cpi=${cpi}${openc ? "&openc=" + openc : ""}`;
  await c.send("Page.navigate", { url: studyUrl });
  await sleep(6000 + rnd(0, 1500));
  let fr = await listFrames(c.send);
  let top = fr.find(f => f.depth === 0);
  let loc = await evalInFrame(c.send, top.id, `location.href`).catch(() => "");
  if (/antispider|passport2|login/i.test(String(loc))) throw new Error("ANTISPIDER_OR_LOGIN: " + loc);
  console.log("  page:", await evalInFrame(c.send, top.id, `(document.title||"") + " | " + location.href.slice(0,100)`).catch(() => ""));

  // 等 tab 渲染
  for (let w = 0; w < 20; w++) {
    const n = await evalInFrame(c.send, top.id, `document.querySelectorAll('.prev_ul li').length`).catch(() => 0);
    if (n > 0) break;
    await sleep(1000);
  }
  let qf = null;
  const selExpr = `(()=>{let ns=[...document.querySelectorAll('.prev_ul li')].filter(x=>/测一测|章节测验|测验|测试|习题/.test((x.innerText||'').trim())&&(x.innerText||'').trim().length<16);const v=ns.find(x=>x.offsetParent!==null)||ns[0];return v||null})()`;
  for (let attempt = 0; attempt < 3 && !qf; attempt++) {
    const r = await c.send("Runtime.evaluate", { expression: selExpr });
    if (r.result.objectId) {
      await c.send("Runtime.evaluate", { expression: `(()=>{let ns=[...document.querySelectorAll('.prev_ul li')].filter(x=>/测一测|章节测验|测验|测试|习题/.test((x.innerText||'').trim())&&(x.innerText||'').trim().length<16);const v=ns.find(x=>x.offsetParent!==null)||ns[0];if(v)v.scrollIntoView({block:'center'});return 1})()`, contextId: (await c.send("Page.createIsolatedWorld", { frameId: top.id, worldName: "tt" + Date.now() })).executionContextId }).catch(() => {});
      await sleep(500);
      const r2 = await c.send("Runtime.evaluate", { expression: selExpr });
      if (r2.result.objectId) {
        const q = (await c.send("DOM.getContentQuads", { objectId: r2.result.objectId })).quads[0];
        if (q) {
          await humanClick(c.send, Math.round((Math.min(q[0], q[2], q[4], q[6]) + Math.max(q[0], q[2], q[4], q[6])) / 2 + rnd(-2, 2)), Math.round((Math.min(q[1], q[3], q[5], q[7]) + Math.max(q[1], q[3], q[5], q[7])) / 2 + rnd(-2, 2)));
          console.log("  clicked quiz tab attempt", attempt + 1);
        }
      }
    }
    for (let i = 0; i < 12 && !qf; i++) {
      await sleep(1000);
      fr = await listFrames(c.send);
      qf = fr.find(f => /doHomeWorkNew/.test(f.url));
    }
    if (!qf) await sleep(2000 + rnd(0, 1500));
  }
  if (!qf) throw new Error("NO_QUIZ_FRAME");
  console.log("  quiz frame:", qf.id.slice(0, 8));
  stage = "read-quiz"; quizFrameUrl = qf.url || "";
  await sleep(1500 + rnd(0, 1000));
  const preText = await evalInFrame(c.send, qf.id, `(document.body?document.body.innerText:'').replace(/\s+/g,' ').slice(0,160)`).catch(() => "");
  const hasEditBtn = /修改答案/.test(preText);
  if (hasEditBtn && process.env.CX_REDO === "1") {
    const rctx = (await c.send("Page.createIsolatedWorld", { frameId: qf.id, worldName: "redo" + Date.now() })).executionContextId;
    const rr = await c.send("Runtime.evaluate", { contextId: rctx, expression: `(()=>{const a=[...document.querySelectorAll('a,button')].find(e=>(e.innerText||'').trim()==='修改答案');if(a)a.scrollIntoView({block:'center'});return a||null})()` });
    if (!rr.result.objectId) throw new Error("REDO_BTN_NOT_FOUND");
    const rqd = await c.send("DOM.getContentQuads", { objectId: rr.result.objectId });
    const rq = rqd.quads && rqd.quads[0];
    if (!rq) throw new Error("REDO_BTN_NO_COORD");
    await humanClick(c.send, Math.round((rq[0]+rq[4])/2), Math.round((rq[1]+rq[5])/2));
    console.log("  clicked 修改答案");
    await sleep(3500 + rnd(0, 1000));
    const t2 = await evalInFrame(c.send, qf.id, `(document.body?document.body.innerText:'').replace(/\s+/g,' ').slice(0,200)`).catch(() => "");
    console.log("  redo mode:", t2.slice(0, 90));
    if (!/待完成/.test(t2)) throw new Error("REDO_MODE_FAIL " + t2.slice(0, 80));
  } else if (hasEditBtn || /章节测验\s*(已完成|待批阅)/.test(preText)) {
    console.log("  already submitted, skip:", preText.slice(0, 80));
    c.close();
    return { score: null, snippet: preText, submitted: true, already: true };
  }

  // 字体提取 + 解密 + 读题
  for (const f of ["quiz-decoded.json"]) { try { unlinkSync(f); } catch {} }
  let fontOk = true;
  try { execSync("node grab-font.mjs", { cwd: process.cwd(), stdio: "pipe", timeout: 120000 }); }
  catch (e) { fontOk = false; console.log("  no embedded font, use raw text:", String(e.stdout || e.stderr || e.message).slice(0, 80)); }
  if (fontOk) {
    try { execSync("python match-fast.py", { cwd: process.cwd(), stdio: "pipe", timeout: 600000 }); }
    catch (e) { throw new Error("MATCH3_FAIL " + String(e.stdout || e.stderr || e.message).slice(0, 200)); }
  }
  try { execSync("node read-quiz.mjs", { cwd: process.cwd(), stdio: "pipe", timeout: 120000 }); }
  catch (e) { throw new Error("READ_QUIZ_FAIL " + String(e.stdout || e.stderr || e.message).slice(0, 200)); }
  if (!existsSync("quiz-decoded.json")) throw new Error("NO_DECODED");
  const qs = JSON.parse(readFileSync("quiz-decoded.json", "utf8"));
  console.log("  questions:", qs.length);
  if (!qs.length) throw new Error("ZERO_QUESTIONS");

  // 数学公式题：提取 img.an-latex-moudle 的 data(URL编码JSON字符串) 并交给 SymPy 判定
  const mathFormulas = await evalInFrame(c.send, qf.id, `(() => {
    const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
    for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}
    return uniq.map(q => [...q.querySelectorAll('img')].filter(im=>im.getAttribute('data')).map(im=>{let d=im.getAttribute('data')||'';try{d=decodeURIComponent(d);}catch(e){}try{const j=JSON.parse(d);if(typeof j==='string')d=j;}catch(e){}return d;}));
  })()`).catch(() => []);
  const mathAns = {};
  if (mathFormulas.some(a => a && a.length)) {
    const items = qs.map((q, idx) => ({ i: q.i, text: (q.stem || ''), formulas: mathFormulas[idx] || [] }));
    writeFileSync("math-input.json", JSON.stringify(items, null, 1), "utf8");
    try {
      execSync("python math-answer.py", { cwd: process.cwd(), stdio: "pipe", timeout: 120000 });
      const outs = JSON.parse(readFileSync("math-output.json", "utf8"));
      for (const o of outs) if (o.answer) { mathAns[o.i] = o.answer; console.log(`  题${o.i} Math -> ${o.answer} correct=${o.correct}`); }
    } catch (e) { console.log("  math-answer failed:", String(e.stdout || e.stderr || e.message).slice(0, 160)); }
  }

  // 手工覆盖的数学题答案（按 quiz 的 knowledgeid，用于纯图片题干）
  let manualAns = {};
  try {
    const allManual = JSON.parse(readFileSync("manual-answers.json", "utf8"));
    const kid = (/[?&]knowledgeid=(\d+)/.exec(qf.url || "") || [])[1] || "";
    manualAns = allManual[kid] || {};
    if (Object.keys(manualAns).length) console.log("  manual answers for", kid, manualAns);
  } catch (e) {}

  // 获取文本题每个空的编辑器数量
  const blankCounts = await evalInFrame(c.send, qf.id, `(() => {
    const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
    for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}
    return uniq.map(q => [...q.querySelectorAll('iframe')].filter(f=>{try{const d=f.contentDocument;return d&&d.body&&(d.body.isContentEditable||d.designMode==='on')}catch(e){return false}}).length);
  })()`).catch(() => []);

  // 排序题 / 连线题：不是点选项，而是下拉框（chosen-select）
  const specialInfo = await evalInFrame(c.send, qf.id, `(() => {
    const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
    for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}
    return uniq.map(q => {
      if (q.querySelector('.newSort')) {
        const items=[...q.querySelectorAll('.sortQuesOption li')].map(li=>({k:((li.querySelector('i.fl')||{}).innerText||'').replace(/[^A-Za-z]/g,'').toUpperCase(), text:(li.innerText||'').replace(/\\s+/g,' ').trim()}));
        return {type:'sort', items, count:q.querySelectorAll('.sortQuesSelect select').length};
      }
      if (q.querySelector('.matching')) {
        const g = sel => [...q.querySelectorAll(sel + ' li')].filter(li=>li.querySelector('i.fl')).map(li=>({n:((li.querySelector('i.fl')||{}).innerText||'').trim(), text:(li.innerText||'').replace(/\\s+/g,' ').trim()}));
        const first=g('.firstUlList').map(x=>({n:x.n.replace(/[^0-9]/g,''), text:x.text}));
        const second=g('.secondUlList').map(x=>({k:x.n.replace(/[^A-Za-z]/g,'').toUpperCase(), text:x.text}));
        return {type:'match', first, second, count:q.querySelectorAll('.thirdUlList select, .lineOption select').length};
      }
      return null;
    });
  })()`).catch(() => []);

  // 小题多投票，提高单题测验准确率
  if (!process.env.CX_AI_VOTES) process.env.CX_AI_VOTES = qs.length <= 3 ? "5" : "3";

  stage = "ai-solve";
  // AI 作答
  const plan = [];
  for (const q of qs) {
    const st = q.stem || "";
    const kind = /排序/.test(st) ? "sort" : /连线/.test(st) ? "match" : /多选/.test(st) ? "multi" : /判断/.test(st) ? "judge" : /填空题/.test(st) ? "fill" : /简答|论述|名词解释/.test(st) ? "short" : "single";
    if (manualAns[q.i]) {
      plan.push({ i: q.i, kind, ans: [String(manualAns[q.i]).toUpperCase()], conf: 100, from: "MathManual", votes: ["manual"], q });
      continue;
    }
    if (kind === "judge" && mathAns[q.i]) {
      plan.push({ i: q.i, kind, ans: [mathAns[q.i]], conf: 100, from: "Math", votes: ["Math"], q });
      continue;
    }
    if (kind === "fill" || kind === "short") {
      const nb = kind === "fill" ? Math.max(1, blankCounts[q.i - 1] || 1) : 1;
      const ta = await askText(st, kind, nb);
      let ans = kind === "fill" ? (Array.isArray(ta) ? ta.map(String) : [String(ta || "")]) : [String(ta || "")];
      if (kind === "fill") { while (ans.length < nb) ans.push(""); ans = ans.slice(0, nb); }
      console.log(`  题${q.i} ${kind} -> ${JSON.stringify(ans)}`);
      plan.push({ i: q.i, kind, ans, conf: 100, from: "AI-text", q });
      continue;
    }
    if (kind === "sort" || kind === "match") {
      const info = specialInfo[q.i - 1] || {};
      const items = kind === "sort" ? (info.items || []) : (info.second || []);
      let prompt = st;
      if (kind === "sort") prompt += "\n请把上面的选项按正确步骤顺序排列。";
      else prompt += "\n第一组数据：\n" + (info.first || []).map(x => (x.n ? x.n + "、" : "") + x.text).join("\n") + "\n请按第一组数据的顺序给出每个对应的第二组数据字母。";
      const r = await solve(prompt, items, false, kind);
      const ans = (r.answer || "").split("");
      console.log(`  题${q.i} ${kind} -> ${ans.join("") || "?"}`);
      plan.push({ i: q.i, kind, ans, conf: r.conf, from: r.from, votes: r.votes, q });
      continue;
    }
    const r = await solve(st, q.opts, kind === "multi", kind);
    let ans = (r.answer || "").split("");
    plan.push({ i: q.i, kind, ans, conf: r.conf, from: r.from, votes: r.votes, q });
  }

  // 故意错题控制 (优先高置信的单选/判断，10%)
  const N = plan.length;
  let wrongCount = doWrong ? Math.round(N * WRONG_RATIO) : 0;
  if (N <= 3) wrongCount = 0;
  const cands = plan.map((p, idx) => ({ idx, p })).filter(x => x.p.ans.length && ["single", "multi", "judge"].includes(x.p.kind)).sort((a, b) => {
    const pri = x => x.p.kind === "single" || x.p.kind === "judge" ? 0 : 1;
    return pri(a) - pri(b) || (b.p.conf || 0) - (a.p.conf || 0);
  });
  const wrongIdx = new Set(cands.slice(0, wrongCount).map(x => x.idx));
  for (const idx of wrongIdx) {
    const p = plan[idx];
    if (p.kind === "multi") {
      const all = p.q.opts.map(o => String(o.k || "").toUpperCase()).filter(Boolean);
      const wrongOpt = all.find(k => !p.ans.includes(k));
      if (wrongOpt) p.ans = [wrongOpt];
      else p.ans = p.ans.slice(0, 1);
    } else {
      const all = ["A", "B", "C", "D", "E"];
      const wrong = all.find(k => !p.ans.includes(k));
      if (wrong) p.ans = [wrong];
    }
    console.log(`  #${p.i} 故意选错 -> ${p.ans.join("")} (原 ${p.votes ? p.votes.join(",") : ""})`);
  }
  console.log("  plan:", plan.map(p => `${p.i}:${p.ans.join("") || "?"}`).join(" "));

  stage = "answer";
  // 点击选项
  const ctx = (await c.send("Page.createIsolatedWorld", { frameId: qf.id, worldName: "q" + Date.now() })).executionContextId;
  const QLIST = `(()=>{const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
    for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}return uniq;})()`;
  async function getObj(expr) { const r = await c.send("Runtime.evaluate", { expression: expr, contextId: ctx }).catch(() => null); return r && r.result ? r.result.objectId : null; }
  async function clickObj(oid) { if (!oid) return false; const qd = await c.send("DOM.getContentQuads", { objectId: oid }).catch(() => null); const q = qd && qd.quads && qd.quads[0]; if (!q) return false; const cx = Math.round((Math.min(q[0], q[2], q[4], q[6]) + Math.max(q[0], q[2], q[4], q[6])) / 2 + rnd(-3, 3)); const cy = Math.round((Math.min(q[1], q[3], q[5], q[7]) + Math.max(q[1], q[3], q[5], q[7])) / 2 + rnd(-2, 2)); await humanClick(c.send, cx, cy); return true; }
  async function findOption(qi, k) {
    const keys = k === "A" ? ["A", "true"] : k === "B" ? ["B", "false"] : [k];
    return getObj(`(()=>{const u=${QLIST};const q=u[${qi}];if(!q)return null;const ks=${JSON.stringify(keys)};
      for(const li of [...q.querySelectorAll('ul.Zy_ulTop li, li')]){const sp=li.querySelector('.num_option_dx,.num_option');const d=sp?String(sp.getAttribute('data')||''):'';
        if(ks.includes(d))return li;
        const fl=li.querySelector('i.fl');if(fl){const m=(fl.innerText||'').match(/[A-Ea-e]/);if(m&&ks.includes(m[0].toUpperCase()))return li;}
        const al=String(li.getAttribute('aria-label')||'');if(al&&ks.includes(al.trim().charAt(0).toUpperCase()))return li;}
      return null})()`);
  }
  async function readState() {
    const state = await evalInFrame(c.send, qf.id, `(() => {
      const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
      for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}
      return uniq.map((q,i)=>{const picked=[...q.querySelectorAll('ul.Zy_ulTop li, li')].filter(li=>{const sp=li.querySelector('.num_option_dx,.num_option');return /check_answer/.test(sp?sp.className:'')||li.getAttribute('aria-checked')==='true'||/check_answer/.test(li.className);})
        .map(li=>{const sp=li.querySelector('.num_option_dx,.num_option');let d=sp?String(sp.getAttribute('data')||''):'';d=d.toUpperCase();if(d==='TRUE')d='A';if(d==='FALSE')d='B';
          if(d)return d;const fl=li.querySelector('i.fl');const m=fl?(fl.innerText||'').match(/[A-Ea-e]/):null;if(m)return m[0].toUpperCase();
          const al=String(li.getAttribute('aria-label')||'').trim();return al?al.charAt(0).toUpperCase():'?';});
        return {i:i+1,picked};});
    })()`).catch(() => []);
    return state || [];
  }
  const norm = a => [...new Set(a.map(x => String(x).toUpperCase()))].sort().join("");
  const initial = await readState();
  async function fillTextQuestion(qi, answers) {
    await c.send("Runtime.evaluate", { expression: `(()=>{const u=${QLIST};const q=u[${qi}];if(q)q.scrollIntoView({block:'center'});return 1})()`, contextId: ctx }).catch(() => {});
    await sleep(rnd(700, 1200));
    for (let bi = 0; bi < answers.length; bi++) {
      const expr = `(()=>{const u=${QLIST};const q=u[${qi}];if(!q)return null;const fs=[...q.querySelectorAll('iframe')].filter(f=>{try{const d=f.contentDocument;return d&&d.body&&(d.body.isContentEditable||d.designMode==='on')}catch(e){return false}});return fs[${bi}]||null})()`;
      let oid = await getObj(expr);
      let needReveal = true;
      if (oid) {
        const qd0 = await c.send("DOM.getContentQuads", { objectId: oid }).catch(() => null);
        const q0 = qd0 && qd0.quads && qd0.quads[0];
        if (q0) {
          const w0 = Math.max(q0[0], q0[2], q0[4], q0[6]) - Math.min(q0[0], q0[2], q0[4], q0[6]);
          const h0 = Math.max(q0[1], q0[3], q0[5], q0[7]) - Math.min(q0[1], q0[3], q0[5], q0[7]);
          if (w0 > 10 && h0 > 10) needReveal = false;
        }
      }
      if (needReveal) {
        const phExpr = `(()=>{const u=${QLIST};const q=u[${qi}];if(!q)return null;return [...q.querySelectorAll('.blankItemInp')][${bi}]||null})()`;
        const ph = await getObj(phExpr);
        if (ph) {
          const qdp = await c.send("DOM.getContentQuads", { objectId: ph }).catch(() => null);
          const qp = qdp && qdp.quads && qdp.quads[0];
          if (qp) {
            const px = Math.round((Math.min(qp[0], qp[2], qp[4], qp[6]) + Math.max(qp[0], qp[2], qp[4], qp[6])) / 2 + rnd(-2, 2));
            const py = Math.round((Math.min(qp[1], qp[3], qp[5], qp[7]) + Math.max(qp[1], qp[3], qp[5], qp[7])) / 2 + rnd(-2, 2));
            await humanClick(c.send, px, py);
            await sleep(rnd(700, 1200));
            oid = await getObj(expr);
          }
        }
      }
      if (!oid) { console.log(`  题${qi+1} 第${bi+1}空 找不到编辑器`); continue; }
      const qd = await c.send("DOM.getContentQuads", { objectId: oid }).catch(() => null);
      const q = qd && qd.quads && qd.quads[0]; if (!q) { console.log(`  题${qi+1} 第${bi+1}空 无坐标`); continue; }
      const cx = Math.round((Math.min(q[0],q[2],q[4],q[6]) + Math.max(q[0],q[2],q[4],q[6])) / 2 + rnd(-2,2));
      const cy = Math.round((Math.min(q[1],q[3],q[5],q[7]) + Math.max(q[1],q[3],q[5],q[7])) / 2 + rnd(-2,2));
      await humanClick(c.send, cx, cy);
      await sleep(rnd(500, 900));
      for (const type of ["keyDown","keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key:"a", code:"KeyA", windowsVirtualKeyCode:65, modifiers:2 }).catch(()=>{});
      await sleep(rnd(200, 400));
      for (const type of ["keyDown","keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key:"Delete", code:"Delete", windowsVirtualKeyCode:46 }).catch(()=>{});
      await sleep(rnd(200, 400));
      const text = String(answers[bi] || "").trim();
      if (text) await c.send("Input.insertText", { text }).catch(() => {});
      await sleep(rnd(500, 900));
    }
  }
  // 点击
  for (const p of plan) {
    const qi = Number(p.q.i) - 1;
    if (p.kind === "fill" || p.kind === "short") {
      await fillTextQuestion(qi, p.ans);
      continue;
    }
    if (p.kind === "sort" || p.kind === "match") {
      const want = p.ans.join("");
      let okd = false;
      for (let attempt = 0; attempt < 3 && !okd; attempt++) {
        await evalInFrame(c.send, qf.id, `(() => {
          const u=${QLIST}; const q=u[${qi}]; if(!q) return 'NO_Q';
          const sels=[...q.querySelectorAll('select.dept_select')];
          const order=${JSON.stringify(p.ans)};
          if (sels.length < order.length) return 'SELECT_COUNT ' + sels.length;
          for (let i=0;i<order.length;i++) { const s=sels[i]; s.value=order[i]; s.dispatchEvent(new Event('change',{bubbles:true})); }
          return 'ok';
        })()`).catch(() => "");
        await sleep(500);
        const got = await evalInFrame(c.send, qf.id, `(() => { const u=${QLIST}; const q=u[${qi}]; return q ? [...q.querySelectorAll('select.dept_select')].map(s=>String(s.value||'').toUpperCase()).join('') : ''; })()`).catch(() => "");
        if (got === want) okd = true;
      }
      if (!okd) throw new Error("SELECT_VERIFY_FAIL Q" + p.i + " want=" + want);
      console.log(`  题${p.i} ${p.kind} 下拉框 -> ${want}`);
      continue;
    }
    if (!p.ans.length) continue;
    await c.send("Runtime.evaluate", { expression: `(()=>{const u=${QLIST};const q=u[${qi}];if(q)q.scrollIntoView({block:'center'});return 1})()`, contextId: ctx }).catch(() => {});
    await sleep(rnd(700, 1300));
    const init = (initial.find(s => s.i === Number(p.q.i)) || {}).picked || [];
    const want = p.ans.map(x => String(x).toUpperCase());
    if (p.kind === "multi") {
      for (const g of init) if (!want.includes(g)) {
        const oid = await findOption(qi, g);
        if (oid) { await clickObj(oid); await sleep(rnd(300, 600)); }
      }
      for (const w of want) if (!init.includes(w)) {
        const oid = await findOption(qi, w);
        if (oid) { await clickObj(oid); await sleep(rnd(300, 600)); }
      }
    } else if (!init.includes(want[0])) {
      const oid = await findOption(qi, want[0]);
      if (!oid) { console.log(`  题${p.i} 找不到选项 ${want[0]}`); }
      else { await clickObj(oid); await sleep(rnd(400, 800)); }
    }
    await sleep(rnd(300, 600));
  }
  stage = "verify";
  // 校验 + 修正
  let state = await readState();
  let mismatch = [];
  for (const p of plan) {
    if (p.kind === "fill" || p.kind === "short" || p.kind === "sort" || p.kind === "match" || !p.ans.length) continue;
    const want = norm(p.ans);
    const got = norm((state.find(s => s.i === Number(p.q.i)) || {}).picked || []);
    if (want !== got) mismatch.push({ p, want, got });
  }
  if (mismatch.length) {
    console.log("  mismatch:", mismatch.map(m => `${m.p.i}:${m.want}!=${m.got}`).join(" "));
    for (const m of mismatch) {
      const qi = Number(m.p.q.i) - 1;
      // multi 取消多余
      for (const g of m.got) {
        if (!m.want.includes(g)) { const oid = await findOption(qi, g); if (oid) { await clickObj(oid); await sleep(rnd(300, 600)); } }
      }
      for (const w of m.want) {
        if (!m.got.includes(w)) { const oid = await findOption(qi, w); if (oid) { await clickObj(oid); await sleep(rnd(300, 600)); } }
      }
    }
    await sleep(1200);
    state = await readState();
    mismatch = [];
    for (const p of plan) {
      if (p.kind === "fill" || p.kind === "short" || !p.ans.length) continue;
      const want = norm(p.ans);
      const got = norm((state.find(s => s.i === Number(p.q.i)) || {}).picked || []);
      if (want !== got) mismatch.push({ p, want, got });
    }
    if (mismatch.length) {
      // 把现场留档：题目区 HTML + 期望/实际状态，供后续调试脚本
      const stamp = `${chapterId}-${Date.now()}`;
      const html = await evalInFrame(c.send, qf.id, `(document.querySelector('.questionLi,.singleQuesId,.TiMu')||document.body).outerHTML.slice(0,40000)`).catch(() => "");
      const snap = saveArtifact(`verify-fail-${stamp}.html`, html || "");
      saveArtifact(`verify-fail-${stamp}.json`, JSON.stringify({
        chapterId, state,
        plan: plan.map(p => ({ i: p.i, kind: p.kind, ans: p.ans, q: p.q })),
        mismatch: mismatch.map(m => ({ i: m.p.i, want: m.want, got: m.got })),
      }, null, 1));
      throw new Error("VERIFY_FAIL " + mismatch.map(m => `${m.p.i}:${m.want}!=${m.got}`).join(" ") + (snap ? " snapshot=" + snap : ""));
    }
  }
  // 文本题校验
  const getTexts = async () => await evalInFrame(c.send, qf.id, `(() => {
    const nodes=[...document.querySelectorAll('.questionLi,.singleQuesId,.TiMu')];const seen=new Set();const uniq=[];
    for(const n of nodes){const s=n.querySelector('.mark_name,.Zy_TItle .qtContent,h3')||n;const k=(s.innerText||'').trim().slice(0,60);if(!k||seen.has(k))continue;seen.add(k);uniq.push(n);}
    return uniq.map(q => [...q.querySelectorAll('iframe')].filter(f=>{try{const d=f.contentDocument;return d&&d.body&&(d.body.isContentEditable||d.designMode==='on')}catch(e){return false}}).map(f=>{try{return (f.contentDocument.body.innerText||'').trim()}catch(e){return ''}}));
  })()`).catch(() => []);
  let texts = await getTexts();
  for (const p of plan) {
    if (p.kind !== "fill" && p.kind !== "short") continue;
    const qi = Number(p.q.i) - 1;
    let arr = texts[qi] || [];
    const need = p.ans.length;
    if (arr.length < need || arr.slice(0, need).some(x => !x)) {
      await fillTextQuestion(qi, p.ans);
      await sleep(800);
      texts = await getTexts();
      arr = texts[qi] || [];
    }
    if (arr.length < need || arr.slice(0, need).some(x => !x)) throw new Error("TEXT_VERIFY_FAIL Q" + p.i);
  }
  console.log("  verified", plan.length, "questions");

  stage = "submit";
  // 先把提交按钮滚进视口（排序/连线题页面很长，按钮常在屏幕外，直接点会落空）
  await evalInFrame(c.send, qf.id, `(() => { const b = document.querySelector('a.btnSubmit') || [...document.querySelectorAll('a,button,div,span')].filter(x=>x.offsetParent!==null&&/^\\s*提交\\s*$/.test(x.innerText||'')).pop(); if (b) b.scrollIntoView({ block: "center" }); return !!b; })()`).catch(() => {});
  await sleep(900);
  // 提交页面
  let subObj = await getObj(`document.querySelector('a.btnSubmit') || null`);
  if (!subObj) {
    subObj = await getObj(`(()=>{const bs=[...document.querySelectorAll('a,button,div,span')].filter(x=>x.offsetParent!==null&&/^\s*提交\s*$/.test(x.innerText||''));return bs[bs.length-1]||null})()`);
  }
  if (!subObj) throw new Error("NO_SUBMIT_BTN");
  await clickObj(subObj);
  console.log("  clicked submit");
  await sleep(2500);
  // 处理确认弹窗（可能在任意 frame）
  let confirmFound = false;
  for (let attempt = 0; attempt < 12 && !confirmFound; attempt++) {
    fr = await listFrames(c.send);
    for (const f of fr) {
      const has = await evalInFrame(c.send, f.id, `(()=>{return /确认提交|确定提交|提交试卷/.test(document.body?document.body.innerText:'')})()`).catch(() => false);
      if (!has) continue;
      const fctx = (await c.send("Page.createIsolatedWorld", { frameId: f.id, worldName: "s" + Date.now() })).executionContextId;
      const r = await c.send("Runtime.evaluate", { expression: `(()=>{const bs=[...document.querySelectorAll('a,button,div,span')].filter(x=>x.offsetParent!==null&&/^(提交|确定|确认)$/.test((x.innerText||'').trim()));if(!bs.length)return null;bs.sort((a,b)=>{const A=a.getBoundingClientRect(),B=b.getBoundingClientRect();return (A.y+A.x)-(B.y+B.x)});return bs[0]})()`, contextId: fctx });
      if (r.result.objectId) {
        const q2 = (await c.send("DOM.getContentQuads", { objectId: r.result.objectId })).quads[0];
        await humanClick(c.send, Math.round((Math.min(q2[0], q2[2], q2[4], q2[6]) + Math.max(q2[0], q2[2], q2[4], q2[6])) / 2 + rnd(-2, 2)), Math.round((Math.min(q2[1], q2[3], q2[5], q2[7]) + Math.max(q2[1], q2[3], q2[5], q2[7])) / 2 + rnd(-2, 2)));
        console.log("  confirmed dialog frame", f.depth);
        confirmFound = true;
        break;
      }
    }
    if (!confirmFound) await sleep(800);
  }
  stage = "result";
  // 等结果
  let score = null, snippet = "", submitted = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    fr = await listFrames(c.send);
    for (const f of fr) {
      const t = await evalInFrame(c.send, f.id, `(document.body?document.body.innerText:'').replace(/\s+/g,' ')`).catch(() => "");
      if (/本次成绩|已完成|待批阅|已提交/.test(t)) {
        snippet = t.slice(0, 200);
        submitted = true;
        const m = /本次成绩\s*([\d.]+)\s*分/.exec(t) || /成绩[::]?\s*([\d.]+)\s*分/.exec(t);
        if (m) score = Number(m[1]);
      }
    }
    if (submitted && (score != null || /待批阅/.test(snippet))) break;
  }
  c.close();
  if (score == null) console.log("  RESULT_UNKNOWN", snippet.slice(0, 120));
  return { score, snippet, submitted };
}

// 统一入口：任何异常都写入 run-log.jsonl / issues.jsonl，并带当前阶段与上下文
export async function runOneQuiz(args) {
  const t0 = Date.now();
  stage = "init"; quizFrameUrl = "";
  logEvent("quiz_start", { chapterId: String(args.chapterId), courseId: args.courseId });
  try {
    const res = await runOneQuizInner(args);
    logEvent("quiz_result", { chapterId: String(args.chapterId), score: res.score, submitted: res.submitted, already: !!res.already, ms: Date.now() - t0 });
    return res;
  } catch (e) {
    logIssue("quiz:" + stage, e, { chapterId: String(args.chapterId), courseId: args.courseId, clazzid: args.clazzid, quizUrl: quizFrameUrl });
    throw e;
  }
}
