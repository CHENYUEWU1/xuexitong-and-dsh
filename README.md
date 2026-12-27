# 学习通接DSH（xuexitong-dsh）

> 关键词：学习通自动答题、超星章节测验、学习通测一测、学习通刷题、Chaoxing quiz automation、Xuexitong automation  
> 作者 GitHub：[@CHENYUEWU1](https://github.com/CHENYUEWU1) · 仓库：[github.com/CHENYUEWU1/xuexitong-and-dsh](https://github.com/CHENYUEWU1/xuexitong-and-dsh)

支持**所有课程、所有章节测验条目**：测一测、单元测验、章节测验、项目测试题、在线测试、非任务点等，视频不刷。  
自动读题、自动点选、自动填填空/简答、自动提交，并把每份结果写到 `done-log.jsonl`。

## 一句话刷题（全科目全题目）

浏览器登录学习通后直接运行：

```bash
node brush.mjs
```

它会自动完成三步：

1. `fetch-courses.mjs`：读取当前账号的**全部课程**
2. `scan2.mjs`：重新扫描**全部课程的章节测验**
3. `auto-all.mjs`：从第一门课开始按顺序做完所有未完成题目，直到输出 `BRUSH_ALL_DONE`

范围包括：**测一测、单元测验、章节测验、项目测试题、在线测试、非任务点**等统计页里的所有可做题。不会按科目挑，也不会做完一门就停。视频不刷；需要手机人脸采集的课程会打印 `COURSE_SKIP` 并继续其它课程。

只想做指定章节时才用 `run-list.mjs`。

## 主要功能

- 自动读取当前登录账号的课程卡 -> `courses.json`
- 自动扫描所有章节测验 -> `quiz-catalog.json`
- **字体加密解密**：抓取页面字体 -> 字形匹配 -> 读出真实题目
- **真实鼠标轨迹点击** + 点后校验，避免“点了没选上”
- **后台窗口也能工作**：开启 CDP focus emulation，切到别的窗口不会卡住
- **多窗口隔离**：不同账号/窗口用不同目录和端口，互不覆盖
- **重做待批阅测验**：自动点“修改答案”，不会把已选答案重复点掉
- **AI 多票作答**：DeepSeek 选择题多票；填空/简答单独文本模型
- **排序题 / 连线题**：下拉框按 AI 给出的顺序/对应字母填写并校验，提交前自动滚动到提交按钮
- **数学题**：图片里的 LaTeX -> 本地 SymPy 求导/积分验算
- 可复现的日志和成绩记录，方便排查问题

## 准备工作

- Windows 10/11
- Node.js **22 或以上**
- Python 3.10+
- Edge 或 Chrome
- DeepSeek API Key（自己的 key，仓库不提供）

```bash
pip install -r requirements.txt
cp .env.example .env
```

`.env` 最少填这一行：

```dotenv
DEEPSEEK_API_KEY=sk-你的key
```

首次使用生成字形缓存：

```bash
python build-fast-ref.py
```

> 该脚本使用 Windows 系统字体。macOS/Linux 需要修改 `build-fast-ref.py` 里的 `FONTS` 路径。

## 五分钟开始

### 1. 启动一个可调试的浏览器窗口

Windows Edge 示例：

```text
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" ^
  --remote-debugging-port=9333 ^
  --remote-allow-origins=* ^
  --user-data-dir="D:\cx-profile" ^
  "https://i.chaoxing.com/"
```

在打开的窗口里**手动登录学习通**。脚本不保存账号、密码、Cookie。

### 2. 读取课程（登录后执行）

```bash
node fetch-courses.mjs
```

看到类似输出即可：

```text
已写入 courses.json，共 18 门课程
  [0] 计算机网络技术
  [1] 高等数学
```

### 3. 扫描未完成测验

```bash
node scan2.mjs
```

会生成 `quiz-catalog.json`，并打印每门课有哪些测验、状态是什么。

### 4. 开始自动答题（全科目全题目）

PowerShell：

```powershell
$env:WRONG_RATIO = "0.08"
node brush.mjs
```

cmd：

```bat
set WRONG_RATIO=0.08
node brush.mjs
```

`WRONG_RATIO=0.08` 表示故意错约 8%，整体正确率控制在 90% 左右。  
不想故意错题就把这个变量删掉或设为 `0`。

`brush.mjs` 会自动先刷新课程和测验目录再开始。只想处理已扫描目录时可以直接 `node auto-all.mjs`。

如果想只做指定章节：

```bash
node run-list.mjs '["章节ID1","章节ID2"]'
```

## 成本控制（模型选择）

默认走 DeepSeek 的 `deepseek-flash` 并**显式关闭思考模式**，这是目前“正确率够用 + 单价最低”的组合（2026-12 官方价格，每 1M tokens）：

| 配置 | 输入（未命中 / 命中缓存） | 输出 | 结论 |
| --- | --- | --- | --- |
| **deepseek-flash 非思考**（本项目默认） | $0.15~0.30 / $0.003~0.006 | $0.60~1.20 | 推荐 |
| deepseek-flash 思考（API 不传参数时的默认） | 同上 | 同上 | 会先输出 reasoning tokens 且按输出价计费，实测约贵 2~4 倍 |
| deepseek-v4-pro | $0.66~1.32 / $0.022~0.044 | $1.98~3.96 | 输入约 4.4 倍、输出约 3.3 倍，普通课程题没必要 |

- 官方高峰时段：UTC 01:00–04:00、06:00–10:00（北京时间工作日 09:00–12:00、14:00–18:00），其余时间及周末全天**半价**。
- 代码已在 `lib/ai.mjs`、`lib/textai.mjs` 的请求体里写死 `thinking: {"type":"disabled"}`，默认 `CX_AI_MODEL=deepseek-flash`。**不要只改模型名而不关思考**，否则会自动进入默认的思考模式。
- `lib/ai.mjs` 的取值顺序：本地题库（`CX_API`）→ `ai-cache.json`（多票一致通过的答案缓存，重复题零成本）→ DeepSeek API。每次调用都会在 `ai-usage.jsonl` 记录输入/缓存命中/输出/推理 token，可自行核算花费。
- 选择题默认多票自洽：3 票（前两票一致时提前结束），≤3 题的小测 5 票保正确率。实测一道 4 选项单选题约 2 次调用、约 ¥0.0014（高峰）/ ¥0.0007（低峰）；单题成本只有千分之一元级，不建议为了省钱降票或换更弱的模型。
- `ai-cache.json`、`ai-usage.jsonl` 已在 `.gitignore` 中，属于本地运行数据。
- 查看累计用量与估算花费：`node cost-report.mjs`（读取 `ai-usage.jsonl`，按官方价目和高峰/低峰时段估算）。

## 重做待批阅测验

有些测验提交后会显示“待批阅”，结果页有“修改答案”：

```powershell
$env:CX_REDO = "1"
$env:WRONG_RATIO = "0.08"
node run-list.mjs '["章节ID1"]'
```

`CX_REDO=1` 只会点页面上的“修改答案”。如果结果页没有这个入口（例如已经完整批阅且没有“重做”按钮），脚本不会强行重做。

## 数学题

- **公式判断题**：题目图片的 `data` 属性里有 LaTeX 时，`math-answer.py` 会用 SymPy 求导/积分验算，并检查常见条件。
- **纯图片选择题**：如果图片只有 `src`、没有可读的 LaTeX，通用模型看不到图；可用视觉/人工确认后写入 `manual-answers.json`：

```json
{
  "章节ID": {
    "1": "D",
    "2": "A",
    "3": "BC"
  }
}
```

格式可参考 `manual-answers.example.json`。`manual-answers.json` 已被 `.gitignore` 忽略。

## 网页控制台（统计窗口 + 控制窗口）

脱离 DSH 后也能用：在项目目录运行 `node dashboard.mjs`（或双击 `start-panel.bat`），浏览器打开 <http://127.0.0.1:8790>。

- **控制台**：运行状态、当前目录的课程/测验完成进度、一键刷题 / 重新扫描 / 只做题 / 读取课程 / 停止，实时运行日志
- **运行记录**：`done-log.jsonl` 的分数、报错与筛选
- **成本统计**：调用次数、输入/缓存命中/输出/推理 tokens、按模型估算的 ¥ 花费；页头显示 DeepSeek 余额
- **日志**：`run-log.jsonl` 事件流（可按事件类型筛选）
- **报错**：`issues.jsonl` 分组 + 最近报错（含阶段、章节、题名）
- **设置**：模型、`WRONG_RATIO`、`CX_AI_VOTES`、`CX_CDP_PORT`、`CX_REDO`、`CX_API`、API Key → 写入 `.env`（下次启动生效，先备份为 `.env.bak`）

- **刷新课程+扫描**：`refresh.mjs`（= fetch-courses → scan2，只更新目录不做题）；控制台「控制台」页的「读取课程 + 扫描」和「选题刷题」页的「刷新课程并扫描」都跑它。只点「读取课程」只更新 courses.json，列表要再扫描才有。
- **选题刷题**：新标签页「选题刷题」列出当前目录的课程和全部章节测验（多选复选框），可「只刷选中的课」「只刷选中的题」「一起刷（课+题）」；已完成题目灰显跳过。等价命令行：`CX_ONLY_COURSES=0,1 node auto-all.mjs` / `CX_ONLY_QUIZZES=1219668750 node auto-all.mjs`。
- **浏览器管理**：页头显示浏览器/登录状态；点任一任务时若浏览器没开，会自动启动 Edge（独立配置目录 + 调试端口）并打开学习通；登录过期会提示在窗口里手动登录（不保存密码），登录后再点一次即可。也有独立的「打开浏览器 / 登录」按钮。
- 控制台默认只监听 `127.0.0.1`，可用环境变量 `DASH_PORT` / `DASH_HOST` 修改。网页里启动的任务日志保存在 `runs/`，运行状态记录在 `dash-run.json`（都在 .gitignore 中）。

## 一键安装（Windows）

下载仓库（或 Releases 里的 zip）解压后：

1. 双击 `一键安装.bat`（即 `install.ps1`）：检查 Node ≥ 22 / Python ≥ 3.10、`pip install -r requirements.txt`、生成 `fast-ref/` 字形缓存、创建 `.env`，可直接粘贴 API Key
2. 按脚本提示，用独立配置目录启动 Edge 并手动登录学习通
3. 双击 `start-panel.bat` 打开控制台 <http://127.0.0.1:8790>

## 多账号 / 多窗口（重要）

**每个账号或每个窗口用一份独立目录、独立端口。**

例如：

```text
cx-answer-window1/   -> CX_CDP_PORT=9333
cx-answer-window2/   -> CX_CDP_PORT=9334
```

启动第二个窗口时改端口：

```text
msedge.exe --remote-debugging-port=9334 --user-data-dir="D:\cx-profile-2" ...
```

第二个目录里的 `.env`：

```dotenv
CX_CDP_PORT=9334
```

不要多个窗口共用同一个脚本目录，否则 `done-log.jsonl`、`quiz-decoded.json`、`courses.json` 会互相覆盖。

## 怎么看运行是否正常

正常情况下日志会出现：

```text
quizzes: 27
verified 27 questions
clicked submit
confirmed dialog frame 0
=> score=90
```

- `score=null`：测验里有简答/填空，进入“待批阅”，不是失败
- `ERROR VERIFY_FAIL`：有一道题选项结构异常，脚本不会强行提交
- `ERROR ANTISPIDER_OR_LOGIN`：登录失效或出验证码，需要人工处理

## 运行日志与报错排查

- `run-log.jsonl`：事件流（`run_start` / `quiz_start` / `quiz_result` / `run_end` / `issue`），每行一个 JSON。
- `issues.jsonl`：只记报错，含 `stage`（navigate / read-quiz / ai-solve / answer / verify / submit / result）、`code`、`message`、`stack`，以及 `course` / `name` / `chapterId` / `quizUrl` 上下文。
- `err-artifacts/`：`VERIFY_FAIL` 时自动保存题目区 HTML 与期望/实际选项状态（`verify-fail-<章节>-<时间>.html/.json`），用于复现页面结构问题。
- 查看汇总：`node log-report.mjs`（按错误类型分组 + 最近 10 条；`--all` 查看全部）。
- 以上文件都在 `.gitignore` 中，不会上传 GitHub。
- 常见错误码：`VERIFY_FAIL` 点选后校验不通过（选项结构异常/没点中）；`TEXT_VERIFY_FAIL` 填空/简答没写进去；`ANTISPIDER_OR_LOGIN` 登录失效或验证码，需要人工处理；`NO_QUIZ_FRAME` 找不到测验 iframe。

## 常见问题

**浏览器打不开或脚本说找不到页面**  
确认浏览器带 `--remote-debugging-port=9333` 启动，且已在窗口里登录 `i.chaoxing.com`。

**运行提示没有 `fast-ref` 缓存**  
先执行 `python build-fast-ref.py`。

**后台窗口不动 / 切到别的窗口就停**  
仓库已经给每个浏览器连接启用了 `Emulation.setFocusEmulationEnabled`，修改 `lib/browser.mjs` 时不要删掉这一行。

**做一半网页刷新了，答案没了**  
通常是还没提交就被重新开始。不要在一份测验答题过程中重启脚本；确认日志出现 `verified` 和 `clicked submit`，或进入结果页“待批阅”后再切换。多窗口时请各自使用独立目录，等待一份完成再做下一份。

**填空题判错**  
填空通常按关键词严格判分，答案尽量短，只写术语本身。

**简答题显示 0 分**  
简答题要老师批阅，系统会先显示待批阅或 0 分，不是脚本没提交。

**纯图片数学题不会做**  
把视觉确认后的答案写进 `manual-answers.json`，或在后续提问里手动补充。

**脚本报 `VERIFY_FAIL`**  
说明页面选项缺失/合并/结构异常，不要强行提交；可以跳过该章节或人工做题。

**某门课提示 `COURSE_SKIP`**
常见原因是该课程要求先在手机 App 完成人脸信息采集，网页端无法进入。脚本会跳过该课程并继续其它课程；人脸/验证码环节需要人工处理。

## 隐私

本仓库不包含，也不应提交：

- DeepSeek API Key 或其它凭证
- 学习通账号、密码、Cookie
- `courses.json`、`quiz-catalog.json`、`done-log.jsonl`
- `manual-answers.json`（个人做题记录）
- `*.log`、截图、`quiz-decoded.json`、`quiz-raw.json`
- 字体缓存 `fast-ref/`、`font-*.ttf`、`font-map-*.json`

这些路径都已写入 `.gitignore`。分享给他人前，请不要手动把自己的 `.env` 或日志打包进去。

## 免责声明

详见 [DISCLAIMER.md](DISCLAIMER.md)。简要说明：

- 本项目仅用于个人学习、技术研究与交流，使用者应自行确认并遵守所在学校/机构规定及适用法律法规；
- 请勿用于代考、欺诈、未经授权访问、绕过人脸识别或验证码等违法用途；
- 本项目按“现状”提供，不保证可用性；账号、密码、Cookie、API Key、作业成绩等隐私信息请勿上传到仓库、issue 或公开日志。

## License

MIT
