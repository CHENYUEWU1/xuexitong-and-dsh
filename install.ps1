# 一键安装：检查 Node / Python，安装依赖，准备 .env，生成字形缓存，并打印启动方式
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  学习通答题控制台 · 一键安装 (Windows)" -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host "[X] 未找到 Node.js（需要 >= 22）。请先到 https://nodejs.org/ 安装。" -ForegroundColor Red; exit 1 }
$nv = (& node -p "process.versions.node").Trim()
Write-Host "[OK] Node.js $nv" -ForegroundColor Green
if ([int]($nv.Split('.')[0]) -lt 22) { Write-Host "[!] Node 版本低于 22，内置 WebSocket 需要 Node 22+，请升级。" -ForegroundColor Yellow }

$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) { Write-Host "[X] 未找到 Python（需要 3.10+）。请先安装 Python 并勾选 Add to PATH。" -ForegroundColor Red; exit 1 }
Write-Host "[OK] Python $(& python --version 2>&1)" -ForegroundColor Green

Write-Host "[..] 安装 Python 依赖 (requirements.txt) ..." -ForegroundColor Cyan
& python -m pip install -q -r requirements.txt
if ($LASTEXITCODE -ne 0) { Write-Host "[!] pip 安装失败，请手动执行: python -m pip install -r requirements.txt" -ForegroundColor Yellow }

if (-not (Test-Path ".env")) {
  if (Test-Path ".env.example") { Copy-Item ".env.example" ".env" } else { New-Item -ItemType File -Path ".env" | Out-Null }
  Write-Host "[OK] 已从 .env.example 创建 .env" -ForegroundColor Green
}
$envText = Get-Content ".env" -Raw -ErrorAction SilentlyContinue
if ($envText -match "sk-your-key-here" -or $envText -notmatch "DEEPSEEK_API_KEY\s*=\s*sk-") {
  $key = Read-Host "请粘贴 DeepSeek API Key（直接回车=稍后在控制台设置里填）"
  if ($key) {
    $envText = [regex]::Replace($envText, "(?m)^DEEPSEEK_API_KEY=.*$", "DEEPSEEK_API_KEY=$key")
    if ($envText -notmatch "DEEPSEEK_API_KEY=") { $envText += "`nDEEPSEEK_API_KEY=$key`n" }
    Set-Content ".env" $envText -NoNewline -Encoding UTF8
    Write-Host "[OK] 已写入 DEEPSEEK_API_KEY" -ForegroundColor Green
  }
}

if (-not (Test-Path "fast-ref/chars.json")) {
  Write-Host "[..] 首次生成字形匹配缓存 fast-ref/（约 1 分钟）..." -ForegroundColor Cyan
  & python build-fast-ref.py
  if ($LASTEXITCODE -ne 0) { Write-Host "[!] 字形缓存生成失败：仅影响字体加密题，非加密题仍可运行。" -ForegroundColor Yellow }
} else {
  Write-Host "[OK] 字形缓存 fast-ref/ 已存在" -ForegroundColor Green
}

Write-Host ""
Write-Host "安装完成！" -ForegroundColor Green
Write-Host "  1. 启动可调试浏览器（Edge 示例）：" -ForegroundColor Cyan
Write-Host '     msedge.exe --user-data-dir="C:\Users\<你>\AppData\Local\cx-edge" --remote-debugging-port=9333 --remote-allow-origins=* --start-maximized https://i.chaoxing.com/'
Write-Host "  2. 在浏览器里登录学习通" -ForegroundColor Cyan
Write-Host "  3. 双击 start-panel.bat 打开网页控制台：http://127.0.0.1:8790" -ForegroundColor Cyan
Write-Host "     （设置里可填 API Key / 切模型 / 看日志、报错、token 成本、运行记录）"
Write-Host ""
