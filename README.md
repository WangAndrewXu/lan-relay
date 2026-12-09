# 互传站

互传站是在 Windows 和 Mac 之间传输文字与文件的自托管网页应用。一台电脑运行服务，两台电脑使用浏览器加入同一个会话。历史和附件存放在主机上，另一台电脑可以稍后上线领取。

## 快速开始

主机需要 [Node.js 22 或更新版本](https://nodejs.org/)，客户端只需要现代浏览器。项目没有第三方 npm 依赖。

```sh
git clone https://github.com/WangAndrewXu/lan-relay.git
cd lan-relay
npm start
```

Windows 也可以双击 `start-windows.bat`。主机打开 `http://localhost:8787`，同一 Wi‑Fi 或局域网内的另一台电脑打开终端显示的局域网地址。两端首次进入时都需要输入终端显示的连接码。传输期间请让主机保持开机并运行服务。

如果 Windows 弹出防火墙提示，只在你信任的家庭网络上允许 Node.js 访问 **专用网络**。如果窗口列出多个地址，使用连接到同一 Wi‑Fi 或有线网络的地址。MacBook 无法打开时，请确认两台电脑在同一局域网，并且没有连到隔离设备的访客 Wi‑Fi。

## 跨网络访问

Windows 可以继续运行互传站。两台电脑通过 Tailscale 连入同一个私人网络后，MacBook 可以用 HTTPS 打开互传站，即使两台电脑接在不同网络上。文件和历史仍保存在 Windows 上。此方式无需在路由器上转发端口。

1. 在 Windows 和 MacBook 上安装 [Tailscale](https://tailscale.com/download)，用同一个账号登录，确认两台设备均显示在线。
2. 如果 Windows 已经开着互传站，先关闭它。双击 **start-windows-private.bat**，让服务只监听 Windows 本机的 `127.0.0.1:8787`。保持启动窗口开启。
3. 在 Windows 的 PowerShell 中运行下面的命令。首次使用时，按 Tailscale 提示启用 HTTPS。

   ```powershell
   tailscale serve --bg http://127.0.0.1:8787
   ```

4. 在 MacBook 的浏览器中打开命令显示的 `https://…ts.net` 地址，输入互传站窗口里的连接码。专用启动窗口会显示启用 Serve 后要访问的地址。可用 `tailscale serve status` 确认 Serve 是否已启用。

Windows 需要保持开机并运行互传站。退出互传站后，重新双击专用启动脚本即可恢复访问。更多选项见 [Tailscale Serve 文档](https://tailscale.com/docs/reference/tailscale-cli/serve)。

## Windows 后台启动器

在 Windows PowerShell 中运行 `./windows-launcher/build.ps1`，使用 Windows 自带的 .NET Framework 4.x C# 编译器生成 `windows-launcher/LanRelay.exe`。保留启动器和源代码目录的相对位置。双击启动器后，服务会在后台监听本机 `127.0.0.1:8787` 并打开默认浏览器。要通过局域网直连其他设备，请使用 `start-windows.bat`。后台模式生成的连接码同样可以在主机的数据目录中查看。

## 发送和接收

- 粘贴文字后按 **Enter** 发送，按 **Shift + Enter** 换行，也可以点 **发送**。收到文字后点 **复制**。
- 把文件拖到对话区域，看到「松开鼠标添加文件」后放下，也可以点 **添加文件**。确认待发送文件后按 **Enter** 或点 **发送**。一次可选多个文件，单个文件最多 10 GB。收到后点 **下载**。
- 另一台电脑可以稍后打开页面领取文件。重启主机服务后，传输历史仍会保留。

## 会话和删除

- 每次在浏览器打开或刷新页面都会开启一个新会话。也可以点左侧的 **＋ 新会话**。发出第一条文字或文件后，会话才会保存并显示在另一台电脑上。关闭或刷新页面时，未发送过内容的新会话会丢弃。两台电脑点同一个已保存的会话即可继续互传。其他会话收到新消息时会出现圆点。升级前的记录在 **历史记录** 会话里。
- 点右上角的 **重命名** 可以为会话命名。已保存会话的名称会同步到另一台电脑。给新会话起的名字会随第一条记录一起保存。
- 点一条文字或文件旁的 **删除** 可以删单条记录。点右上角 **删除会话** 可以删除整个会话及其记录。Windows 和 MacBook 都能操作，确认后两端会同步移除记录。
- 已删除的文字和附件在主机硬盘保留 30 天，之后由互传站自动清理。主机在到期时关机或互传站未运行时，下次启动会清理到期内容。用户已下载到其他位置的文件由浏览器和操作系统管理。

## 配置和存储

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `PORT` | `8787` | 服务监听端口 |
| `LAN_RELAY_HOST` | `0.0.0.0` | 默认接受局域网 IPv4 连接。设为 `127.0.0.1` 可仅监听主机 |
| `LAN_RELAY_DATA` | Windows 为 `%LOCALAPPDATA%\LanRelay`，macOS 和 Linux 为 `~/.lan-relay` | 连接码、会话、附件和已删除内容的存储目录 |

- 请在信任的局域网内使用默认 HTTP，跨网络使用上文的 Tailscale Serve HTTPS。避免通过路由器转发端口或使用 Tailscale Funnel。
- 连接码相当于共享密码。使用同一连接码的设备都可以读取和删除全部会话，并能访问附件。更换连接码时，先停止服务并移走数据目录中的 `connection-code`，重启后会生成新码，原有浏览器登录随即失效。
- 每个数据目录只应由一个服务进程使用。备份时先停止服务，再复制整个数据目录，并妥善保管备份。异常退出后若 `staging` 中仍有临时上传，可在服务停止时清理该目录。

## 开发与测试

```sh
npm run check
npm test
```

集成测试在独立临时目录中启动真实服务，覆盖设备配对、并发发送、下载、重启保留、重命名、删除和旧数据迁移。GitHub Actions 在 Windows、macOS 和 Linux 上运行测试，并在 Windows 上编译启动器。

本项目使用 [MIT 许可证](LICENSE)。
