#!/usr/bin/env node
// 学习通答题控制台：脱离 DSH 后也能在浏览器里设置脚本、看运行日志、报错、token/成本与运行记录
// 用法：node dashboard.mjs  →  http://127.0.0.1:8790
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, openSync, closeSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DASH_PORT || 8790);
const HOST = process.env.DASH_HOST || "127.0.0.1";
const ENV_FILE = path.join(HERE, ".env");
const RUNS_DIR = path.join(HERE, "runs");
const MODES = { brush: "brush.mjs", "auto-all": "auto-all.mjs", scan: "scan2.mjs", fetch: "fetch-courses.mjs", refresh: "refresh.mjs" };
const CONFIG_KEYS = {
  CX_AI_MODEL: v => /^[A-Za-z0-9._:\/-]{1,60}$/.test(v),
  WRONG_RATIO: v => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 0.5),
  CX_AI_VOTES: v => v === "" || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 9),
  CX_CDP_PORT: v => v === "" || (Number.isInteger(Number(v)) && Number(v) > 1024 && Number(v) < 65536),
  CX_REDO: v => /^[01]$/.test(v),
  CX_API: v => v === "" || /^https?:\/\/.+/.test(v),
  CX_BROWSER_PATH: v => v === "" || /^[^\r\n"']{1,260}$/.test(v),
  CX_PROFILE_DIR: v => v === "" || /^[^\r\n"']{1,260}$/.test(v),
  DEEPSEEK_API_KEY: v => v === "" || /^sk-[A-Za-z0-9_-]{10,}$/.test(v),
};
const PUBLIC_CONFIG_KEYS = ["CX_AI_MODEL", "WRONG_RATIO", "CX_AI_VOTES", "CX_CDP_PORT", "CX_REDO", "CX_API", "CX_BROWSER_PATH", "CX_PROFILE_DIR"];

function readEnvFile() {
  const o = {};
  if (existsSync(ENV_FILE)) {
    for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) o[m[1]] = m[2];
    }
  }
  return o;
}
function writeEnvFile(updates) {
  const src = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8").split(/\r?\n/) : [];
  const seen = new Set();
  const out = src.map(line => {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) { seen.add(m[1]); return m[1] + "=" + updates[m[1]]; }
    return line;
  });
  for (const k of Object.keys(updates)) if (!seen.has(k)) out.push(k + "=" + updates[k]);
  if (existsSync(ENV_FILE)) { try { writeFileSync(ENV_FILE + ".bak", readFileSync(ENV_FILE)); } catch {} }
  writeFileSync(ENV_FILE, out.join("\n"));
}
function maskKey(k) { return k ? k.slice(0, 4) + "…" + k.slice(-4) : ""; }

function parseJsonl(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const l of readFileSync(file, "utf8").split(/\r?\n/)) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
function tailLines(file, n) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-n);
}

// ------ 成本估算（与 cost-report.mjs 相同口径） ------
const PRICES = {
  "deepseek-flash": { hit: [0.003, 0.006], miss: [0.15, 0.3], out: [0.6, 1.2] },
  "deepseek-v4-pro": { hit: [0.022, 0.044], miss: [0.66, 1.32], out: [1.98, 3.96] },
};
const USD_CNY = Number(process.env.USD_CNY || 7.1);
function isPeak(d) { const day = d.getUTCDay(); if (day === 0 || day === 6) return false; const h = d.getUTCHours(); return (h >= 1 && h < 4) || (h >= 6 && h < 10); }
function sumUsage() {
  const total = { calls: 0, prompt: 0, cached: 0, miss: 0, out: 0, reasoning: 0, usd: 0 };
  const byModel = {};
  for (const j of parseJsonl(path.join(HERE, "ai-usage.jsonl"))) {
    if (!j || !j.prompt) continue;
    const model = String(j.model || "unknown");
    const p = /v4-pro/i.test(model) ? PRICES["deepseek-v4-pro"] : PRICES["deepseek-flash"];
    const peak = isPeak(new Date(j.t || Date.now())) ? 1 : 0;
    const cached = Math.min(j.prompt, j.cached || 0);
    const miss = j.miss != null ? j.miss : j.prompt - cached;
    const out = j.out || 0;
    const usd = (cached * p.hit[peak] + miss * p.miss[peak] + out * p.out[peak]) / 1e6;
    const b = byModel[model] || { calls: 0, prompt: 0, cached: 0, out: 0, usd: 0 };
    b.calls++; b.prompt += j.prompt; b.cached += cached; b.out += out; b.usd += usd; byModel[model] = b;
    total.calls++; total.prompt += j.prompt; total.cached += cached; total.miss += miss; total.out += out; total.reasoning += j.reasoning || 0; total.usd += usd;
  }
  return { ...total, cny: +((total.usd * USD_CNY).toFixed(4)), byModel };
}

// ------ 运行控制 ------
let child = null;
let runInfo = null;
let lastHint = "";
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function readRunInfo() {
  try { const j = JSON.parse(readFileSync(path.join(HERE, "dash-run.json"), "utf8")); if (j && j.pid && alive(j.pid) && j.exitCode == null) return j; return null; } catch { return null; }
}
function runningInfo() {
  if (child && child.exitCode === null && runInfo) return runInfo;
  const ext = readRunInfo();
  if (ext) return ext;
  // 不是控制台启动的：用 run-log 的最后事件粗判
  const ev = parseJsonl(path.join(HERE, "run-log.jsonl"));
  let last = "";
  for (const e of ev) if (e.type === "run_start" || e.type === "run_end") last = e.type;
  if (last === "run_start") return { pid: null, mode: "外部启动", startedAt: ev[ev.length - 1].t, log: null };
  return null;
}
function startRun(mode, extraEnv = {}) {
  if (runningInfo()) return { error: "已有任务在运行，先停止或等它结束" };
  const script = MODES[mode];
  if (!script) return { error: "未知模式" };
  const file = path.join(HERE, script);
  if (!existsSync(file)) return { error: "脚本不存在: " + script };
  mkdirSync(RUNS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const logAbs = path.join(RUNS_DIR, "run-" + stamp + "-" + mode + ".log");
  const fd = openSync(logAbs, "a");
  const env = { ...process.env, ...readEnvFile(), ...extraEnv };
  if (!env.WRONG_RATIO) env.WRONG_RATIO = "0.08";
  const c = spawn(process.execPath, [file], { cwd: HERE, env, stdio: ["ignore", fd, fd], windowsHide: true });
  closeSync(fd);
  child = c;
  runInfo = { pid: c.pid, mode, startedAt: new Date().toISOString(), log: path.basename(logAbs), exitCode: null };
  writeFileSync(path.join(HERE, "dash-run.json"), JSON.stringify(runInfo, null, 1));
  c.on("exit", (code, signal) => {
    runInfo.exitCode = code ?? (signal ? -1 : 0); runInfo.endedAt = new Date().toISOString();
    try {
      const t = existsSync(logAbs) ? readFileSync(logAbs, "utf8").slice(-4000) : "";
      if (/BROWSER_NOT_RUNNING/i.test(t)) lastHint = "上次运行：浏览器调试端口未就绪。点「打开浏览器 / 登录」后再试";
      else if (/LOGIN_EXPIRED|ANTISPIDER|NO_CHAOXING_COOKIES|长时间没有操作|请先登录|用户登录/i.test(t)) lastHint = "上次运行：学习通登录已过期。请在浏览器窗口重新登录学习通，再点一次任务";
      else lastHint = "";
    } catch {}
    try { writeFileSync(path.join(HERE, "dash-run.json"), JSON.stringify(runInfo, null, 1)); } catch {}
    child = null;
  });
  return { ok: true, run: runInfo };
}
function stopRun() {
  if (!child || child.exitCode !== null) return { error: "没有控制台启动的运行中任务" };
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    else child.kill("SIGTERM");
  } catch {}
  return { ok: true };
}

// ------ 浏览器（CDP）管理：自动启动 Edge/Chrome 并打开学习通 ------
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function cdpPort() { return Number(readEnvFile().CX_CDP_PORT || 9333); }
function browserExe() {
  const env = readEnvFile();
  if (env.CX_BROWSER_PATH && existsSync(env.CX_BROWSER_PATH)) return env.CX_BROWSER_PATH;
  const cands = process.platform === "win32" ? [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ] : ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  for (const p of cands) if (existsSync(p)) return p;
  return "";
}
function profileDir() {
  const env = readEnvFile();
  if (env.CX_PROFILE_DIR) return env.CX_PROFILE_DIR;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  return path.join(home, "AppData", "Local", "dsh-computer-use-win", "agent-browser", "kept-edge");
}
async function browserState() {
  const port = cdpPort();
  let alive = false, pages = [], version = "";
  try {
    const r = await fetch("http://127.0.0.1:" + port + "/json/version", { signal: AbortSignal.timeout(1200) });
    if (r.ok) { alive = true; version = (await r.json()).Browser || ""; }
  } catch {}
  if (alive) {
    try { pages = (await (await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(1500) })).json()).filter(p => p.type === "page"); } catch {}
  }
  const cxPages = pages.filter(p => /chaoxing\.com/.test(p.url || ""));
  const loginPage = cxPages.some(p => /passport\d*\.chaoxing\.com/i.test(p.url || "") || /用户登录|请登录/.test(p.title || ""));
  // 已登录 = 有学习通页面、不是登录页、不是还在跳转中的空标题 i.chaoxing.com 根页
  const loaded = cxPages.filter(p => !/passport\d*\.chaoxing\.com/i.test(p.url || "")
    && !/用户登录|请登录/.test(p.title || "")
    && (p.title || "").trim().length > 0
    && !/^https?:\/\/i\.chaoxing\.com\/?(?:[?#].*)?$/.test(p.url || ""));
  const loggedIn = alive && loaded.length > 0 && !loginPage;
  return { alive, port, version, loggedIn, loginPage, pages: pages.map(p => ({ title: (p.title || "").slice(0, 60), url: (p.url || "").slice(0, 130) })) };
}
async function waitLoggedIn(timeoutMs) {
  const t0 = Date.now();
  let last = "", stable = 0;
  let s = await browserState();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(400);
    s = await browserState();
    const p = s.pages.find(x => /chaoxing/.test(x.url || "")) || {};
    const sig = (s.loggedIn && !s.loginPage) ? (p.url + "|" + p.title) : "";
    if (sig && sig === last) { stable++; if (stable >= 2) return s; } else { stable = 0; last = sig; }
  }
  return await browserState();
}
async function openBrowser() {
  const port = cdpPort();
  let st = await browserState();
  if (st.alive) {
    if (!st.pages.some(p => /chaoxing\.com/.test(p.url || ""))) {
      try { await fetch("http://127.0.0.1:" + port + "/json/new?" + encodeURIComponent("https://i.chaoxing.com/"), { method: "PUT", signal: AbortSignal.timeout(3000) }); } catch {}
      await sleep(1500);
      st = await browserState();
    }
    return { ok: true, already: true, ...st };
  }
  const exe = browserExe();
  if (!exe) return { ok: false, error: "未找到 Edge/Chrome，请安装或在设置里填浏览器路径 CX_BROWSER_PATH" };
  const prof = profileDir();
  try { mkdirSync(prof, { recursive: true }); } catch {}
  const args = ["--user-data-dir=" + prof, "--remote-debugging-port=" + port, "--remote-allow-origins=*", "--start-maximized", "https://i.chaoxing.com/"];
  try { const c = spawn(exe, args, { detached: true, stdio: "ignore" }); c.unref(); } catch (e) { return { ok: false, error: "启动失败: " + e.message }; }
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    st = await browserState();
    if (st.alive) return { ok: true, ...st };
  }
  return { ok: false, error: "浏览器启动超时（CDP 端口 " + port + " 未就绪）" };
}

async function state() {
  const env = readEnvFile();
  const records = parseJsonl(path.join(HERE, "done-log.jsonl"));
  const issues = parseJsonl(path.join(HERE, "issues.jsonl"));
  let catalog = [];
  try { catalog = JSON.parse(readFileSync(path.join(HERE, "quiz-catalog.json"), "utf8")); } catch {}
  const courses = catalog.map(c => {
    const rows = c.rows || [];
    return { course: c.course, total: rows.length, done: rows.filter(r => /^已完成/.test(r.status || "")).length, todo: rows.filter(r => !/^已完成/.test(r.status || "")).length };
  });
  const cfg = {};
  for (const k of PUBLIC_CONFIG_KEYS) cfg[k] = env[k] ?? "";
  return {
    now: new Date().toISOString(),
    config: cfg, keyConfigured: !!env.DEEPSEEK_API_KEY, keyMask: maskKey(env.DEEPSEEK_API_KEY || ""),
    running: runningInfo(), courses,
    records: { total: records.length, last: records.slice(-5) },
    issues: issues.length, usage: sumUsage(),
    browser: await browserState(), lastHint,
  };
}

// ------ HTTP ------
function json(res, code, obj) { const body = JSON.stringify(obj); res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(body); }
function readBody(req) { return new Promise((resolve) => { let s = ""; req.on("data", d => { s += d; if (s.length > 200000) req.destroy(); }); req.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch { resolve({}); } }); }); }

const HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>学习通答题控制台</title>
<style>
:root{--bg:#0f1218;--panel:#171c26;--panel2:#1f2633;--line:#2b3445;--txt:#e6ebf5;--dim:#8b96ab;--ok:#3ddc84;--warn:#ffb020;--bad:#ff5c5c;--blue:#4da3ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:14px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
header{display:flex;align-items:center;gap:14px;padding:14px 20px;border-bottom:1px solid var(--line);background:#121720;position:sticky;top:0;z-index:5}
header h1{font-size:17px;margin:0;font-weight:600}
.pill{padding:3px 10px;border-radius:99px;font-size:12px;background:#2a3140;color:var(--dim)}
.pill.run{background:#123a26;color:var(--ok)}.pill.idle{background:#2a3140}
nav{display:flex;gap:6px;padding:10px 20px 0;flex-wrap:wrap}
nav button{background:transparent;border:1px solid transparent;color:var(--dim);padding:7px 14px;border-radius:8px 8px 0 0;cursor:pointer;font-size:14px}
nav button.active{background:var(--panel);color:var(--txt);border-color:var(--line);border-bottom-color:var(--panel)}
main{padding:16px 20px 40px;max-width:1280px;margin:0 auto}
section{margin-top:4px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:14px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.card .k{color:var(--dim);font-size:12px}.card .v{font-size:20px;font-weight:600;margin-top:2px;word-break:break-all}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
button.btn{background:var(--panel2);color:var(--txt);border:1px solid var(--line);padding:8px 14px;border-radius:8px;cursor:pointer;font-size:14px}
button.btn:hover{border-color:var(--blue)}button.btn.primary{background:#1d4f8f;border-color:#2f6fc4}button.btn.danger{background:#5a2020;border-color:#8a3030}
button.btn:disabled{opacity:.45;cursor:not-allowed}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;margin-bottom:14px;overflow:hidden}
.panel-head{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--line);color:var(--dim);font-size:13px;flex-wrap:wrap}
.panel-body{padding:10px 12px}
pre.log{margin:0;padding:12px;max-height:460px;overflow:auto;background:#0b0e14;font:12px/1.5 Consolas,"Cascadia Mono",monospace;white-space:pre-wrap;word-break:break-all}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--dim);font-weight:500}tr:hover td{background:#1b2230}
.score{font-weight:600}.score.good{color:var(--ok)}.score.mid{color:var(--warn)}.score.bad{color:var(--bad)}
.form-row{display:grid;grid-template-columns:220px 1fr;gap:10px;align-items:center;padding:7px 0;max-width:860px}
.form-row label{color:var(--dim)}.form-row input,.form-row select{background:#0e131c;border:1px solid var(--line);color:var(--txt);border-radius:7px;padding:7px 9px;font-size:14px;width:100%;max-width:420px}
.hint{color:var(--dim);font-size:12px;margin:2px 0 0}
.toast{position:fixed;right:16px;bottom:16px;background:#1d4f8f;color:#fff;padding:9px 14px;border-radius:8px;opacity:0;transition:.2s;pointer-events:none}
.toast.show{opacity:1}
.tag{display:inline-block;padding:1px 7px;border-radius:6px;font-size:11px;background:#2a3140;color:var(--dim);margin-right:5px}
.tag.bad{background:#4a1e1e;color:#ff9b9b}.tag.warn{background:#4a3a14;color:#ffd27a}.tag.ok{background:#123a26;color:#7fe3aa}
.muted{color:var(--dim)}
.grp{border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:8px;background:var(--panel2)}
.grp .h{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.filters{display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap}
.filters select,.filters input{background:#0e131c;border:1px solid var(--line);color:var(--txt);border-radius:7px;padding:6px 9px}
.pickCourse{border:1px solid var(--line);border-radius:10px;margin-bottom:12px;background:var(--panel);overflow:hidden}
.pickHead{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--panel2);font-weight:600}
.pickRows{max-height:320px;overflow:auto;padding:6px 12px 10px}
.pickRow{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;border-bottom:1px dashed #232b3a;cursor:pointer}
.pickRow:last-child{border-bottom:none}
.pickRow .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pickRow input,.pickHead input{width:15px;height:15px;cursor:pointer}
.pickRow .ch{color:var(--dim);font-size:12px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style></head>
<body>
<header>
  <h1>📚 学习通答题控制台</h1>
  <span id="pill" class="pill idle">加载中…</span>
  <span id="badge" class="pill">模型 —</span>
  <span id="browserBadge" class="pill">浏览器 —</span>
  <span id="bal" class="pill">余额 —</span>
  <span class="muted" style="margin-left:auto;font-size:12px" id="clock"></span>
</header>
<nav>
  <button data-tab="ctrl" class="active">控制台</button>
  <button data-tab="picker">选题刷题</button>
  <button data-tab="records">运行记录</button>
  <button data-tab="cost">成本统计</button>
  <button data-tab="logs">日志</button>
  <button data-tab="issues">报错</button>
  <button data-tab="settings">设置</button>
</nav>
<main>
<section id="tab-ctrl">
  <div class="cards" id="statCards"></div>
  <div class="actions">
    <button class="btn primary" data-mode="brush">一键刷题 (brush)</button>
    <button class="btn" data-mode="scan">重新扫描 (scan2)</button>
    <button class="btn" data-mode="auto-all">只做题 (auto-all)</button>
    <button class="btn" data-mode="fetch">读取课程 (fetch)</button>
    <button class="btn" data-mode="refresh">读取课程 + 扫描</button>
    <button class="btn danger" id="stopBtn">停止当前任务</button>
    <button class="btn" id="openBrowserBtn">打开浏览器 / 登录</button>
  </div>
  <div class="hint" style="margin-bottom:10px">「一键刷题」= 读取课程 → 重新扫描 → 全部未完成题目自动作答。「只做题」使用当前 quiz-catalog.json。视频从不处理。<br>浏览器没开时点任一任务会自动启动 Edge（独立配置目录 + 调试端口）并打开学习通；若页面是登录页，请手动登录（不保存密码），登录后再点一次按钮。登录状态会保存在浏览器配置目录里。</div>
  <div id="hintBanner" class="hint" style="display:none;margin-bottom:10px;color:var(--warn);font-size:13px"></div>
  <div class="panel">
    <div class="panel-head">当前 / 最近运行日志 <select id="runFileSel"></select><button class="btn" id="refreshLog">刷新</button><span id="runFileMeta" class="muted"></span></div>
    <pre class="log" id="runLog">（暂无运行日志）</pre>
  </div>
</section>
<section id="tab-picker" hidden>
  <div class="actions">
    <button class="btn primary" id="runSelCourses">只刷选中的课</button>
    <button class="btn primary" id="runSelQuizzes">只刷选中的题</button>
    <button class="btn primary" id="runSelBoth">一起刷（课+题）</button>
    <button class="btn" id="selUndone">全选未完成</button>
    <button class="btn" id="selNone">清空选择</button>
    <button class="btn" id="reloadCatalog">刷新列表</button>
    <button class="btn" id="reloadAll">刷新课程并扫描</button>
    <span id="pickMeta" class="muted"></span>
  </div>
  <div class="hint" style="margin-bottom:10px">列表来自当前 quiz-catalog.json。列表不全/课程变了 → 点上方「刷新课程并扫描」（= 读取当前账号全部课程 → 重新扫描全部章节测验），完成后再点「刷新列表」。<br>
  · <b>刷选中的课</b>：勾选课程标题前的框 → 做整门课所有未完成题目。<br>
  · <b>刷选中的题</b>：勾选具体题目（可多选）→ 只做这些章节测验。<br>
  · <b>一起刷</b>：把勾选的课和勾选的题合并一起做。<br>
  已完成/已提交的题目会自动跳过（多为灰色不可选）；同一章节下的多个测验按章节进入，脚本会依次做完该章未完成的。</div>
  <div id="pickerList"></div>
</section>
<section id="tab-records" hidden>
  <div class="filters">
    <input id="recSearch" placeholder="筛选：课程/题名/章节ID…" style="min-width:220px">
    <select id="recFilter"><option value="">全部结果</option><option value="ok">100分</option><option value="low">有分数但<100</option><option value="unknown">score 为空</option><option value="err">报错</option></select>
    <span id="recMeta" class="muted"></span>
  </div>
  <div class="panel"><div class="panel-head">done-log.jsonl（最近 300 条，新的在上）</div><div class="panel-body" style="padding:0"><div style="overflow:auto;max-height:620px"><table id="recTable"><thead><tr><th>时间</th><th>课程idx</th><th>章节ID</th><th>测验名称</th><th>结果</th></tr></thead><tbody></tbody></table></div></div></div>
</section>
<section id="tab-cost" hidden>
  <div class="cards" id="costCards"></div>
  <div class="panel"><div class="panel-head">按模型汇总（DeepSeek 官方价目，高峰/低峰按调用时间逐条判断）</div><div class="panel-body"><table id="costTable"><thead><tr><th>模型</th><th>调用</th><th>输入tokens</th><th>缓存命中</th><th>输出tokens</th><th>估算(¥)</th></tr></thead><tbody></tbody></table></div></div>
  <div class="panel"><div class="panel-head">说明</div><div class="panel-body hint" id="costNote"></div></div>
</section>
<section id="tab-logs" hidden>
  <div class="filters"><select id="evFilter"><option value="">全部事件</option><option value="run_start">run_start</option><option value="run_end">run_end</option><option value="quiz_start">quiz_start</option><option value="quiz_result">quiz_result</option><option value="issue">issue</option></select><button class="btn" id="evRefresh">刷新</button></div>
  <div class="panel"><div class="panel-head">run-log.jsonl（最近 300 条，新的在上）</div><div class="panel-body" style="padding:0"><pre class="log" id="evLog"></pre></div></div>
</section>
<section id="tab-issues" hidden>
  <div class="panel"><div class="panel-head">issues.jsonl 分组 <button class="btn" id="issRefresh">刷新</button></div><div class="panel-body" id="issGroups"></div></div>
  <div class="panel"><div class="panel-head">最近报错（含上下文；错误码：VERIFY_FAIL / TEXT_VERIFY_FAIL / ANTISPIDER_OR_LOGIN / NO_QUIZ_FRAME 等）</div><div class="panel-body"><pre class="log" id="issLog"></pre></div></div>
</section>
<section id="tab-settings" hidden>
  <div class="panel"><div class="panel-head">脚本设置（写入 .env，对下一次启动生效）</div><div class="panel-body">
    <div class="form-row"><label>模型 CX_AI_MODEL</label><div><select id="cfg_model"><option value="deepseek-flash">deepseek-flash（推荐：最便宜）</option><option value="deepseek-v4-pro">deepseek-v4-pro（贵 4 倍）</option><option value="__custom">自定义…</option></select><input id="cfg_model_custom" placeholder="自定义模型名" style="margin-top:6px;display:none"></div></div>
    <div class="hint" style="margin-bottom:8px">请求体已固定 <code>thinking: disabled</code>（deepseek-flash 默认会开思考模式，输出 token 按 3~4 倍计费）。</div>
    <div class="form-row"><label>故意错题比例 WRONG_RATIO</label><input id="cfg_wrong" placeholder="0.08（0~0.5；N≤3 不故意错）"></div>
    <div class="form-row"><label>选择题投票数 CX_AI_VOTES</label><input id="cfg_votes" placeholder="留空=默认（≤3 题小测 5 票，其余 3 票；3 票时前两票一致提前结束）"></div>
    <div class="form-row"><label>浏览器调试端口 CX_CDP_PORT</label><input id="cfg_port" placeholder="9333"></div>
    <div class="form-row"><label>允许重做 CX_REDO</label><select id="cfg_redo"><option value="0">0（默认）</option><option value="1">1（点击「修改答案」）</option></select></div>
    <div class="form-row"><label>本地题库 CX_API</label><input id="cfg_api" placeholder="可留空，如 http://127.0.0.1:8001/api/search"></div>
    <div class="form-row"><label>浏览器路径 CX_BROWSER_PATH（可选）</label><input id="cfg_browser" placeholder="留空=自动查找 Edge / Chrome"></div>
    <div class="form-row"><label>浏览器配置目录 CX_PROFILE_DIR（可选）</label><input id="cfg_profile" placeholder="留空=…\\agent-browser\\kept-edge（登录状态保存在这里）"></div>
    <div class="form-row"><label>DeepSeek API Key</label><input id="cfg_key" type="password" placeholder="留空=不修改；当前：{KEYHINT}"></div>
    <div class="actions" style="margin-top:10px"><button class="btn primary" id="saveCfg">保存设置</button><button class="btn" id="reloadCfg">重新载入</button></div>
    <div class="hint">保存会先备份 .env 为 .env.bak。控制台默认只监听 127.0.0.1；要局域网访问可设环境变量 DASH_HOST=0.0.0.0（注意别暴露到公网）。</div>
  </div></div>
</section>
</main>
<div class="toast" id="toast"></div>
<script>
var state = null, cfgLoaded = false;
function $(id){ return document.getElementById(id); }
function esc(s){ return String(s==null?"":s).replace(/[&<>"]/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); }
function toast(msg){ var t=$("toast"); t.textContent=msg; t.classList.add("show"); setTimeout(function(){ t.classList.remove("show"); }, 5000); }
function fmtTime(s){ if(!s) return ""; var d=new Date(s); return isNaN(d)?"":d.toLocaleString("zh-CN",{hour12:false}); }
function api(path, opts){ return fetch(path, opts).then(function(r){ return r.json(); }); }
document.querySelectorAll("nav button").forEach(function(b){ b.onclick=function(){
  document.querySelectorAll("nav button").forEach(function(x){ x.classList.remove("active"); }); b.classList.add("active");
  ["ctrl","picker","records","cost","logs","issues","settings"].forEach(function(t){ $("tab-"+t).hidden = (t!==b.dataset.tab); });
  if(b.dataset.tab==="picker") loadPicker();
  if(b.dataset.tab==="records") loadRecords();
  if(b.dataset.tab==="cost") loadCost();
  if(b.dataset.tab==="logs") loadEvents();
  if(b.dataset.tab==="issues") loadIssues();
  if(b.dataset.tab==="settings") fillSettings(true);
}; });

function loadState(){
  api("/api/state").then(function(s){
    state = s;
    $("pill").textContent = s.running ? ("运行中 · "+s.running.mode+(s.running.pid?(" · pid "+s.running.pid):"")) : "空闲";
    $("pill").className = "pill " + (s.running ? "run" : "idle");
    $("badge").textContent = "模型 " + (s.config.CX_AI_MODEL || "deepseek-flash");
    $("clock").textContent = fmtTime(s.now);
    var br = s.browser || {};
    $("browserBadge").textContent = br.alive ? (br.loggedIn ? "浏览器 · 已登录" : "浏览器 · 待登录") : "浏览器 · 未启动";
    $("browserBadge").className = "pill " + (br.alive && br.loggedIn ? "run" : "");
    var hb = $("hintBanner"); if (hb) { if (s.lastHint) { hb.style.display = "block"; hb.textContent = "⚠ " + s.lastHint; } else hb.style.display = "none"; }
    var catTot=0, catDone=0, catTodo=0;
    s.courses.forEach(function(c){ catTot+=c.total; catDone+=c.done; catTodo+=c.todo; });
    var cards = [
      ["状态", s.running ? "运行中" : "空闲"],
      ["浏览器", br.alive ? (br.loggedIn ? "已登录" : "待登录") : "未启动"],
      ["课程数(当前目录)", s.courses.length],
      ["测验总数", catTot], ["已完成", catDone], ["待完成", catTodo],
      ["运行记录", s.records.total], ["报错记录", s.issues],
      ["累计调用", s.usage.calls], ["累计估算", "¥"+(s.usage.cny||0).toFixed(4)],
    ];
    $("statCards").innerHTML = cards.map(function(c){ return '<div class="card"><div class="k">'+esc(c[0])+'</div><div class="v">'+esc(c[1])+'</div></div>'; }).join("");
    if(s.courses.length){
      $("statCards").innerHTML += s.courses.map(function(c){ return '<div class="card"><div class="k">'+esc(c.course)+'</div><div class="v">'+c.done+'/'+c.total+'</div><div class="k">待完成 '+c.todo+'</div></div>'; }).join("");
    }
    if(!cfgLoaded) fillSettings(false);
  }).catch(function(e){ $("pill").textContent = "无法连接控制台 API"; });
}
function fillSettings(force){
  if(!state) return; var c = state.config;
  var m = c.CX_AI_MODEL || "deepseek-flash";
  var sel = $("cfg_model");
  if(["deepseek-flash","deepseek-v4-pro"].indexOf(m) >= 0){ sel.value = m; $("cfg_model_custom").style.display="none"; }
  else { sel.value="__custom"; $("cfg_model_custom").style.display="block"; $("cfg_model_custom").value = m; }
  $("cfg_wrong").value = c.WRONG_RATIO == null ? "" : c.WRONG_RATIO;
  $("cfg_votes").value = c.CX_AI_VOTES || "";
  $("cfg_port").value = c.CX_CDP_PORT || "9333";
  $("cfg_redo").value = c.CX_REDO === "1" ? "1" : "0";
  $("cfg_api").value = c.CX_API || "";
  $("cfg_browser").value = c.CX_BROWSER_PATH || "";
  $("cfg_profile").value = c.CX_PROFILE_DIR || "";
  $("cfg_key").value = "";
  $("cfg_key").placeholder = state.keyConfigured ? ("已配置（"+state.keyMask+"），留空=不修改") : "未配置，填写 sk-…";
  cfgLoaded = true;
}
$("cfg_model").onchange = function(){ $("cfg_model_custom").style.display = this.value==="__custom" ? "block" : "none"; };
$("reloadCfg").onclick = function(){ loadState(); fillSettings(true); toast("已重新载入"); };
$("saveCfg").onclick = function(){
  var model = $("cfg_model").value === "__custom" ? $("cfg_model_custom").value.trim() : $("cfg_model").value;
  var body = { CX_AI_MODEL: model, WRONG_RATIO: $("cfg_wrong").value.trim(), CX_AI_VOTES: $("cfg_votes").value.trim(), CX_CDP_PORT: $("cfg_port").value.trim(), CX_REDO: $("cfg_redo").value, CX_API: $("cfg_api").value.trim(), CX_BROWSER_PATH: $("cfg_browser").value.trim(), CX_PROFILE_DIR: $("cfg_profile").value.trim() };
  var k = $("cfg_key").value.trim(); if(k) body.DEEPSEEK_API_KEY = k;
  api("/api/config", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body) }).then(function(r){
    if(r.ok){ toast("设置已保存（下次启动生效）"); loadState(); }
    else toast("保存失败：" + (r.error||""));
  });
};
document.querySelectorAll("[data-mode]").forEach(function(b){ b.onclick = function(){
  if(!confirm("确定开始 " + b.dataset.mode + " 吗？")) return;
  api("/api/run", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({mode:b.dataset.mode}) }).then(function(r){
    if(r.ok) toast("已启动 pid "+r.run.pid); else toast(r.error||"启动失败");
    loadState(); setTimeout(loadRunLog, 800);
  });
}; });
$("stopBtn").onclick = function(){ if(!confirm("确定停止当前任务？"))
return; api("/api/stop", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"}).then(function(r){ toast(r.ok?"已停止":(r.error||"失败")); loadState(); }); };
$("openBrowserBtn").onclick = function(){ toast("正在打开浏览器…"); api("/api/browser/open", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"}).then(function(r){ if(r.ok) toast(r.loggedIn ? "浏览器已打开（已登录）" : "浏览器已打开，请在该窗口登录学习通"); else toast(r.error || "打开失败"); loadState(); }); };

function loadRunLog(){
  api("/api/runs").then(function(r){
    var sel = $("runFileSel"); var cur = sel.value;
    var files = r.files || [];
    sel.innerHTML = files.map(function(f){ return '<option value="'+esc(f.name)+'">'+esc(f.name)+' ('+f.size+'B · '+fmtTime(f.mtime)+')</option>'; }).join("");
    if(cur && files.some(function(f){ return f.name===cur; })) sel.value = cur;
    var pick = sel.value; if(!pick) { $("runLog").textContent = "（暂无运行日志）"; return; }
    return api("/api/runlog?file="+encodeURIComponent(pick)+"&tail=300").then(function(x){
      $("runLog").textContent = (x.lines||[]).join("\\n") || "（空）";
      $("runFileMeta").textContent = pick;
      var p = $("runLog"); p.scrollTop = p.scrollHeight;
    });
  }).catch(function(){});
}
$("refreshLog").onclick = loadRunLog; $("runFileSel").onchange = loadRunLog;

var recCache = [];
function loadRecords(){
  api("/api/records?tail=300").then(function(r){
    recCache = (r.records||[]).slice().reverse(); renderRecords();
    $("recMeta").textContent = "共 " + (r.total||0) + " 条，显示最近 " + recCache.length + " 条";
  });
}
function recResult(j){
  if(j.error) return {cls:"bad", txt:"报错"};
  if(j.score == null) return {cls:"", txt:"—"};
  if(Number(j.score) >= 100) return {cls:"good", txt:j.score+" 分"};
  if(Number(j.score) > 0) return {cls:"mid", txt:j.score+" 分"};
  return {cls:"bad", txt:j.score+" 分"};
}
function renderRecords(){
  var q = $("recSearch").value.trim().toLowerCase(), f = $("recFilter").value;
  var rows = recCache.filter(function(j){
    if(q && !((j.name||"")+""+(j.courseIdx==null?"":j.courseIdx)+""+(j.chapterId||"")).toLowerCase().includes(q)) return false;
    if(f==="ok") return !j.error && Number(j.score)>=100;
    if(f==="low") return !j.error && j.score!=null && Number(j.score)<100;
    if(f==="unknown") return !j.error && j.score==null;
    if(f==="err") return !!j.error;
    return true;
  });
  $("recTable").querySelector("tbody").innerHTML = rows.map(function(j){
    var rr = recResult(j);
    return "<tr><td>"+esc(fmtTime(j.time))+"</td><td>"+esc(j.courseIdx==null?"":j.courseIdx)+"</td><td>"+esc(j.chapterId||"")+"</td><td>"+esc(j.name||"")+(j.error?'<div class="muted" style="font-size:12px">'+esc(String(j.error).slice(0,160))+'</div>':'')+"</td><td><span class='score "+rr.cls+"'>"+esc(rr.txt)+"</span></td></tr>";
  }).join("") || '<tr><td colspan="5" class="muted">暂无记录</td></tr>';
}
$("recSearch").oninput = renderRecords; $("recFilter").onchange = renderRecords;

function loadCost(){
  api("/api/cost").then(function(r){
    var u = r.usage;
    var cards = [["调用次数", u.calls], ["输入 tokens", u.prompt], ["缓存命中", u.cached], ["未命中", u.miss], ["输出 tokens", u.out], ["推理 tokens", u.reasoning], ["估算花费", "¥"+(u.cny||0).toFixed(4)]];
    $("costCards").innerHTML = cards.map(function(c){ return '<div class="card"><div class="k">'+esc(c[0])+'</div><div class="v">'+esc(c[1])+'</div></div>'; }).join("");
    $("costTable").querySelector("tbody").innerHTML = Object.keys(u.byModel).map(function(m){ var b=u.byModel[m]; return "<tr><td>"+esc(m)+"</td><td>"+b.calls+"</td><td>"+b.prompt+"</td><td>"+b.cached+"</td><td>"+b.out+"</td><td>¥"+(b.usd*r.rate).toFixed(4)+"</td></tr>"; }).join("") || '<tr><td colspan="6" class="muted">暂无调用记录（下一次运行开始后会记录）</td></tr>';
    $("costNote").textContent = "deepseek-flash 每 100 万 tokens：输入缓存命中 $0.003/$0.006、未命中 $0.15/$0.30、输出 $0.60/$1.20（低峰/高峰）。高峰=UTC 01-04、06-10 工作日；其余半价。汇率 " + r.rate + "。估算来自 ai-usage.jsonl。";
  });
}
function loadEvents(){
  api("/api/events?tail=300").then(function(r){
    var f = $("evFilter").value;
    var list = (r.events||[]).filter(function(e){ return !f || e.type===f; }).reverse();
    $("evLog").textContent = list.map(function(e){ var x = Object.assign({}, e); delete x.stack; return JSON.stringify(x); }).join("\\n") || "（暂无事件）";
  });
}
$("evRefresh").onclick = loadEvents; $("evFilter").onchange = loadEvents;
function loadIssues(){
  api("/api/issues?tail=200").then(function(r){
    $("issGroups").innerHTML = (r.groups||[]).map(function(g){ return '<div class="grp"><div class="h"><span class="tag bad">×'+g.n+'</span><b>'+esc(g.stage)+'</b><span class="tag">'+esc(g.code||"-")+'</span><span>'+esc(g.message)+'</span></div><div class="muted" style="font-size:12px;margin-top:4px">章节: '+esc((g.chapterIds||[]).join(", ")||"-")+'　题名: '+esc((g.names||[]).join(" / ")||"-")+'</div></div>'; }).join("") || '<div class="muted">暂无报错 🎉</div>';
    $("issLog").textContent = (r.issues||[]).slice().reverse().map(function(it){
      return "- " + fmtTime(it.t) + " [" + (it.stage||"") + "] " + (it.code||"") + " " + (it.message||"") + "\\n    " + ["course","name","chapterId","quizUrl"].filter(function(k){return it[k];}).map(function(k){ return k+"="+it[k]; }).join("  ") + (it.stack ? "\\n    " + String(it.stack).split("\\n").slice(0,2).join(" | ") : "");
    }).join("\\n") || "（暂无报错）";
  });
}
$("issRefresh").onclick = loadIssues;

function loadPicker(){
  api("/api/catalog").then(function(r){
    var cs = r.courses || [];
    $("pickerList").innerHTML = cs.map(function(c){
      var rows = (c.rows||[]).map(function(x){
        return '<label class="pickRow"><input type="checkbox" data-quiz="'+esc(x.chapterId)+'"'+(x.done?" disabled":"")+'> <span class="nm">'+esc(x.name)+'</span><span class="ch">'+esc(x.chapter||"")+'</span><span class="score '+(x.done?"good":"")+'">'+esc(x.done?"已完成":String(x.status||"").replace(/\s*分数.*/,""))+'</span></label>';
      }).join("");
      if(!rows) rows = '<div class="muted" style="padding:8px 2px;font-size:12px">该课程统计页没有章节测验（0/0）；可能有视频 / 作业 / 考试，本工具只做章节测验。</div>';
      var done = (c.rows||[]).filter(function(x){ return x.done; }).length;
      return '<div class="pickCourse"><div class="pickHead"><label><input type="checkbox" data-course="'+esc(c.idx)+'"'+(done>=(c.rows||[]).length&&(c.rows||[]).length?" disabled":"")+'> '+esc(c.course)+'</label><span class="muted">'+done+'/'+(c.rows||[]).length+' 已完成</span></div><div class="pickRows">'+rows+'</div></div>';
    }).join("") || '<div class="muted">暂无 quiz-catalog.json：请先到控制台点「读取课程」→「重新扫描」</div>';
    $("pickMeta").textContent = "共 " + cs.length + " 门课 / " + cs.reduce(function(a,c){ return a + (c.rows||[]).length; }, 0) + " 个测验";
  }).catch(function(){ toast("读取课程列表失败"); });
}
function runSelected(scope){
  var cs = [].slice.call(document.querySelectorAll('#pickerList input[data-course]:checked')).map(function(x){ return x.value; });
  var qs = []; var seen = {};
  [].slice.call(document.querySelectorAll('#pickerList input[data-quiz]:checked:not(:disabled)')).forEach(function(x){ if(!seen[x.value]){ seen[x.value]=1; qs.push(x.value); } });
  if(scope==="courses" && !cs.length) return toast("请先勾选课程（课程标题前的框）");
  if(scope==="quizzes" && !qs.length) return toast("请先勾选题目");
  if(scope==="both" && !cs.length && !qs.length) return toast("请先勾选课程或题目");
  var info = (scope==="courses" ? ("课程 "+cs.length+" 门") : scope==="quizzes" ? ("题目 "+qs.length+" 个") : ("课程 "+cs.length+" 门 + 题目 "+qs.length+" 个"));
  if(!confirm("确定开始刷题吗？范围：" + info + "（未完成题目才做）")) return;
  api("/api/run", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ mode:"auto-all", scope:scope, courses:cs, quizzes:qs }) }).then(function(r){
    if(r.ok) { toast("已启动 pid "+r.run.pid); loadState(); setTimeout(loadRunLog, 900); }
    else toast(r.error || "启动失败");
  });
}
$("runSelCourses").onclick = function(){ runSelected("courses"); };
$("runSelQuizzes").onclick = function(){ runSelected("quizzes"); };
$("runSelBoth").onclick = function(){ runSelected("both"); };
$("selUndone").onclick = function(){ document.querySelectorAll('#pickerList input[data-quiz]:not(:disabled)').forEach(function(x){ x.checked = true; }); toast("已勾选所有未完成题目"); };
$("selNone").onclick = function(){ document.querySelectorAll('#pickerList input[type=checkbox]').forEach(function(x){ x.checked = false; }); toast("已清空选择"); };
$("reloadCatalog").onclick = function(){ loadPicker(); toast("已刷新列表"); };
$("reloadAll").onclick = function(){
  if(!confirm("读取当前账号的全部课程并重新扫描章节测验（不做题）？")) return;
  api("/api/run", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ mode:"refresh" }) }).then(function(r){
    if(r.ok){ toast("已开始刷新课程+扫描，完成后点「刷新列表」"); loadState(); setTimeout(loadRunLog, 800); }
    else toast(r.error || "启动失败");
  });
};

function loadBalance(){
  api("/api/balance").then(function(r){
    if(r && r.ok && r.total != null) $("bal").textContent = "余额 ¥" + r.total;
    else $("bal").textContent = "余额 —";
  }).catch(function(){});
}
loadState(); loadRunLog(); loadBalance();
setInterval(function(){ loadState(); if(!$("tab-ctrl").hidden) loadRunLog(); }, 3000);
setInterval(loadBalance, 60000);
</script>
</body></html>`;

const server = createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(HTML.replace("{KEYHINT}", maskKey(readEnvFile().DEEPSEEK_API_KEY || "") || "未配置"));
      return;
    }
    if (req.method === "GET" && u.pathname === "/api/state") return json(res, 200, await state());
    if (req.method === "GET" && u.pathname === "/api/browser") return json(res, 200, await browserState());
    if (req.method === "POST" && u.pathname === "/api/browser/open") return json(res, 200, await openBrowser());
    if (req.method === "GET" && u.pathname === "/api/cost") return json(res, 200, { usage: sumUsage(), rate: USD_CNY });
    if (req.method === "GET" && u.pathname === "/api/balance") {
      const key = readEnvFile().DEEPSEEK_API_KEY;
      if (!key) return json(res, 200, { ok: false });
      try {
        const r = await fetch("https://api.deepseek.com/user/balance", { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(8000) });
        const j = await r.json();
        const info = (j.balance_infos || [])[0] || {};
        return json(res, 200, { ok: true, total: info.total_balance, currency: info.currency || "CNY" });
      } catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    if (req.method === "GET" && u.pathname === "/api/catalog") {
      let catalog = [];
      try { catalog = JSON.parse(readFileSync(path.join(HERE, "quiz-catalog.json"), "utf8")); } catch {}
      return json(res, 200, { courses: catalog.map(c => ({
        idx: c.idx, course: c.course, cid: c.cid, clz: c.clz, cpi: c.cpi,
        rows: (c.rows || []).map(r => ({
          name: r.name, chapter: r.chapter || "", status: r.status || "",
          chapterId: String(r.chapterId || ""), questionNum: r.questionNum != null ? r.questionNum : null,
          done: /^已完成/.test(r.status || ""),
        })),
      })) });
    }
    if (req.method === "GET" && u.pathname === "/api/records") {
      const all = parseJsonl(path.join(HERE, "done-log.jsonl"));
      const tail = Number(u.searchParams.get("tail") || 300);
      return json(res, 200, { total: all.length, records: all.slice(-tail) });
    }
    if (req.method === "GET" && u.pathname === "/api/events") {
      const tail = Number(u.searchParams.get("tail") || 300);
      return json(res, 200, { events: parseJsonl(path.join(HERE, "run-log.jsonl")).slice(-tail) });
    }
    if (req.method === "GET" && u.pathname === "/api/issues") {
      const all = parseJsonl(path.join(HERE, "issues.jsonl"));
      const groups = new Map();
      for (const it of all) {
        const key = (it.stage || "?") + "|" + (it.code || "") + "|" + String(it.message || "").replace(/\d{5,}/g, "#").slice(0, 80);
        const g = groups.get(key) || { n: 0, stage: it.stage || "?", code: it.code || "", message: String(it.message || "").replace(/\d{5,}/g, "#").slice(0, 100), chapterIds: [], names: [] };
        g.n++;
        if (it.chapterId && g.chapterIds.indexOf(String(it.chapterId)) < 0) g.chapterIds.push(String(it.chapterId));
        if (it.name && g.names.indexOf(it.name) < 0) g.names.push(it.name);
        groups.set(key, g);
      }
      const tail = Number(u.searchParams.get("tail") || 200);
      return json(res, 200, { total: all.length, groups: [...groups.values()].sort((a, b) => b.n - a.n), issues: all.slice(-tail) });
    }
    if (req.method === "GET" && u.pathname === "/api/runs") {
      const dir = RUNS_DIR;
      const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".log")).map(f => { const st = statSync(path.join(dir, f)); return { name: f, size: st.size, mtime: st.mtime.toISOString() }; }).sort((a, b) => (a.mtime < b.mtime ? 1 : -1)) : [];
      const active = runningInfo();
      return json(res, 200, { files, active: active ? { mode: active.mode, log: active.log || null } : null });
    }
    if (req.method === "GET" && u.pathname === "/api/runlog") {
      const name = path.basename(u.searchParams.get("file") || "");
      if (!name) return json(res, 400, { error: "缺少 file" });
      const f = path.join(RUNS_DIR, name);
      if (!existsSync(f)) return json(res, 404, { error: "日志不存在" });
      const tail = Number(u.searchParams.get("tail") || 300);
      return json(res, 200, { file: name, lines: tailLines(f, tail) });
    }
    if (req.method === "POST" && u.pathname === "/api/config") {
      const body = await readBody(req);
      const updates = {};
      for (const k of Object.keys(CONFIG_KEYS)) {
        if (!Object.prototype.hasOwnProperty.call(body, k)) continue;
        const v = String(body[k] == null ? "" : body[k]).trim();
        if (k === "DEEPSEEK_API_KEY" && !v) continue;
        if (!CONFIG_KEYS[k](v)) return json(res, 400, { ok: false, error: "参数不合法: " + k + "=" + v.slice(0, 20) });
        updates[k] = v;
      }
      if (!Object.keys(updates).length) return json(res, 400, { ok: false, error: "没有可保存的字段" });
      writeEnvFile(updates);
      return json(res, 200, { ok: true, saved: Object.keys(updates) });
    }
    if (req.method === "POST" && u.pathname === "/api/run") {
      const body = await readBody(req);
      const mode = String(body.mode || "");
      if (!MODES[mode]) return json(res, 200, { ok: false, error: "未知模式" });
      if (runningInfo()) return json(res, 200, { ok: false, error: "已有任务在运行，先停止或等它结束" });
      // 选择范围：scope=courses|quizzes|both → 通过环境变量传给 auto-all
      const extraEnv = {};
      const scope = String(body.scope || "");
      if (scope) {
        const cs = Array.isArray(body.courses) ? [...new Set(body.courses.map(String).filter(Boolean))] : [];
        const qs = Array.isArray(body.quizzes) ? [...new Set(body.quizzes.map(String).filter(Boolean))] : [];
        if (scope === "courses" && !cs.length) return json(res, 200, { ok: false, error: "请先勾选要刷的课程" });
        if (scope === "quizzes" && !qs.length) return json(res, 200, { ok: false, error: "请先勾选要刷的题目" });
        if (scope === "both" && !cs.length && !qs.length) return json(res, 200, { ok: false, error: "请先勾选课程或题目" });
        if (scope === "courses" || scope === "both") extraEnv.CX_ONLY_COURSES = cs.join(",");
        if (scope === "quizzes" || scope === "both") extraEnv.CX_ONLY_QUIZZES = qs.join(",");
      }
      let bs = await browserState();
      let ready = bs.alive && bs.loggedIn && !bs.loginPage;
      if (!bs.alive) {
        // 没开调试浏览器：自动启动 Edge（独立配置目录）并打开学习通
        const ob = await openBrowser();
        if (!ob.ok) return json(res, 200, { ok: false, error: ob.error || "浏览器启动失败" });
        // 等页面加载稳定（同一已登录页面连续保持 ~1.2s 才认为真的登录了，避开跳转登录页的瞬间）
        bs = await waitLoggedIn(15000);
        ready = bs.alive && bs.loggedIn && !bs.loginPage;
      }
      if (!ready) {
        // 已启动但没登录：确保学习通页面在地址栏打开，让用户手动登录
        if (bs.alive && !bs.pages.some(p => /chaoxing\.com/.test(p.url || ""))) {
          try { await fetch("http://127.0.0.1:" + bs.port + "/json/new?" + encodeURIComponent("https://i.chaoxing.com/"), { method: "PUT", signal: AbortSignal.timeout(3000) }); } catch {}
        }
        return json(res, 200, { ok: false, needLogin: true, browser: bs, error: bs.alive ? "浏览器已打开但还没登录学习通：请在浏览器窗口里登录，然后再点一次按钮" : "浏览器未就绪，请重试" });
      }
      return json(res, 200, startRun(mode, extraEnv));
    }
    if (req.method === "POST" && u.pathname === "/api/stop") {
      return json(res, 200, stopRun());
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    json(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log("学习通答题控制台已启动: http://" + (HOST === "0.0.0.0" ? "127.0.0.1" : HOST) + ":" + PORT);
  console.log("工作目录: " + HERE + "  (Ctrl+C 退出)");
});
