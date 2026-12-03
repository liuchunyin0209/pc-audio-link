# tools 目录

打包便携版 exe 时会把这里的 `cloudflared.exe` 一起打进去（见 `scripts/pack.js`）。

该二进制体积较大（约 50MB），**不纳入 Git 仓库**，需要时自行放入：

- 已安装 cloudflared：从 `C:\Program Files (x86)\cloudflared\cloudflared.exe` 复制过来；
- 未安装：下载官方发布包，把 `cloudflared-windows-amd64.exe` 改名为 `cloudflared.exe` 放到本目录；
  下载页：https://github.com/cloudflare/cloudflared/releases/latest

不放入也能正常使用：程序会依次从系统 PATH、winget 安装目录查找 cloudflared，找不到时自动降级到 SSH 隧道（serveo / localhost.run）。
