# Design Agent · 手机原型工作台

输入一段业务需求，得到一个经过浏览器试玩的手机原型和可分享的链接。工作台显示 Agent 保存的草稿、交互设想、试玩结果和截图。

## 在线生成和试玩

[GitHub Pages](https://kamisamajin.github.io/harness-design-agent/) 上可以输入访问口令和需求，查看 Agent 的生成和试玩进度，在同一页操作结果。云端任务可在关闭页面后继续。回到进度链接时，重新输入口令即可查看。原型通过验证后会生成可直接在手机上打开的链接。

已发布的结果支持继续输入修改要求。Agent 会读取原始需求、上一版代码及试玩路径，基于该版本修改并重新验证。每次发布都会生成一个独立预览链接。

页面还提供两份可以直接试玩的示例。

- [赴约 · 到达助手](https://kamisamajin.github.io/harness-design-agent/demos/appointment.html) 展示预约保留、打车和改约。
- [专注一下](https://kamisamajin.github.io/harness-design-agent/demos/focus.html) 展示 30 秒冲刺和暂停后继续。

Pages 提供前端。Cloudflare Worker、Workers AI、Workflows 和 Browser Run 分别负责 API、推理、后台任务和触屏试玩。任务记录由访问口令保护，已发布的原型可以用其链接打开。

## 启动

需要 Node.js 22 或更新版本、npm，以及支持 App Server 动态工具的 Codex CLI。CLI 需要已经登录，可用 `codex login status` 检查。

```sh
git clone https://github.com/KamisamaJin/harness-design-agent.git
cd harness-design-agent
npm ci
npm start
```

打开 [本机工作台](http://127.0.0.1:4173)，输入一段需求并点击「生成原型」。例如可以输入「减少用户因迟到而错过预约。」

Playwright 在 macOS 上会优先使用已安装的 Google Chrome。其他环境可用 `npx playwright install chromium` 下载测试浏览器，也可设置 `CHROME_PATH` 指向已有的浏览器可执行文件。

发布后的链接走当前机器的局域网地址。手机和运行服务的电脑需要在能互通的网络上，电脑需保持服务运行。工作台和草稿只在本机开放，预览端口只提供已发布原型。若已有 HTTPS 反向代理，可以只转发预览端口的 `/p/` 路径，并把 `PREVIEW_ORIGIN` 设为代理的 HTTPS 源。

## Agent 如何运行

本机模式用 Codex CLI，云端模式用 Workers AI。模型接收原始需求和设计目标，自行安排、重复或跳过工具调用。

- `save_prototype` 保存独立 HTML 版本，记录交互设想、改动和业务假设。
- `revise_prototype` 对现有代码片段做局部修改，生成可单独验证的新版本。
- `play_prototype` 用手机视口和触摸操作运行真实浏览器，返回截图、布局和操作轨迹。设计里的业务状态和规则由模拟数据驱动。
- `publish_preview` 发布指定版本。该版本必须至少有一次成功的实际交互和由此出现的可见结果。发布链接固定到该版本。

工作台一次接受一项生成任务。本机的运行记录、历史 HTML 和试玩截图保存在 `output/runs/`。云端记录和原型由 Durable Object 持久化。

| 设置 | 用途 |
| --- | --- |
| `CODEX_BIN` | Codex CLI 路径，默认从 PATH 查找 |
| `CODEX_MODEL`、`CODEX_EFFORT` | 可选模型和推理强度，默认使用 CLI 模型和 medium |
| `PORT`、`PREVIEW_PORT` | 工作台和预览端口，默认 4173 和 4174 |
| `PREVIEW_BIND` | 默认 0.0.0.0，设置为 127.0.0.1 可只在本机预览 |
| `PREVIEW_ORIGIN` | 自定义手机链接的 HTTP 或 HTTPS 源 |

## 部署云端后端

使用已授权的 Wrangler 登录，在安装依赖后运行以下命令。为 `STUDIO_ACCESS_KEY` 输入一个高强度随机口令，并单独保存。

```sh
npx wrangler deploy
npx wrangler secret put STUDIO_ACCESS_KEY
```

把 Worker 的 HTTPS 源填入 `docs/cloud-config.js`，并让 `wrangler.jsonc` 的 `PAGES_ORIGIN` 与前端站点的源一致。将 `docs/` 发布到 GitHub Pages。云端每次只运行一项任务，默认每天最多接受八次生成或迭代。模型和浏览器仍受 Cloudflare 账户的额度限制。

## 目录

- `src/` 实现共享的设计工具和本机试玩，`src/cloud/` 实现云端模式。
- `public/` 包含本机工作台的界面。
- `docs/` 包含 GitHub Pages 工作台和可直接运行的示例。
- `output/runs/` 保存本机运行产物，由 Git 忽略。

## 许可证

[MIT](LICENSE)
