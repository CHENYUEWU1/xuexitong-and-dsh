# 交接文档（给下一个 AI / 维护者）

## 0. 用户说“刷题”时的默认行为（必须遵守）

用户已明确授权：**听到“刷题”，不要问做哪门课、不要只做计算机网络/高数/某一章，不要每份停下确认。**

直接运行：

```bash
node brush.mjs
```

默认语义是：

- 当前登录账号的所有课程
- 所有章节测验条目：测一测、单元测验、章节测验、项目测试题、在线测试、非任务点等
- 自动提交，不停顿；连续跑到输出 `BRUSH_ALL_DONE`
- 不刷视频
- 人脸采集课程会 `COURSE_SKIP`，其它课程继续
- 登录失效或验证码出现时停止，让用户人工处理

前提：浏览器已登录学习通且调试端口可用。每个账号/窗口使用独立目录和端口；不要同时跑同一目录。


## 1. 目录与入口

```text
fetch-courses.mjs   登录后读取课程卡片 -> courses.json
scan2.mjs           遍历课程统计页 -> quiz-catalog.json
brush.mjs           一键全科目全题目：fetch-courses -> scan2 -> auto-all
auto-all.mjs        按目录顺序处理所有课程的所有未完成测验
run-list.mjs        按指定 chapterId 列表处理
quiz-one.mjs        单份测验全流程：打开 -> 关闭 -> 作业 -> 校验 -> 提交
lib/browser.mjs     CDP 连接 + humanClick 拟人鼠标轨迹
lib/frames.mjs      frame 树遍历与跨域执行
lib/ai.mjs          DeepSeek 多票单选题/固定答案 + 本地题库
lib/textai.mjs      填空/简答文本模型
grab-font.mjs       提取题目字体 base64 与原始文本
match-fast.py       用 fast-ref 缓存做字形匹配
build-fast-ref.py   生成 fast-ref/ 缓存（首次运行一次）
read-quiz.mjs       读题并解密 -> quiz-decoded.json
decode.mjs          用 font-map-v3.json 解码
math-answer.py      数学公式 LaTeX -> SymPy 判定
```

## 2. 数据文件（不提交）

- `courses.json`：当前账号的课程与 cpi；**账号私有**
- `quiz-catalog.json`：统计页抓到的测验名称、状态、chapterId
- `done-log.jsonl`：每份测验的成绩或错误；`auto-all` 用它跳过已完成
- `manual-answers.json`：可选的章节级人工答案覆盖
- `fast-ref/`：字形匹配缓存（体积大）

不同账号/不同窗口必须隔离工作目录与端口；不要把同一份脚本目录同时用于两个浏览器窗口，否则 `done-log.jsonl`、`quiz-decoded.json` 会互相覆盖。

## 3. 一份测验的流程（quiz-one.mjs）

1. 导航到 studentstudy 章节页，等待 frame 树
2. 在顶部 `.prev_ul li` 里找「测一测 / 测验 / 测试 / 习题」等 tab（有些课把测验放在「习题及解析」）
3. 点击 tab，找到 `/doHomeWorkNew/` 或结果页 frame
4. 如果结果页显示「待批阅」且有「修改答案」：
   - `CX_REDO=1` 时真实点击「修改答案」，等出现「待完成」
   - 否则视为已完成并跳过
5. `grab-font` → `match-fast` → `read-quiz`（没有嵌入字体的页面会走 raw text 兜底）
6. 读 `quiz-decoded.json`；数学图片公式交给 `math-answer.py`；人工覆盖优先
7. AI 作答；`WRONG_RATIO` 控制故意错题比例；`N<=3` 不故意错
8. 真实鼠标点击选项；重做场景先读当前已选状态，只补点缺失项，避免把已选答案点掉
9. 校验已选；提交；在顶层 frame 确认「确认提交」；等分数/待批阅

## 4. 已踩过的坑（不要重复调试）

### 字体加密
题目用 `font-cxsecret` 随机映射；必须用 `grab-font.mjs` 抓 base64 字体，再用 `match-fast.py` 做字形比对。
部分页面没有嵌入字体（`grab-font` 报没提取到字体），此时不要报错退出，继续 `read-quiz` 的 raw text 兜底即可。

### 入口 tab
不同课程名称不一样：`1教学导学/2测试`、`3测一测`、`5习题及解析` 都可能是入口。
只从 `.prev_ul li` 选；不要退回到全页 `li`，否则会误点目录里的「单元测试」跳到别的章节。

### 修改答案
待批阅测验的结果页有「修改答案」。点击后同一 iframe 会变成「待完成」。
重做时页面会保留上次答案；点击循环必须先读 `readState()`：
- 多选只取消多余项、补点缺失项
- 已选中的选项不要重复点（会被 toggle 掉）
- 单选题只点目标选项

### 多空 UEditor
多空填空题的编辑器初始 `.textDIV` 是 `display:none`，直接找 iframe 会没有坐标。
先点该空对应的 `.blankItemInp` 占位区，再点显示的 iframe，Ctrl+A → Delete → `Input.insertText`。

### 排序题 / 连线题（下拉框）
- 题干含【排序题】：选项在 `.sortQuesOption li`，答案要填到 `.sortQuesSelect select`（chosen 下拉框）里；排序输入保存原顺序，不能按字母表 sort。
- 题干含【连线题】：第一组在 `.firstUlList li`、第二组在 `.secondUlList li`，按第一组顺序把对应字母填进 `.thirdUlList/lineOption select`。
- 这两类页面的「提交」按钮在 iframe 很下方（y 可到 3000+），直接按坐标点会落空；quiz-one 现在先 `scrollIntoView` 提交按钮再点。
- 排序题 AI 可能把顺序排错（三步上篮步骤 得了 0 分，已提交且页面没有重做入口）。

### 数学题
- 图片 `img.ant-latex-moudle` / `img[data]` 的 data 是 URL 编码的 JSON 字符串，解码后是 LaTeX
- `math-answer.py` 用 SymPy 验算；常见坑：`sec^{2}` 缺反斜杠、`ln a` 无空格、条件 `(a>0,a≠1)` 等
- 纯图片题干（只有 src、没有 data）无法文本化：用视觉读题后写 `manual-answers.json`
- 已判分且没有「重做」按钮的测验无法重做

### 后台窗口
Chromium 在窗口失去焦点时可能不投递 CDP 鼠标事件，表现为切到另一个窗口后脚本“卡住”。
`lib/browser.mjs` 的 `attachTo()` 已对每个 page 调用 `Emulation.setFocusEmulationEnabled`，因此后台窗口也能继续点击/输入；不要删掉这段。

### 人脸采集课程
有些课程统计页的“查看”会打开 `stucoursemiddle`，页面提示“人脸信息采集”，不会出现 `studentstudy`。`auto-all.mjs` 现在会捕获这种情况、打印 `COURSE_SKIP` 并继续下一门课；不要尝试绕过人脸/验证码。

### 其它
- 提交确认弹窗在顶层 frame，不在测验 iframe
- 少对一题可能 0 分（小测按题计分），目标正确率用 `WRONG_RATIO=0.08` 左右
- 遇到验证码/登录页要停止，不要硬刷
- 不要频繁 reload，容易触发反爬

## 5. 常用运行参数

```bash
CX_CDP_PORT=9333
WRONG_RATIO=0.08
CX_REDO=1
CX_AI_MODEL=deepseek-flash
```

## 5.1 成本控制（模型选择与用量，2026-12 实测）

- **默认配置**：`CX_AI_MODEL=deepseek-flash` + 请求体显式 `thinking: {"type":"disabled"}`。
  `deepseek-flash` 不传参数时**默认开思考模式**（实测一次多出 88 reasoning tokens，按输出价计费，整体约贵 2~4 倍）；`lib/ai.mjs`、`lib/textai.mjs` 已写死 disabled，不要删。
- **价格（每 1M tokens，美元）**：deepseek-flash 输入缓存命中 $0.003/$0.006（低峰/高峰）、未命中 $0.15/$0.30、输出 $0.60/$1.20；deepseek-v4-pro 分别为 $0.022/$0.044、$0.66/$1.32、$1.98/$3.96（输入约 4.4 倍、输出约 3.3 倍，普通课不需要）。
- **高峰时段**：UTC 01:00–04:00、06:00–10:00（北京时间工作日 09:00–12:00、14:00–18:00）；其余时间及周末全天半价。大批量放到晚上/午休更省。
- **实测单价**：一道 4 选项单选题、3 票自洽（前两票一致提前结束）= 2 次调用，622 输入（128 命中缓存）+ 43 输出，约 ¥0.0014（高峰）/ ¥0.0007（低峰）。全量几十份测验通常不到 1 元。
- **省钱机制**：`lib/ai.mjs` 先查本地题库 `CX_API` → 再查 `ai-cache.json`（多票一致通过的答案才缓存，重复题零成本）→ 最后才调 API；每次调用写 `ai-usage.jsonl`（prompt/cached/miss/out/reasoning）。两者都在 `.gitignore` 里。
- **投票策略**：3 票（前两票一致提前结束）；`qs.length <= 3` 的小测用 5 票保正确率。单题成本千分之一元级，不建议为省钱降票或换更弱模型；旧别名 `deepseek-chat` 目前仍映射到 flash 非思考，但官方已说明以后会弃用。
- **扫描教训（scan2.mjs 已改为数据接口）**：统计页默认只渲染「已完成」第 1 页（16 条），DOM 点分页/筛选在后台标签页会被节流、时灵时不灵。现在 scan2 直接通过 CDP 取浏览器 cookie，在 Node 侧请求 `https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/tests/data?...&page=N&pageSize=50&status=0`（pageSize 上限 50，按 totalPage 翻页），拿到全部章节测验与真实状态。曾因此把 61 题看成只剩 16 题全完成。

## 5.2 运行日志（排错/改脚本用）

- `lib/runlog.mjs`：统一日志模块。`logEvent(type, fields)` 写 `run-log.jsonl`；`logIssue(stage, err, ctx)` 写 `issues.jsonl`（并打印 `[ISSUE]` 到 stderr）；`saveArtifact(name, content)` 写 `err-artifacts/`。
- `quiz-one.mjs`：`runOneQuiz()` 外层包了 try/catch，失败时记录当前阶段（navigate/read-quiz/ai-solve/answer/verify/submit/result）、chapterId、courseId、quiz iframe 地址；`VERIFY_FAIL` 时把题目区 HTML 与期望/实际选项写进 `err-artifacts/`。
- `auto-all.mjs`：每份测验的 `quiz_start / quiz_result` 与 `run_start / run_end` 都进 `run-log.jsonl`；失败时再带 course/name/chapterId 记一条 issue。
- 汇总查看：`node log-report.mjs`（`--all` 看全部）。日志与 err-artifacts 不进 Git。

## 5.3 网页控制台 + 一键安装

- `dashboard.mjs`：无依赖 Node HTTP 控制台（默认 http://127.0.0.1:8790，`DASH_PORT` 可改）。接口：`/api/state`、`/api/cost`、`/api/balance`、`/api/records`、`/api/events`、`/api/issues`、`/api/runs`、`/api/runlog`、`/api/config`、`/api/run`、`/api/stop`。网页可设置模型/票数/错题比例/端口/API Key，启动/停止 brush|scan|auto-all|fetch，看日志、报错、token 成本与运行记录；页头带 DeepSeek 余额。网页启动的任务日志在 `runs/`，状态在 `dash-run.json`。
- `install.ps1` + `一键安装.bat`：检查 Node/Python、pip 安装依赖、生成 fast-ref、创建 .env、可写 API Key。
- `start-panel.bat`：启动控制台并自动开浏览器。
- 刷新目录（v2.3.5）：`refresh.mjs` = fetch-courses → scan2（不做题），控制台 mode=refresh 调用；修复「读取课程后选题列表还是旧的」：选题列表来自 quiz-catalog.json，必须扫一次才会变。
- 选题刷题（v2.3.4）：控制台「选题刷题」标签（`/api/catalog`）按课程/题目多选；按钮分别调用 `POST /api/run {mode:"auto-all",scope:"courses|quizzes|both",courses:[idx],quizzes:[chapterId]}`，服务端转成 `CX_ONLY_COURSES` / `CX_ONLY_QUIZZES` 环境变量；`auto-all.mjs` 的 todo 过滤改为「已完成或 doneSet 跳过 → 若有过滤器则只保留选中课程的所有行 + 选中 chapterId 的行」。已完成题目在列表里 disabled。
- 浏览器管理（v2.3.3）：`/api/browser`、`/api/browser/open`；`/api/run` 前自动检查 CDP 端口 → 没开就自动启动 Edge（`CX_BROWSER_PATH`/`CX_PROFILE_DIR` 可配，默认 kept-edge）并打开学习通 → 未登录返回 `needLogin` 提示（不保存密码，需窗口内手动登录）；run 日志出现 LOGIN_EXPIRED/ANTISPIDER/NO_CHAOXING_COOKIES 时控制台顶部提示重新登录。
- 安全：默认只监听 127.0.0.1；`DASH_HOST=0.0.0.0` 才会对局域网开放（不建议暴露公网）。

## 6. 隐私

提交前确认不包含 `.env`、`courses.json`、`quiz-catalog.json`、`done-log.jsonl`、`manual-answers.json`、截图、日志、字体缓存或任何账号信息。

## 7. 免责声明与隐私

完整免责声明见仓库根目录 `DISCLAIMER.md`。不要提交或外传 `.env`、`courses.json`、`quiz-catalog.json`、`done-log.jsonl`、`manual-answers.json`、Cookie、截图、日志或任何账号信息。
