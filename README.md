# 游戏中心

一个以团队为单位的 Steam 游戏中心。团队成员可以添加、搜索、编辑和移除卡片。点击卡片会请求电脑上的 Steam 启动对应游戏。

## 本机试用

双击 `game-center-demo.html` 可以直接在 Chrome 或 Edge 试用。这个单文件版只把卡片存在当前浏览器，没有跨设备共享。需要重新生成单文件时，运行 `node scripts/build-standalone.mjs`。

想在本机运行完整版本时，在项目目录执行：

```powershell
wrangler.cmd dev --local --ip 127.0.0.1 --port 8787 --host 127.0.0.1:8787
```

在浏览器打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)。无需安装 npm 依赖。

## 团队和 Demo 推荐

1. 创建团队并命名。新团队会从空游戏库开始。
2. 点击「邀请队友」，把链接发给队友。持有链接的人可以维护团队游戏库和偏好。同一个浏览器也可以通过「切换团队」回到已访问的团队。
3. 在「团队设置」里开启定期 Demo 推荐，选择偏好的玩法和语言，也可以写下你们的人数和口味。推荐结合这些偏好和团队已有游戏，每次最多给出五款，点卡片上的按钮可加入团队游戏库。

Steam 候选列表每 30 分钟更新一次。开启推荐的团队通常每 6 小时重新排序，首次开启时会立即尝试生成。点击「查看最新」会主动检查 Steam，多个团队之间共享一分钟的检查间隔。列表没变化时沿用已有推荐。推荐使用 Cloudflare Workers AI 的 Gemma 4 26B。模型不可用时，页面仍会按已确认的 Steam 资料排序并标明来源。列表来自公开的 Steam Demo 搜索，联机、简中等信息以 Demo 本身的公开资料为准。

已有的 `#room=…` 链接会打开原来的库并显示为团队，可在团队设置里改名。数据按团队保存在现有项目的独立 Cloudflare Durable Object 中。项目没有 D1 绑定或 D1 迁移。

## 组队大厅

打开团队页面，点击「组队大厅」并填写昵称。队友打开同一条邀请链接后，可以在大厅聊天、从团队游戏库选本局游戏、标记准备并用自己的 Steam 客户端启动。更换游戏会重置准备状态。准备状态跟随当前页面的连接，最近 50 条消息和本局游戏会在重连时恢复。

大厅使用现有团队 Durable Object 的可休眠 WebSocket 和 SQLite 存储。拿到邀请链接的人可以进入大厅并查看最近消息。

## 部署

### Cloudflare Workers Builds

在 Cloudflare Dashboard 打开现有的 `game-center-web-demo` Worker，进入 **Settings → Builds → Connect** 后选择游戏中心的 GitHub 仓库。生产分支选该仓库的默认分支，根目录选仓库根目录，Build command 留空，Deploy command 填 `npm run deploy`。之后推送或合并到生产分支会先检查 JavaScript，再用固定版本的 Wrangler 部署现有 Worker。连接仓库时由 Workers Builds 管理部署凭据。

### 手动部署

在能正常连接自己的 Cloudflare 账户的终端运行：

```powershell
wrangler.cmd deploy
```

配置中的正式域名是 [gamecenter.zhizhiwang.dpdns.org](https://gamecenter.zhizhiwang.dpdns.org/)。挂载自定义域名需要将 `zhizhiwang.dpdns.org` 所属的 Zone 放在部署此 Worker 的 Cloudflare 账户中。域名与证书就绪后，可以通过新域名发送邀请。原来的 `workers.dev` 地址和邀请链接也可继续访问同一个 Worker。邀请列表记在浏览器中，首次换域名时可用团队邀请链接加入。

添加游戏时填游戏名和 Steam 商店链接或数字 AppID（例如 Portal 2 的 `620`）。Demo 有独立的 AppID 时，在卡片中填 Demo 自己的 ID。网页通过同域接口读取并缓存 Steam 封面，也会尝试直接访问 Steam CDN。缺少封面时显示游戏名首字母。首次启动时，浏览器可能会提示确认打开 Steam。
