// CDP frame 级访问：跨域 iframe 也能读（不用 contentDocument）
export async function listFrames(send) {
  const { frameTree } = await send("Page.getFrameTree");
  const out = [];
  const walk = (node, depth) => {
    out.push({
      id: node.frame.id,
      parentId: node.frame.parentId || null,
      url: node.frame.url || "",
      name: node.frame.name || "",
      origin: node.frame.securityOrigin || "",
      depth,
    });
    for (const c of node.childFrames || []) walk(c, depth + 1);
  };
  walk(frameTree, 0);
  return out;
}

/** 在指定 frame 里执行 JS（跨域也可），返回 byValue 结果 */
export async function evalInFrame(send, frameId, expression) {
  const { executionContextId } = await send("Page.createIsolatedWorld", {
    frameId,
    worldName: "cx-probe",
    grantUniveralAccess: false,
  });
  const r = await send("Runtime.evaluate", {
    expression,
    contextId: executionContextId,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) return { __err: JSON.stringify(r.exceptionDetails).slice(0, 300) };
  return r.result.value;
}

/**
 * 用 DOM.getFrameOwner + getBoxModel 拿 frame 在主视口里的偏移（跨域也成立）
 * getBoxModel 返回的 quad 是主 frame 视口坐标
 */
export async function frameOffset(send, frameId) {
  try {
    const owner = await send("DOM.getFrameOwner", { frameId });
    const box = await send("DOM.getBoxModel", { backendNodeId: owner.backendNodeId });
    const q = box.model.content;                 // [x1,y1, x2,y2, x3,y3, x4,y4]
    return { x: Math.round(q[0]), y: Math.round(q[1]), w: Math.round(q[2] - q[0]), h: Math.round(q[5] - q[1]) };
  } catch (e) {
    return null;
  }
}

/**
 * 累加整条 frame 链的偏移，得到该 frame 相对主视口的位置
 * frames: listFrames() 的结果（含 id / parentId）
 */
export async function frameChainOffset(send, frames, frameId) {
  const byId = new Map(frames.map((f) => [f.id, f]));
  let cur = byId.get(frameId);
  let x = 0, y = 0;
  const chain = [];
  while (cur) {
    const o = await frameOffset(send, cur.id);
    if (!o) break;
    x += o.x; y += o.y;
    chain.push({ id: cur.id.slice(0, 8), url: cur.url.slice(0, 60), off: o });
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return { x, y, chain };
}

/** 在 frame 里求元素中心 -> 顶层视口坐标（逐层用 CDP 拿 frame 的偏移） */
export async function rectInFrame(send, frameId, selector, allOffset) {
  // 先把元素滚动到可见并拿它相对本 frame 视口的矩形
  const local = await evalInFrame(send, frameId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    void el.offsetHeight;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width/2, y: r.top + r.height/2, w: r.width, h: r.height };
  })()`);
  if (!local || local.__err) return local;
  return { ...local, viewport: { x: Math.round(local.x + (allOffset?.x || 0)), y: Math.round(local.y + (allOffset?.y || 0)) } };
}
