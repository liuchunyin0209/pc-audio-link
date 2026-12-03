@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js，请先安装 Node.js 18 或更高版本，并加入 PATH
  pause
  exit /b 1
)

if not exist "server\node_modules" (
  echo [1/3] 首次运行，安装信令服务依赖...
  call npm.cmd install --prefix server --no-audit --no-fund
  if errorlevel 1 goto fail
)

if not exist "desktop\node_modules\electron" (
  echo [2/3] 首次运行，安装桌面端依赖，Electron 约 100MB，请耐心等待...
  call npm.cmd install --prefix desktop --no-audit --no-fund
  if errorlevel 1 goto fail
)

if not exist "node_modules\concurrently" (
  echo [3/3] 安装根目录依赖...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto fail
)

echo.
echo 正在启动：信令服务 + 公网隧道 + 桌面端（自动填入地址）...
echo 关闭桌面端窗口或按 Ctrl+C 可停止全部进程。
echo.
call node scripts\launch.js
goto done

:fail
echo.
echo [错误] 依赖安装失败，请检查网络后重试
pause
exit /b 1

:done
endlocal
