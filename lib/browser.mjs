/**
 * 常驻浏览器连接层 —— 不启动、不关闭任何浏览器进程
 *   浏览器由外部常驻: msedge --remote-debugging-port=9333 --user-data-dir=<profile-dir>
 *   本模块只做「找到/打开标签页 + 建 WebSocket + 发 CDP 命令」
 */
import "../loadenv.mjs";
const PORT = Number(process.env.CX_CDP_PORT || 9333);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rand = (a, b) => a + Math.random() * (b - a);

async function httpJson(path) {
  let r;
  try { r = await fetch(`http://127.0.0.1:${PORT}${path}`); }
  catch { throw new Error(`BROWSER_NOT_RUNNING: 浏览器调试端口 ${PORT} 未就绪。请先在控制台点「打开浏览器 / 登录」，或运行 start-panel.bat 并登录学习通`); }
  return r.json();
}

/** 列出所有页面标签 */
export async function pages() {
  const list = await httpJson("/json/list");
  return list.filter((t) => t.type === "page");
}

/** 复用或新建标签页（已有匹配 URL 的就不新开） */
export async function ensureTab(urlFilter, urlToOpen) {
  let list = await pages();
  let hit = list.find((t) => urlFilter && t.url.includes(urlFilter));
  if (hit) return hit;
  if (!urlToOpen) return list[0] || null;

  // 用 CDP 浏览器级接口开新标签（PUT）
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(urlToOpen)}`, { method: "PUT" });
    const t = await r.json();
    if (t && t.id) { await sleep(1200); return t; }
  } catch {}
  // 退化：用已有页导航
  const cur = (await pages())[0];
  if (!cur) throw new Error("没有可用标签页");
  const conn = await attachTo(cur);
  await conn.send("Page.navigate", { url: urlToOpen });
  await sleep(1500);
  return cur;
}

/** 连接到一个标签页 */
export async function attachTo(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pend.delete(i); rej(new Error("cdp timeout: " + method)); }, 30000);
    pend.set(i, (m) => {
      clearTimeout(t);
      m.error ? rej(new Error(method + " → " + JSON.stringify(m.error))) : res(m.result);
    });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  // 后台/被遮挡窗口也要能接收 CDP 输入
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  // 事件订阅：CDP 的 Network.* / Page.* 事件走这里
  const listeners = [];
  const rawOnMessage = ws.onmessage;
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.method) for (const fn of listeners) { try { fn(m); } catch {} }
    } catch {}
    if (rawOnMessage) rawOnMessage(e);
  };
  const on = (fn) => { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; };

  const close = () => { try { ws.close(); } catch {} };   // 只断 WS，不关页面
  return { send, close, page, on, ws };
}

/** 一步到位：连到目标标签（不新建、不关闭） */
export async function attach(urlFilter) {
  const list = await pages();
  if (!list.length) throw new Error("浏览器没有标签页，检查 9333 端口实例是否在跑");
  const page = (urlFilter && list.find((t) => t.url.includes(urlFilter))) || list.find((t) => /studentstudy/.test(t.url)) || list[0];
  const conn = await attachTo(page);
  return conn;
}

export async function evalTop(send, expr) {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __err: JSON.stringify(r.exceptionDetails).slice(0, 300) };
  return r.result.value;
}

/** 拟人点击：贝塞尔 + 过冲回正 + 压力值 */
export async function humanClick(send, x, y, opts = {}) {
  const mx = (a, b, extra = {}) => send("Input.dispatchMouseEvent", {
    type: "mouseMoved", x: Math.round(a), y: Math.round(b),
    button: "none", buttons: 0, pointerType: "mouse", force: 0, ...extra,
  });
  const from = opts.from || { x: x - rand(130, 330), y: y - rand(80, 190) };
  await mx(from.x, from.y);

  const steps = 14;
  const over = { x: x + (x - from.x) * 0.05 + rand(-5, 5), y: y + (y - from.y) * 0.05 + rand(-5, 5) };
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    await mx(from.x + (over.x - from.x) * e + rand(-2, 2), from.y + (over.y - from.y) * e + rand(-2, 2));
    await sleep(rand(7, 19));
  }
  for (let i = 1; i <= 3; i++) {
    await mx(over.x + (x - over.x) * i / 3, over.y + (y - over.y) * i / 3);
    await sleep(rand(28, 65));
  }
  await sleep(rand(110, 280));

  await send("Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1,
    pointerType: "mouse", force: 0.5,
  });
  await sleep(rand(45, 95));
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1,
    pointerType: "mouse", force: 0,
  });
  await sleep(rand(60, 140));
}
