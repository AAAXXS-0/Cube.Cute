@echo off
setlocal
cd /d "%~dp0" || exit /b 1

node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(+(major < 22 || major === 22 && minor < 18))" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.18 or newer, then run this script again.
  if /i not "%~1"=="--no-open" pause
  exit /b 1
)

node -e "fetch('http://127.0.0.1:4178/api/study-markdown-connections', { signal: AbortSignal.timeout(1000) }).then(async r => process.exit(r.ok && Array.isArray((await r.json()).connections) ? 0 : 1)).catch(() => process.exit(1))" >nul 2>&1
if not errorlevel 1 (
  if /i not "%~1"=="--no-open" start "" "http://127.0.0.1:4178/"
  exit /b 0
)

if not exist "node_modules\.bin\vite.cmd" (
  call npm.cmd ci
  if errorlevel 1 goto failed
)

if /i "%~1"=="--no-open" (
  call npm.cmd start
) else (
  call npm.cmd start -- --open
)
if errorlevel 1 goto failed
exit /b 0

:failed
echo Could not start the Markdown editor. See the error above.
if /i not "%~1"=="--no-open" pause
exit /b 1
