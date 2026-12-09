# dsh-gateway-totp 设计文档

> 状态：设计定稿（实现未开始）
> 目标版本：DSH 0.2.2-rc.5
> 最后更新：2026-12-09

本文档是 `dsh-gateway-totp` 插件（下称“网关”或“本插件”）的行为契约。实现必须与本文一致；偏离之处需在本文或提交信息里说明原因。

---

## 1. 目标与非目标

### 1.1 目标

DSH Web 是单人使用的公网部署，默认的“带 token 的 URL + 30 天 cookie”认证有两个问题：换浏览器时 cookie 不存在、入口不可用；token 一旦被记录就在其生命周期内等同于永久凭据。本插件在 DSH 前面加一道**基于 TOTP 的前置认证**：

- 未绑定任何 TOTP 时，唯一的进站方式是**绑定页**（由每次进程启动随机生成的 boot_token 开门）；
- 绑定后，进站必须通过**验证页**（TOTP 6 位码 + 有效期选择）；
- cookie 的有效期由用户在登录时选择；
- DSH 重启后，TOTP 绑定保留，所有 cookie 全部失效；
- 不配置本插件时，DSH 保持原生行为，用户无感。

### 1.2 非目标（本轮明确不做）

- **Passkey / WebAuthn**：已评估，不做。
- **微信 / 支付宝扫码登录**：需要企业主体、已备案回调域名与开放平台审核，成本与锁死风险都不在插件能力范围内，不做。
- **OIDC 通用插槽**：没有需求，不预留。
- **多用户 / 角色权限**：DSH 是单人使用，不做。
- **改动 DSH 本体（monkey-patch 服务方法、修改 `node_modules`）**：不做，见 §7 风险。

---

## 2. 启用判定

### 2.1 启用条件

插件行存在且部署文件可读、格式合法时启用。部署文件默认路径：

```text
$DSH_HOME/gateway-totp.yml    # 默认 ~/.dsh/gateway-totp.yml
```

字段：

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `site_origin` | 是 | — | 浏览器实际访问的根，必须 `https://` 开头，例如 `https://dsh.sxyz.top`。用于 cookie 的 `Secure` 判定、HTTPS 强制检查、以及公开 URL 的拼接。 |
| `rp_trusted_proxies` | 否 | `['127.0.0.1', '::1']` | 允许其 `X-Forwarded-Proto` / `X-Real-IP` 被采信的代理地址（CIDR 或单 IP）。只接受来自这些地址的转发头。 |
| `session_default` | 否 | `session` | 验证页下拉的默认项：`session` / `1d` / `7d` / `30d`。 |
| `totp_issuer` | 否 | `DSH` | `otpauth://` URI 里的 issuer 字段。 |
| `totp_digits` | 否 | `6` | 仅接受 6 或 8，默认 6。 |
| `totp_period` | 否 | `30` | 秒，仅接受 30 或 60。 |
| `totp_window` | 否 | `1` | 校验容差（前后各 N 个周期）。 |
| `max_failures` | 否 | `5` | 同一来源 IP 连续失败达到该次数后锁定。 |
| `lockout_seconds` | 否 | `900` | 锁定时长。 |

**没有部署文件 → 插件不启用，零改动走 DSH 原生认证。** 部署文件里没有 `boot_token` 这个字段——boot_token 不落盘，见 §4。

### 2.2 加载时校验

启动时校验，任一失败令**插件初始化失败**（fiber 失败），而不是静默降级：

1. 部署文件不存在 → 不启用（不报错）。
2. `site_origin` 缺失、非 `https://`、或带路径/查询 → 拒绝。
3. 数值字段越界 → 拒绝。
4. 本机 `webServer.protocol` 不是 `http:` 且 `site_origin` 指向本进程自身 → 拒绝（避免双重 TLS 配置混淆）。

部署文件**只在插件激活时读取一次**。修改需要重载插件或重启进程。这是有意为之：认证配置不该被运行期改写。

---

## 3. 状态机

插件维护一个持久状态：`factors`（已绑定的 TOTP 因子列表，本轮长度恒为 0 或 1；数据结构按数组设计，便于以后加第二个因子而不改存储格式）。

```
启动
 ├─ 部署文件不存在 ─────────────────→ 插件不加载，DSH 原生认证
 └─ 部署文件存在
     ├─ factors.length === 0
     │    ├─ 请求带（或经 cookie 持有）本进程有效 boot_token → 绑定页
     │    └─ 否则                                          → 302 到绑定页提示「需要启动 token」
     └─ factors.length >= 1
          ├─ 网关会话 cookie 有效且未过期 → 放行
          └─ 否则                          → 验证页
```

### 3.1 页面与入口条件

| 状态 | 可达页面 | 入口条件 |
|---|---|---|
| `factors == 0` | `/__dsh_gate__/bind` | 必须携带本进程有效的 boot_token（query 或一次性 cookie） |
| `factors == 0` | 其余一切 | 302 到 `/__dsh_gate__/bind?need_token=1` |
| `factors >= 1` | `/__dsh_gate__/verify` | 无额外条件（所有未认证请求都到这里） |
| `factors >= 1` | 其余一切 | 302 到 `/__dsh_gate__/verify?next=<原路径>` |
| 已登录（cookie 有效） | 全站 + `/__dsh_gate__/manage`（改绑） | cookie 有效 |
| 已登录 | 带 boot_token 访问 `/__dsh_gate__/bind` | 允许（改绑无需重新过验证页，因为已登录） |

### 3.2 boot_token 在已绑定状态下的行为

**已绑定时，boot_token 不提供任何额外能力**：带 token 的 URL 只会落到验证页，与不带 token 完全一样。token 的实际作用只剩一个：登录之后，验证页可以把用户导向 `/__dsh_gate__/bind` 去改绑（如果没有 token 也照样可以在设置页改绑，见 §6.3）。

这条是与用户确认后的定稿（选项 B）：启动日志**始终**打印带 `?token=` 的 URL，即使已绑定 TOTP。理由是部署关闭了自动打开浏览器，新设备需要日志里的 URL 才能到达入口。风险由“已绑定时 token 不能免验证”兜住。

---

## 4. boot_token

### 4.1 生成与生命周期

- **不落盘**：部署文件里没有、持久化存储里没有。
- 每次**进程启动**由插件在激活时用 `crypto.randomBytes(32)` 生成一次，进程生命周期内不变。
- 进程内可**反复使用**：改绑、加因子都靠它；不做“用过即废”。
- 进程重启后旧 token 自然失效（内存丢失），新 token 重新生成并打印。
- 打印时机：插件激活完成后，向 stdout 打印一行：

  ```text
  dsh-gateway-totp: http(s)://<site_origin>/?token=<token>
  ```

  同时通过 DSH 的 shell 环境变量注入 `DSH_GATEWAY_URL`（可选，方便 shell 里的命令引用）。

### 4.2 校验规则

- 只在**绑定页入口**接受 token（`GET /__dsh_gate__/bind?token=...`，或 `POST /__dsh_gate__/bind` 时由服务端下发的一次性表单 cookie）。
- 常量时间比较。
- 通过后 303 到不含 token 的 `/__dsh_gate__/bind`，并下发一个 `HttpOnly; SameSite=Strict` 的短时 cookie（10 分钟）证明“本浏览器已持有 token”，避免刷新页面就要重新带 token。
- 缺 token → 显示“需要启动 token”的静态页，不会暴露任何其他信息。

---

## 5. 页面

统一前缀 `/__dsh_gate__/`，全部由插件自己处理，不经过 DSH 的静态资源兜底。

### 5.1 绑定页 `/__dsh_gate__/bind`

流程：

1. 展示二维码：`otpauth://totp/<issuer>:<account>?secret=<base32>&issuer=<issuer>&algorithm=SHA1&digits=<n>&period=<n>`。
   - 二维码用服务端生成的 SVG（不引入第三方 CDN，不依赖图片服务）。
   - 旁边提供**手输密钥**：显示 base32 secret（分组展示）与完整 URI 的复制按钮。
2. 用户用认证器 App 扫码或手输，得到 6 位码。
3. 用户在页面输入 6 位码提交 `POST /__dsh_gate__/bind`。
4. 服务端校验（§6.1），通过后：
   - 持久化 secret；
   - **签发会话 cookie，直接进站**（303 到 `/`）；
   - 这是定稿行为：刚输过一次码，不再让用户重复输。
5. 校验失败：提示剩余尝试次数，超过 `max_failures` 锁定（§8）。

注意：**secret 在用户确认之前就生成并展示在二维码里**。若用户扫完码但没来得及输码就离开，这个 secret 从未生效，绑定页下次会生成新的；不存在“半绑定”状态。

### 5.2 验证页 `/__dsh_gate__/verify`

1. 显示 6 位码输入框 + 有效期下拉：
   - `session` —— 本次会话（关闭浏览器或 DSH 重启即失效）
   - `1d` / `7d` / `30d` —— 天
2. 提交 `POST /__dsh_gate__/verify`，带上原路径 `next`。
3. 通过 → 签发 cookie，303 到 `next`（只接受站内相对路径，拒绝绝对 URL 与 `//` 开头，防开放重定向）。
4. 失败 → 同一页面显示错误与剩余次数；锁定后显示解锁时间。

### 5.3 改绑页 `/__dsh_gate__/manage`

- 需要有效会话 cookie。
- 显示当前绑定的因子（TOTP：绑定时间、最后使用时间）。
- 操作：**重新绑定**（要求先输入当前 6 位码 → 进入与绑定页相同的二维码流程 → 覆盖）。
- **解除绑定**（要求先输入当前 6 位码 → 二次确认弹窗）。解除后 `factors` 归零，所有会话 cookie 立即失效，系统回到“未绑定”状态，只能靠 boot_token 重新入口。
- 同时可从 DSH 设置页进入（§6.3）。

---

## 6. 认证实现细节

### 6.1 TOTP 校验

- RFC 6238：HMAC-SHA1(secret, T)，动态截断取 31 位，模 10^digits。
- 容差 `totp_window`（默认 1），即接受 T−1、T、T+1 三个窗口。
- **防重放**：记录最后一次成功使用的步长 `lastStep`，同一或更早的步长再次提交一律拒绝（即使仍在容差内）。
- **防暴力**：按来源 IP 计数（§8）。来源 IP 取 `X-Real-IP` / `X-Forwarded-For` 的**最右侧**值，且仅当直连对端在 `rp_trusted_proxies` 内时才采信；否则用 socket 地址。
- 时间窗内多个有效码（用户输错一个、再输正确的）不影响；只有“成功过”的步长会被记录。

### 6.2 会话 cookie

- 名称：`dsh-gw-session`
- 值：`v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, body))>`
- payload：

  ```json
  { "v": 1, "iat": 1730000000, "exp": 1730000000, "kind": "session" | "1d" | "7d" | "30d", "epoch": "<processId>" }
  ```

- `epoch`：进程启动时生成的随机串。**校验时要求与当前进程的 epoch 相等**——这保证进程重启后旧 cookie 全部失效，与签名密钥更换形成双保险。
- 属性：`HttpOnly; SameSite=Strict; Path=/`；当 `site_origin` 是 `https://` 时加 `Secure`。注意：DSH 认为自己是 http（TLS 在 caddy 终止），所以**不能**用 `webServer.protocol` 判断，必须用配置的 `site_origin`。
- 有效期：

  | 选项 | exp |
  |---|---|
  | `session` | 不写 `Max-Age`/`Expires`（浏览器会话 cookie，关浏览器即失效）；`exp` 仍写入服务端，取 12 小时上限，防止“浏览器会话”被浏览器恢复功能无限延长 |
  | `1d` / `7d` / `30d` | `iat + N × 24h`，写 `Max-Age` 与 `Expires` |

- 签名密钥：每次进程启动 `crypto.randomBytes(32)` 重新生成，**不持久化**。进程重启 = 旧 cookie 全部无效。

### 6.3 与 DSH 的衔接

网关是 DSH 前面的独立层。浏览器的两个请求面都要受控：

- **页面与静态资源**：插件接管 webserver 的兜底（`registerFallback` 的装饰层，见 §7.2），未认证请求 302 到验证页或绑定页，替代 DSH 原生的 401。
- **`/api/*` 与 WebSocket**：DSH 的原生路由先于兜底命中，插件无法拦截。因此插件**提供自己的通道**：
  - `POST /gwapi/<endpoint>` —— 网关会话校验后，用 `ctx.connection.createPeer({ principal: { kind: 'owner' } })` 建原生 Peer，走 Gateway 的进程内 invoke 转发；
  - `WS /gwstream` —— 插件自己 `registerUpgrade`，握手时校验会话 cookie；
  - 通过 `webserver/index-inject` 在页面 `<head>` 注入 `window.__DSH_TRANSPORT__`，把浏览器传输改道到上述两条路径。
- 这样原生 `/api`、`/connect`、`/api/remote.mux` 不再被浏览器使用；它们的残余暴露面与缓解见 §9。

### 6.4 设置页（Client 侧）

- 注册到 `settings.section`，id `gateway-totp`。
- 展示：绑定状态、绑定时间、最后使用时间。
- 操作：去改绑页、解除绑定（解除前要求输入当前 6 位码，与 §5.3 相同）。
- 所有文案走 Client locale，不硬编码中文。

---

## 7. 实现结构

### 7.1 插件目录

```text
dsh-gateway-totp/
├── package.json
├── cordis.patch.yml
├── index.js              # Host 入口：apply(ctx, config)
├── client.js             # Client 入口：__ModuleLoader__ 工厂
├── lib/
│   ├── host/
│   │   ├── config.js     # 部署文件读取与校验
│   │   ├── boot-token.js # boot_token 生成、打印、校验
│   │   ├── totp.js       # RFC 6238 + 防重放
│   │   ├── session.js    # cookie 签发/校验、epoch
│   │   ├── store.js      # ctx.credentials 读写 + 高频状态文件
│   │   ├── pages.js      # 绑定页/验证页/改绑页 HTML
│   │   ├── qr.js         # otpauth:// URI → SVG 二维码
│   │   ├── routes.js     # /__dsh_gate__/*、/gwapi/*、/gwstream
│   │   ├── fallback.js   # 兜底装饰层
│   │   └── transport.js  # __DSH_TRANSPORT__ 注入
│   └── client/
│       └── settings.js   # 设置页段落
├── locale/
│   ├── en.json
│   └── zh.json
├── icon.svg
├── docs/
│   └── design.md
└── README.md
```

### 7.2 兜底接管

`dsh-host-frontend-static` 用 `registerFallback` 占了唯一的兜底席位，且二次注册会抛错。插件在它**之后**激活，读取出它已注册的 fallback，再用自己的 fallback 注册取代（保留 disposer 顺序，卸载时还原）。这样：

- 已认证请求：交给原 fallback，行为与原生一致；
- 未认证请求：由网关页面接管，不调用 DSH 的 `authorizeIndex`（也就不认原生 cookie）。

依赖顺序由 `cordis.patch.yml` 的行位置保证：本插件行放在 `frontend-static` 之后。

### 7.3 加载方式

- `package.json` 声明 `dsh.bundle.patch` 与 `dsh.client`。
- 通过 Plugin Manager 的 `install_bundle` 传入本目录绝对路径安装；不手写 profile 的 `package.json` / `cordis.patch.yml`。
- 不配置部署文件时，安装本插件不改变任何行为。

---

## 8. 防滥用

| 措施 | 规则 |
|---|---|
| 失败计数 | 按来源 IP，`max_failures`（默认 5）次失败后锁定 `lockout_seconds`（默认 900）秒 |
| 计数存储 | `$DSH_HOME/storages/gateway-totp/attempts.json`，0600，进程重启不清零（否则重启即可绕过锁定） |
| 表单 CSRF | 每个表单带一次性 token（会话前缀 + 时间戳），服务端校验后失效 |
| 开放重定向 | `next` 只接受以单个 `/` 开头、且不含 `//` 与 `\` 的相对路径 |
| 响应头 | 页面响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY` |
| 日志 | 不记录 token、secret、cookie 值；只记录“来自某 IP 的验证失败” |

---

## 9. 已知风险与缺口

### 9.1 原生 launch token 仍可直连 `/api`

DSH 的 `/api/*`、`/connect`、`/api/remote.mux` 是具名路由，先于兜底命中，纯插件无法拦截。**如果启动日志里的 `?token=` 被外传，持有者可以绕过本插件直连 `/api`。**

缓解措施：

1. 文档与 README 明确警告不要把带 token 的 URL 外传、不要提交进仓库；
2. 部署配置里把 `cookieMaxAgeDays` 调小，降低原生 cookie 的寿命；
3. 若将来允许修改上游，最小补丁为给 `dsh-host-webserver` 增加 HTTP 与 upgrade 的 interceptor 链（约 35 行），见 §10。

这是一个**接受的已知缺口**，不是本插件能消除的。

### 9.2 存储不加密

`.credentials.yaml` 是纯文本 YAML，权限 0600/0700，**不加密**〔已核实〕。TOTP secret 存放在这里：

- 本机同 uid 的进程可读；
- **备份 `.credentials.yaml` 等于备份所有凭据**，需要意识到这一点并妥善保管备份。

### 9.3 进程被强杀时状态一致

`epoch` 与签名密钥都在内存，强杀重启后一切重置——这正是期望行为，不会产生“半失效”的 cookie。

### 9.4 锁死风险

- 用户丢失认证器 App 且没有任何恢复手段时，只能删除 `factors` 记录（本机操作）：从 `$DSH_HOME/.credentials.yaml` 删除 `gateway-totp/totp` 记录，然后重启，系统回到未绑定状态，用新打印的 boot_token 重新绑定。
- 该步骤写入 README 的“恢复”章节。**不提供页面上的自助恢复**（那等于削弱认证）。

---

## 10. 未来可选的极小上游补丁（本仓库不实施）

若将来允许修改 DSH 本体，约 35–60 行的补丁可以让 §9.1 的缺口消失：

1. `dsh-host-webserver`：增加 `registerInterceptor(handler)`，HTTP 请求在查具名路由前经过一条可组合的拦截链；upgrade 同样接入。
2. `dsh-client-connection`：`admit` 增加 `setAdmitter(fn)`，返回 `undefined` 时走原逻辑。

在此之前，本插件保持纯插件实现。

---

## 11. 验收标准

实现完成后必须通过以下手工与自动检查：

1. 无部署文件：安装插件，DSH 行为与安装前一致（原生 token 认证可用）。
2. 有部署文件、未绑定：访问 `/` 得到绑定页（需 boot_token），扫码绑定后直接进站。
3. 重启进程：无需绑定，直接出现验证页；输入 6 位码 + 选择 `1d` 后进站。
4. 重启进程：之前的 cookie 失效，必须重新验证。
5. 四个有效期选项的表现与 §6.2 一致（重点验证 `session` 关闭浏览器即失效）。
6. 连续输错 5 次：锁定 15 分钟；重启进程后仍锁定。
7. 解除绑定：所有会话立即失效，回到未绑定状态，需要 boot_token。
8. 已登录时带 token 访问：直接进站（不需要重新验证）；未登录且已绑定时带 token：仍然只到验证页。

---

## 12. 待定 / 开放问题

（当前无。所有决策已与用户确认。）