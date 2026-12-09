# 交接文档（HANDOFF）

> 给下一个对话（创造模式）的实施者。
> 上一轮（讨论 + 设计）已完成并 push：`docs/design.md` 是行为契约，**以它为准**。
> 本文件只写「怎么干」：环境事实、实施顺序、待验证假设、坑位、交付标准。

---

## 0. 一句话任务

实现 `dsh-gateway-totp`：一个**可选启用的 TOTP 认证增强插件**。插件关闭或未绑定时 DSH 行为不变；绑定后把认证从「启动 token + 长期 cookie」切换为「TOTP + 按需有效期会话 cookie」。

---

## 1. 已冻结的决策（不要再改）

| # | 决策 | 来源 |
|---|---|---|
| 1 | 插件本身是认证模式开关；**判定依据 = 插件行启停 + 是否已绑定 TOTP**，没有部署文件 | 用户第 14 轮 |
| 2 | **没有 boot_token**，首次绑定复用 DSH 原生启动 token | 用户第 14 轮 |
| 3 | **没有独立绑定页**；绑定/改绑全在 DSH 设置页的卡片里做（选项 a） | 用户第 15 轮 |
| 4 | 未绑定 = 未启用，认证走 DSH 原生 | 用户第 14 轮 |
| 5 | 绑定成功瞬间：作废所有原生 cookie（删签名密钥记录）+ 给当前浏览器签发 TOTP 会话 | 设计 §5 |
| 6 | 绑定成功直接进站，不让用户重复输码 | 用户第 5 轮 |
| 7 | cookie 有效期四档：`session`（默认）/ `1d` / `7d` / `30d` | 设计 §4.2 |
| 8 | 重启：TOTP 保留，cookie 全失效（签名密钥每进程随机 + epoch） | 设计 §4.2 |
| 9 | **不做** Passkey / 微信支付宝扫码 / OIDC | 用户第 12 轮 |
| 10 | **必须纯插件**，不改 DSH 本体、不改 systemd | 用户第 5 轮 |
| 11 | TOTP：绑定扫码（`otpauth://`）+ 手输密钥，登录输 6 位码 | 用户第 10 轮 |
| 12 | 已绑定时启动 URL 改为不带 token 的形式（见 §5 待验证） | 设计 §6.1 |

---

## 2. 仓库与交付方式

### 2.1 仓库

- 本地：`/home/dsh/dsh_plugins/dsh-gateway-totp`
- 远端：`git@github.com:bob56621517/dsh-gateway-totp.git`（**已改 SSH 协议**，HTTPS 无凭据）
- 当前 HEAD：`34b2e49`（docs only，无代码）
- 分支：直接提交 `main`（单人仓库，不强制分支流程）

### 2.2 交付形态：两条路都支持

用户要求**两种安装方式都能用**，两者互不依赖：

| 路 | 用法 | 依赖 |
|---|---|---|
| **A. 命令行（主）** | `dsh plugin --profile web add github:bob56621517/dsh-gateway-totp` | 无（pnpm 直接解析 git） |
| **B. 发现页（辅）** | 在「发现 → 索引源」添加 `index.json` 的 URL，点安装 | 索引 URL 必须返回 2xx JSON |
| **C. 固定版本** | `dsh plugin --profile web add "git+https://github.com/bob56621517/dsh-gateway-totp.git#<40位sha>"` | 无 |

**关键事实（已核实）**：`dsh plugin` 就是 pnpm 转发器（`dsh plugin --help` 原文："forwarding the remaining arguments to pnpm in the profile directory"）。所以 `github:owner/repo` 直接可用，**不依赖 index.json**。网上已有插件这样发：`dsh plugin --profile web add github:leonardoxr/dsh-workspace-git`。

**`index.json` 只是给发现页的目录，不是安装的前置条件。** 实现完成后再补，失败也不阻塞交付。

### 2.2.1 索引 URL 的选择（踩过的坑）

`index.json` 放在仓库根，但 **URL 必须是能直接返回 JSON 的地址**：

| 形式 | 可用？ | 说明 |
|---|---|---|
| `github.com/<owner>/<repo>/blob/main/index.json` | ❌ | 返回 HTML 页面，DSH 报 `$.format must be 1`〔已核实：返回 `text/html`〕 |
| `github.com/<owner>/<repo>/raw/main/index.json` | ❌ | 302 重定向到 raw，DSH 要求不重定向 |
| `raw.githubusercontent.com/<owner>/<repo>/main/index.json` | ✅ | 标准写法，主流插件都用它。**但本项目开发机当前不通**（DNS 只给 IPv6，reset）〔已核实〕 |
| `cdn.jsdelivr.net/gh/<owner>/<repo>@<tag>/index.json` | ✅ | 镜像，国内可达性通常更好；`@tag` 固定可避免缓存问题 |

**交付时两个地址都给**，让用户在目标环境里自己试。发布前必须自检：

```sh
curl -sS --max-time 20 "$URL" | head -c 40   # 必须输出 {"format":1 开头
```

### 2.2.2 索引格式

版本来源**优先用版本号绑定**（`source.type: "npm"` 只适用于 npm 发布；本项目未发布 npm，用 git + commit）：

```json
{
  "format": 1,
  "title": { "en": "bob's DSH plugins", "zh": "bob 的 DSH 插件" },
  "plugins": [
    {
      "name": "dsh-gateway-totp",
      "title": { "en": "Gateway TOTP sign-in", "zh": "网关 TOTP 登录" },
      "description": { "en": "...", "zh": "..." },
      "icon": "icon.svg",
      "author": "bob56621517",
      "homepage": "https://github.com/bob56621517/dsh-gateway-totp#readme",
      "repository": { "url": "https://github.com/bob56621517/dsh-gateway-totp" },
      "versions": [
        {
          "version": "0.1.0",
          "publishTimestamp": <unix 秒>,
          "source": {
            "type": "git",
            "url": "https://github.com/bob56621517/dsh-gateway-totp",
            "commit": "<40 位 sha>"
          },
          "engines": { "dsh": ">=0.2.2-rc.5" }
        }
      ]
    }
  ]
}
```

**重要约束（已核实）**：

- **不写 `path`**：包在仓库根，`path` 省略最稳。DSH 只有在有 `path` 时才拼 `&path:/<path>`，那段拼接行为未验证，不要触发它。
- `engines.dsh` 要和在 `package.json` 里声明的 `dsh.engines.dsh` 一致。**注意字段位置**：参照 `dsh-octop-memory`，是 `package.json` 里的 **`"dsh": { "engines": { "dsh": ">=0.2.0" } }`**，不是顶层 `engines`（顶层 `engines` 只放 `node`）。DSH 运行时是 `0.2.2-rc.5`。
- 建议同时声明 `peerDependencies: { "@deepseek-ai/dsh": ">=0.2.0" }`，与 octop-memory 一致。
- 仓库根必须有 `package.json`（带 `dsh.bundle`）和 `icon.svg`；索引 `icon` 相对 `index.json` 解析，二者同样放仓库根。
- `package.json` **不能设** `"private": true`。
- 发版流程：commit 代码 → 打 tag `v0.1.0` → `git rev-parse v0.1.0` 取 sha → 更新 `index.json` 的 `versions[0].source.commit` → commit 并 push `index.json`。**索引里的 sha 是"上一个 commit"，这是正常的（不能自引用）。**
- 索引 `publishTimestamp` 用 Unix 秒，写实际发版时间。

### 2.3 开发/自测 vs 正式安装（用户明确要求分离）

| 阶段 | 环境 | 怎么做 |
|---|---|---|
| 开发 | 本地仓库 | 正常写代码、单元测试 |
| 自测 | **临时 DSH 实例**（不要动生产 `dsh.service`） | 见 §3.2 |
| 验证 | 浏览器自动化 | 用本会话的 playwright MCP 工具 |
| 正式安装 | 生产 DSH | **禁止开发期安装到生产 profile**；最终由用户自己安装（命令行 `github:` 或发现页） |

---

## 3. 环境事实（已核实，直接用）

### 3.1 生产环境

- DSH 版本 `0.2.2-rc.5`，装在 `/home/dsh/app/lib/node_modules/@deepseek-ai/dsh/`
- 生产进程：`systemd` 的 `dsh.service`，命令：
  `node /home/dsh/app/bin/dsh web --host 127.0.0.1 --port 3080 --no-open --public-url https://dsh.sxyz.top/ --trusted-host dsh.sxyz.top`
- 公网入口：caddy 终止 TLS → `127.0.0.1:3080`。DSH 认为自己跑在 `http:`
- profile：`~/.dsh/profiles/web`，`cordis.patch.yml` 是用户手写的（**不要动**）
- 凭据存储：`~/.dsh/.credentials.yaml`，**明文 YAML**，权限 0600〔已核实，不加密〕
- 本会话**无 root**，不能 `systemctl restart`；重启只能用脱离会话的延迟 `kill -9`（见 `/home/dsh/ref/dsh-self.md`）

### 3.2 临时实例（自测用，重点）

开发期**不要**用生产实例验证。起临时实例：

```sh
DSH_HOME=/tmp/dsh-gw-test-HOME dsh --profile web --port 3081 --host 127.0.0.1 --no-open
```

要点：

- **必须换 `DSH_HOME`**，否则会和你正在用的会话抢同一个 `.credentials.yaml`（即会删掉生产的 `client-connection/browser-session`，把当前浏览器登出——这是绑定逻辑的副作用，测试时必须隔离）。
- 端口用 3081+，避开 3080。
- 临时 profile 需要用 `--profile` 指向一个能加载插件的 profile；最省事的是复制 `~/.dsh/profiles/web` 到临时目录后改 `DSH_PROFILE_DIR`，或者在临时 `DSH_HOME` 里重新装一次插件（`plugin_manager install_bundle` 指向本地目录）。
- `--trusted-host` 需要一个能访问的 authority：自测用 `--public-url http://127.0.0.1:3081/`，`trusted-host 127.0.0.1`（loopback 自带，不必加）。

### 3.3 浏览器自动化

- 本会话有 playwright MCP 工具（`mcp__playwright__*`），可用 `browser_navigate` 打开 `http://127.0.0.1:3081/?token=...` 完成绑定。
- **TOTP 可以本地算**（RFC 6238，SHA-1/6 位/30 秒），所以认证流程可全自动验证。实现里把 TOTP 算法写成纯函数并导出，自动化脚本 import 它算码。
- 若遇到 WebSocket 被网关拦截导致页面无法工作，看 §5 的坑位。

---

## 4. 实施顺序

### 阶段 A：纯逻辑模块（可先离线单测）

1. `lib/host/totp.js` —— RFC 6238 实现 + 校验窗口 + 防重放（记录最后步长）。导出 `generateSecret()`、`otpauthUri(opts)`、`verifyCode(secret, code, {window})`、`hotpStep(now)`。
2. `lib/host/session.js` —— cookie 值编解码、HMAC-SHA256 签名、epoch、TTL 四档计算。
3. `lib/host/store.js` —— `ctx.credentials` 读写 TOTP 因子；`$DSH_HOME/storages/gateway-totp/attempts.json` 读写失败计数。
4. `lib/host/qr.js` —— `otpauth://` → SVG。**不要引第三方 CDN/网络**；纯 JS 实现 QR 编码（或复用 Node 环境已有库，先查 `dsh` 安装目录 node_modules 里有没有现成的，有就用，没有就写一个最小实现）。

### 阶段 B：认证模式切换（最关键）

5. `lib/host/mode.js`
   - `readFactors()`：读 `ctx.credentials` 记录 `gateway-totp/totp`
   - `isBound()`：factors 非空
   - `enterTotpMode()`：绑定成功时调用——写因子、**删 `client-connection/browser-session` 记录**、给当前响应签 TOTP 会话 cookie
   - `leaveTotpMode()`：解除绑定时调用——删因子、清会话
   - **删除原生记录的确切调用**：`ctx.credentials.deleteRecord(credentialKey('client-connection', 'browser-session'))`。详见 §5 待验证。

### 阶段 C：HTTP 面

6. `lib/host/pages.js` —— 验证页 HTML（6 位输入 + 四档下拉 + 错误提示）。**不依赖任何外部静态资源**，内联 CSS。
7. `lib/host/routes.js` —— 注册：
   - `GET /__dsh_gate__/verify`、`POST /__dsh_gate__/verify`
   - `POST /gwapi/gateway-totp/bind/begin`、`POST /gwapi/gateway-totp/bind/finish`、`POST /gwapi/gateway-totp/unbind`、`GET /gwapi/gateway-totp/status`
   - `WS /gwstream`（`registerUpgrade`）
   - `POST /gwapi/<endpoint>` 转发（见 §5 的 B' 方案）
8. `lib/host/fallback.js` —— 兜底装饰层：未绑定时原样透传；已绑定未认证时 302 到验证页。

### 阶段 D：客户端

9. `lib/client/settings.js` —— 注册 `settings.section`，id `gateway-totp`；内容：未绑定显示"绑定 TOTP"（二维码 + 手输密钥 + 6 位确认），已绑定显示状态 + 重新绑定/解除绑定。
10. `locale/en.json`、`locale/zh.json`，含 `meta.title` / `meta.description` / `meta.detail`。
11. `client.js` —— `window.__ModuleLoader__.load({id, factory})` 形式。

### 阶段 E：打包与索引

12. `package.json`：`dsh.bundle.patch`、`dsh.client`、**`dsh.engines.dsh`（在 `dsh` 对象内，不在顶层）**、`peerDependencies["@deepseek-ai/dsh"]`，**不设** `"private": true`；`files` 列全所有运行时文件（含 `lib/**/*.js`、`client.js`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`）。
13. `cordis.patch.yml`：插入行，位置在 `frontend-static` 之后（§5 有坑）。
14. `icon.svg`、`index.json`（§2.2，实现完成后补，不阻塞）。
15. README 更新为实际使用说明，**两种安装方式都写**：命令行 `github:` 与发现页索引。

---

## 5. 待验证的假设（每个都可能在实现时翻车）

> 以下都是 designer 标〔推测〕或我没实测的，**动手前先写最小验证脚本**，不要直接写进主逻辑。

### V1（最高风险）：设置页里删除原生签名密钥

目标：绑定成功时使所有原生 cookie 失效。

- 路径：`ctx.credentials.deleteRecord(credentialKey('client-connection', 'browser-session'))`
- 风险：
  - `credentialKey` 是 `@deepseek-ai/dsh-credentials` 的导出，插件从 dsh 安装目录解析得到；**这个服务已加载**，应该能拿到。
  - **删除后 DSH 是否会自动重建**？`BrowserAuth.create` 在 `client-connection` 插件激活时调 `credentials.modifyRecord`，若记录不存在则**自动创建新密钥**。所以删除只在**下次 Connection 重载/进程重启**时重建——这意味着：
    - 删除后当前进程里旧 cookie 仍然能用（因为密钥在内存里）！**这是必须验证的第一件事**。
    - 若确认内存密钥不会失效，方案要改：不能只删记录，还要让 `BrowserAuth` 重建（重启进程），或改为「删记录 + 立刻触发 Connection 重载」。
  - **验证方法**：临时实例里签发原生 cookie → 调 `deleteRecord` → 用旧 cookie 请求 `/api`，看是否还是 200。若是 200，说明内存密钥仍有效，需要 `ctx.connection` 重载或接受「需重启后失效」并写进文档。
- 备用方案（若删记录无效）：**用我们的 fallback 拒收原生 cookie**（已绑定时不调 `authorizeIndex`），这样即使原生 cookie 有效，页面也进不去；`/api` 仍有缺口（设计 §9.1 已声明）。**不要**去 monkey-patch 服务方法。

### V2：兜底接管方式的正确性

`dsh-host-frontend-static` 用 `registerFallback` 占了唯一席位，二次注册抛错。

- 首选：插件**先于** frontend-static 激活并占用？不行——会破坏 web 页。
- 次选：插件**后于** frontend-static 激活，读它的 fallback 再替换。**需要验证能否读到**（可能有私有字段）。
- 若读不到：改为**不改兜底**，只在 `webserver/index-inject` 里注入脚本，让前端自己跳到验证页——**但这样静态资源仍然公开**，可接受（与 DSH 原生一致）。
- 验证顺序：先试「读 fallback 再替换」；不行就退到「只注入脚本」。

### V3：`__DSH_TRANSPORT__` 注入能否生效

- 目标：让浏览器把 `/api` 和 WebSocket 改道到 `/gwapi`、`/gwstream`。
- 风险：`installConnection` 在 `dsh-client-connection` 的 `client.browser.js` **顶部**读 `globalThis.__DSH_TRANSPORT__`，而注入只能通过 `<script>` 在 head 里、shell 模块脚本执行前执行。
- 验证方法：临时实例里注入一个假的 `__DSH_TRANSPORT__ = { ownsHost: true }`，看页面行为是否变化（例如 `ctx.connection.isLoopback` 变 true）。
- **若不可行**：不要硬改。退回「已绑定时 `/api` 仍有缺口」的设计，并在 README 强调启动 token 不外传。**不要 monkey-patch**。

### V4：`createPeer` 能否用于 `/gwapi` 转发

- 目标：`POST /gwapi/<endpoint>` → `ctx.connection.createPeer({principal:{kind:'owner'}})` → 调 Gateway 进程内 invoke。
- 风险：`typertGateway` 的进程内 invoke 接口签名我没读到完整；`ctx.typertGateway` 是否可注入、`invoke` 是否公开。
- 若不可行：`/gwapi` 方案整块放弃，退回 V3 失败时的方案（缺口声明）。

### V5：已绑定时"启动 URL 不带 token"

- `dsh-web-app` 在启动时调 `connection.authenticatedUrl(webUrl)` 并 `console.log`。
- 插件无法拦截 console.log。可行办法：已绑定时让 `authenticatedUrl` 返回原 URL？那也是 monkey-patch。
- **现实结论**：这一条很可能做不到纯插件。若验证失败，就**接受启动 URL 仍带 token**，并把它写进 README 的安全注意事项（设计 §6.1 相应降级）。**不要 monkey-patch。**

---

## 6. 坑位清单（血泪）

1. **`DSH_HOME` 必须隔离**：开发测试用临时 HOME，否则删原生签名密钥会把当前浏览器登出，还会污染生产凭据。
2. **caddy 终止 TLS，DSH 认为自己是 http**：cookie 的 `Secure` 必须由插件配置决定，不能用 `webServer.protocol`。
3. **`GET /` 的 token 由 `BrowserAuth` 消费**：绑定页不能复用这套逻辑，我们只校验"用户是否已通过原生认证"——最简单的是**要求用户在已认证状态下进设置页**（用户的选项 a 已经这样定了）。
4. **`/api`、`/connect`、WS 是具名路由**：插件无法拦截，只能自己开通道（§V3/V4）。
5. **原生 cookie 每次进程启动都会重建**：`BrowserAuth.create` 在 Connection 激活时若没有记录会新建。所以"删记录"不会永久生效，只在下次激活时生效。
6. **`.credentials.yaml` 明文**：不要往里面写任何出现在日志/页面里的东西。
7. **本会话无 root**：不要试图重启生产 `dsh.service`。

---

## 7. 验收标准（设计文档 §10 的机器版）

自测脚本应覆盖：

| # | 场景 | 判定 |
|---|---|---|
| 1 | 插件关闭 | DSH 行为与未安装一致 |
| 2 | 插件开启、未绑定 | 访问站点仍是原生认证；设置里出现卡片 |
| 3 | 绑定成功 | 当前浏览器直接进站；其他浏览器原生 cookie 失效（若 V1 成立） |
| 4 | 重启进程 | 出现验证页；输 6 位码 + `1d` 后进站 |
| 5 | 四档有效期 | `session` 关浏览器即失效；其余按期限 |
| 6 | 连续错 5 次 | 锁定 15 分钟，重启仍锁定 |
| 7 | 解除绑定 | 回到未绑定，原生认证恢复 |
| 8 | 已绑定时启动 URL | 不带 token（若 V5 成立；否则如实记录为未实现） |

---

## 8. 边界

- 只做 `docs/design.md` 定义的东西；设计文档没写的功能不做。
- 不引入 npm 运行时依赖（除非 DSH 安装目录里已有）。
- 不碰 `~/.dsh/profiles/web/cordis.patch.yml`。
- 不在开发期把插件装到生产 profile。
- 提交信息用英文，提交前 `git status` 确认只改了预期文件。

---

## 9. 给下一个对话的第一句话建议

> 读取 `/home/dsh/dsh_plugins/dsh-gateway-totp/docs/design.md` 和 `docs/HANDOFF.md`，按 §5 先验证 V1–V5 五个假设（每个写最小脚本、在临时 DSH 实例上跑），把验证结果写进 `docs/verification.md`，然后再按 §4 顺序实现。不要改设计，除非验证结果推翻某条假设——推翻时先报告，不要自行改设计。