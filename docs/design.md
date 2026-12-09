# dsh-gateway-totp 设计文档

> 状态：设计定稿（实现未开始）
> 目标版本：DSH 0.2.2-rc.5
> 最后更新：2026-12-09（第 3 版：重新定义为“可选启用的认证增强插件”，删除 boot_token）

---

## 1. 定义

**dsh-gateway-totp 是一个可选启用的 TOTP 认证增强插件。**

它不改变 DSH 的默认行为。插件开启后：

- 在 DSH 设置里提供一个 **Gateway TOTP** 配置卡片，用户在该卡片里扫码绑定 TOTP；
- 一旦完成绑定，认证模式从 DSH 原生的「启动 token + 长期 cookie」**切换为「TOTP + 按需有效期的会话 cookie」**；
- 绑定之前，插件不接管任何认证——等同于未启用。

一句话：**插件是认证模式的开关，TOTP 是切换后的认证方式。**

### 1.1 启用条件

判定依据只有两个：

1. **插件行是否启用**（DSH 插件机制：`plugin_manager` 的 enabled 状态 / Loader 行是否加载）；
2. **是否已完成 TOTP 绑定**（持久化状态：`factors` 数组是否非空）。

| 插件行 | TOTP 绑定 | 认证行为 |
|---|---|---|
| 关闭 | — | DSH 原生认证，插件不存在 |
| 开启 | 否 | **仍走 DSH 原生认证**（未绑定 ≠ 接管），设置里出现绑定卡片 |
| 开启 | 是 | **TOTP 认证**：未认证访问 → 验证页 |

**没有部署文件，没有 boot_token，没有独立的绑定页。** 插件配置（issuer、有效期默认值、锁定阈值等）放在插件行的 `config` 里，由 DSH 配置机制管理。

### 1.2 非目标

- Passkey / WebAuthn、微信 / 支付宝扫码、OIDC 通用 provider：不做。
- 多用户、角色权限：DSH 是单人使用，不做。
- 修改 DSH 本体（monkey-patch 服务、改 `node_modules`）：不做。
- 页面上的自助恢复：不提供（见 §7.3）。

---

## 2. 状态机

`factors`（绑定状态）在插件内持久保存。本轮为 0 或 1 项（数据结构按数组设计，便于以后扩展）。

```
插件关闭 ─────────────────────────→ DSH 原生认证（插件不参与）

插件开启
  ├─ factors === 0（未绑定）
  │    └─ 完全不接管认证：所有请求交给 DSH 原生机制
  │       （带 token 的 URL → 原生 cookie；401 等行为与原生一致）
  │       + 设置页里出现「绑定 TOTP」卡片
  └─ factors >= 1（已绑定）
       ├─ 会话 cookie 有效且未过期 → 放行
       └─ 否则                    → 验证页
```

### 2.1 三个界面

| 界面 | 位置 | 何时出现 |
|---|---|---|
| **绑定卡片** | DSH 设置页，`settings.section` | 插件开启且未绑定 |
| **管理卡片** | DSH 设置页，同一条目 | 插件开启且已绑定（显示绑定时间、最后使用时间；提供重新绑定与解除绑定） |
| **验证页** | `/__dsh_gate__/verify` | 插件开启、已绑定、当前请求未认证 |

没有独立的“绑定页”。绑定的全部流程发生在 DSH 设置页内——用户先用 DSH 原生认证进站，再点开设置去绑定。这保证**所有绑定操作都发生在已认证的会话里**，不需要任何额外的入口守卫。

---

## 3. 绑定流程

触发：用户进入 DSH → 设置 → **Gateway sign-in** 卡片 → 「绑定 TOTP」。

1. 前端调用 `POST /gwapi/gateway-totp/bind/begin`。服务端生成 32 字节随机 secret，暂存于内存（10 分钟），返回：
   - `otpauth://totp/<issuer>:<account>?secret=<base32>&issuer=<issuer>&algorithm=SHA1&digits=6&period=30`
   - base32 secret（供手输）
2. 卡片用服务端渲染的 SVG 显示二维码，同时提供「显示密钥」与复制按钮。
3. 用户用认证器 App 扫码或手输，把得到的 6 位码填回卡片，提交 `POST /gwapi/gateway-totp/bind/finish`。
4. 服务端校验（§4.1），通过后执行**认证模式切换**（§5）：

   a. 持久化 `factors = [{ kind: 'totp', secret, createdAt, lastUsedAt }]`；
   b. **作废 DSH 原生认证**：删除 `.credentials.yaml` 中 `client-connection/browser-session` 记录（原生 cookie 的签名密钥）。所有已签发的原生 cookie 立即失效，包括当前浏览器——所以紧接着；
   c. 为当前浏览器签发一个 TOTP 会话 cookie（默认 7 天），用户无需再次输入；
   d. 返回成功，卡片切换为管理视图。

5. 失败：提示剩余尝试次数（§6）。

「重新绑定」与「解除绑定」在管理卡片里，均要求先输入当前有效的 6 位码。

---

## 4. 认证实现

### 4.1 TOTP 校验

- RFC 6238：HMAC-SHA1(secret, T)，动态截断取 31 位，模 10^digits（默认 6 位 / 30 秒）。
- 容差：接受 T−1、T、T+1 三个窗口。
- **防重放**：记录最后一次成功使用的步长，同一或更早的步长再次提交一律拒绝。
- **防暴力**：按来源 IP 计数，达到 `max_failures`（默认 5）锁定 `lockout_seconds`（默认 900 秒）。计数持久化到 `$DSH_HOME/storages/gateway-totp/attempts.json`（0600），**进程重启不清零**，否则重启即可绕过锁定。
- 时间来源只有本机时钟；不依赖网络。部署机器需要 NTP 同步。

### 4.2 会话 cookie

- 名称：`dsh-gw-session`
- 值：`v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, body))>`
- payload：

  ```json
  { "v": 1, "iat": 1730000000, "exp": 1730000000, "ttl": "session" | "1d" | "7d" | "30d", "epoch": "<随机串>" }
  ```

- `epoch`：进程启动时生成，校验时必须与当前进程一致。与签名密钥更换形成双保险，保证**进程重启后旧 cookie 全部失效**。
- 签名密钥：每次进程启动 `randomBytes(32)` 生成，**不持久化**。
- 属性：`HttpOnly; SameSite=Strict; Path=/`，加 `Secure`（当插件配置的 `secure` 为真，默认真——因为公网部署必然经过 TLS 代理）。
  - 注意：DSH 认为自己是 http（TLS 在代理上终止），所以**不能**用 `webServer.protocol` 判断，用插件配置。

| 有效期选项 | exp | Cookie 属性 |
|---|---|---|
| `session`（默认） | 服务端 12 小时上限 | 不写 `Max-Age`/`Expires`，浏览器会话 cookie |
| `1d` / `7d` / `30d` | iat + N×24h | 写 `Max-Age` 与 `Expires` |

### 4.3 验证页 `/__dsh_gate__/verify`

1. 输入 6 位码 + 有效期下拉（`session` / `1d` / `7d` / `30d`）。
2. 提交 `POST /__dsh_gate__/verify`，带原路径 `next`。
3. 通过 → 签发 cookie → 303 到 `next`（只接受以单个 `/` 开头的站内相对路径，拒绝 `//`、`\` 与绝对 URL，防开放重定向）。
4. 失败 → 同页显示错误与剩余次数；锁定后显示解锁时间。

---

## 5. 认证模式切换（核心行为）

这是本插件真正的“接管”点。切换发生在**绑定成功的那一刻**，且只做一次：

| 步骤 | 动作 | 目的 |
|---|---|---|
| 1 | 持久化 TOTP 因子 | 让 `factors` 非空，后续启动进入 TOTP 模式 |
| 2 | 删除 `.credentials.yaml` 中 `client-connection/browser-session`，并重载 Connection 条目 | 让所有已签发的 DSH 原生 cookie 立即失效（验签失败），包括其他浏览器与设备。**只删记录不够**：密钥在进程内存里，必须重载才会换新（见 verification V1） |
| 3 | 为当前浏览器签发 TOTP 会话 cookie | 用户不必再输一次码 |
| 4 | 已验证的浏览器加载页面时补签一个受限原生 cookie（见 §5.1） | `/api` 与 WebSocket 是具名路由，插件拦不住，不补签则后端不可用 |

反向切换（解除绑定）：

| 步骤 | 动作 | 目的 |
|---|---|---|
| 1 | 删除 `factors` | 回到未绑定状态 |
| 2 | 清除所有 `dsh-gw-session` cookie（浏览器端无法直接清他人，靠签名密钥更换） | 已签发的 TOTP 会话立即失效 |
| 3 | 恢复 DSH 原生机制 | DSH 下次启动会重新生成 `client-connection/browser-session`，用户用启动日志里的带 token 的 URL 进站 |

> 说明：第 2 步只能删除本机存的那条记录。其他设备上的 cookie 本身删不掉，但它们携带的签名值与密钥不再匹配，验签必然失败——效果等同失效。

---

## 6. 与 DSH 的衔接

已绑定时，插件需要在两周面上接管认证：

- **页面与静态资源**：接管 webserver 的兜底（`registerFallback` 的装饰层，见 §8.2）。未认证请求 302 到验证页，替代 DSH 原生的 401。配置项也可让插件**只在 index 上接管**，其余静态资源仍公开（DSH 原生行为）。
- **`/api/*` 与 WebSocket**：DSH 的具名路由先于兜底命中，插件无法拦截（纯插件限制）。插件的做法是**提供自己的通道**：
  - `POST /gwapi/<endpoint>` —— 会话校验后，用 `ctx.connection.createPeer({ principal: { kind: 'owner' } })` 建原生 Peer，走 Gateway 的进程内 invoke 转发；
  - `WS /gwstream` —— 插件自己 `registerUpgrade`，握手时校验会话 cookie；
  - 通过 `webserver/index-inject` 在 `<head>` 注入 `window.__DSH_TRANSPORT__`，把浏览器传输改道到上述两条路径。

未绑定或插件关闭时，以上全部不生效，DSH 完全原生。

### 6.1 启动 URL 的处理

已绑定时，DSH 原生打印的 `?token=` URL 仍然可被 `/connect` 与 `/api` 使用（纯插件拦不住，§9.1）。缓解方式：已绑定时插件**把 DSH 打印的 URL 改为不带 token 的形式**（通过 `webServer/index-inject` 或启动行拦截，实现时实测确定），避免日志里出现可绕过 TOTP 的凭据。未绑定时保留原生打印（它是入口）。

---

## 7. 存储

| 数据 | 位置 | 说明 |
|---|---|---|
| TOTP 因子（secret、绑定时间、最后使用时间、最后步长） | `ctx.credentials` 记录 `gateway-totp/totp`，`kind: 'grant'` | 随 `.credentials.yaml`，0600 |
| 失败计数与锁定时间 | `$DSH_HOME/storages/gateway-totp/attempts.json`，0600 | 高频写入，不能放 credentials 记录（每次写入会重写整份 YAML） |
| 绑定过程中的临时 secret | 进程内存，10 分钟 | 不落盘 |
| 会话签名密钥 | 进程内存 | 不落盘，重启即换 |

### 7.1 存储不加密

`.credentials.yaml` 是纯文本 YAML，**不加密**〔已核实〕，仅靠 0600/0700 权限保护。因此：

- 本机同 uid 的进程可读 TOTP secret；
- **备份 `.credentials.yaml` 等于备份所有凭据**，需妥善保管备份。

### 7.2 插件配置项

放在插件行的 `config`：

| 字段 | 默认 | 说明 |
|---|---|---|
| `issuer` | `DSH` | `otpauth://` 的 issuer 字段 |
| `accountLabel` | `owner` | `otpauth://` 的账号名 |
| `secureCookie` | `true` | 是否给 cookie 加 `Secure`（公网部署保持 true） |
| `interceptStatic` | `false` | 是否连静态资源也要求认证（默认 false，与 DSH 原生一致） |
| `defaultTtl` | `session` | 验证页下拉默认项 |
| `cookieName` | `dsh-gw-session` | 会话 cookie 名 |
| `maxFailures` | `5` | 连续失败上限 |
| `lockoutSeconds` | `900` | 锁定时长 |

### 7.3 恢复（认证器丢失）

不提供页面自助恢复（那等于削弱认证强度）。本机操作步骤：

1. 编辑 `~/.dsh/.credentials.yaml`，删除 `gateway-totp/totp` 记录；
2. 重启 DSH；
3. 回到“未绑定”状态，用 DSH 原生带 token 的 URL 进站，再重新绑定。

---

## 8. 实现结构

### 8.1 目录

```text
dsh-gateway-totp/
├── package.json
├── cordis.patch.yml
├── index.js              # Host 入口：apply(ctx, config)
├── client.js             # Client 入口：__ModuleLoader__ 工厂
├── lib/
│   ├── host/
│   │   ├── totp.js       # RFC 6238 + 防重放
│   │   ├── session.js    # cookie 签发/校验、epoch
│   │   ├── store.js      # credentials 记录 + 尝试计数
│   │   ├── mode.js       # 绑定状态读取、认证模式切换（§5）
│   │   ├── pages.js      # 验证页 HTML
│   │   ├── qr.js         # otpauth:// URI → SVG 二维码
│   │   ├── routes.js     # /__dsh_gate__/verify、/gwapi/*、/gwstream
│   │   ├── fallback.js   # 兜底装饰层
│   │   └── transport.js  # __DSH_TRANSPORT__ 注入与启动 URL 处理
│   └── client/
│       └── settings.js   # 设置卡片：绑定 / 管理
├── locale/
│   ├── en.json
│   └── zh.json
├── icon.svg
├── docs/design.md
└── README.md
```

### 8.2 兜底接管

`dsh-host-frontend-static` 占用唯一的 fallback 席位。插件在它**之后**激活，取出已注册的 fallback，用自己的实现取代（保留 disposer，卸载时还原）：

- 未绑定或插件关闭：直接调用原 fallback，行为与原生一致；
- 已绑定且已认证：调用原 fallback；
- 已绑定且未认证：302 到验证页，不调用 `ctx.connection.authorizeIndex`（不认原生 cookie）。

### 8.3 加载

- `package.json` 声明 `dsh.bundle.patch` 与 `dsh.client`；
- 通过 Plugin Manager `install_bundle` 传入本目录绝对路径；
- 插件关闭即完全退出认证链。

---

## 9. 已知风险与缺口

### 9.1 原生 launch token 仍可直连 `/api`（补签不加重此缺口）

DSH 的 `/api/*`、`/connect`、`/api/remote.mux` 是具名路由，先于兜底命中，纯插件无法拦截。已绑定时，如果启动日志里的 `?token=` 被外传，持有者可以绕过 TOTP 直连 API。

缓解：

1. 已绑定时改为打印不带 token 的 URL（§6.1）；
2. README 明确警告不要把带 token 的 URL 外传；
3. 若将来允许最小上游补丁（约 35 行，为 webserver 增加 interceptor 链），可彻底消除。

这是一个**接受的已知缺口**。

### 5.1 后端凭据补签（实现期新增，已与用户确认）

`/api`、`/api/remote.mux`、`/connect` 都是 `dsh-client-connection` 的具名路由，
鉴权在路由入口执行，先于任何插件扩展点；兜底接管只能覆盖页面。
因此「作废原生 cookie」会让**合法用户自己的后端也 401**。

处理方式：当请求持有有效 TOTP 会话并加载页面时，插件按 `BrowserAuth.encodeCookie`
的字节格式，用 Connection 内存中的签名状态为**该浏览器**补签一个原生 cookie：

- 有效期取 `min(TOTP 会话剩余时长, DSH 自身 cookie 时长)`；
- 只对已通过 TOTP 的浏览器签发，其他设备仍为 401；
- 不修改、不包裹 DSH 的任何方法；读取失败即不签发（安全失败）。

结果：认证模式为「TOTP 守门 + 通过后获得受限原生凭据」，而非字面意义上的完全接管。
详见 `docs/verification.md` 的 V6。

### 9.2 删除原生签名密钥的影响

绑定成功时删除 `client-connection/browser-session`，会使**同一时刻所有浏览器上的原生 cookie 立刻失效**。单人使用场景下无实际影响，但需要知道这是有意为之。

### 9.3 时钟漂移

TOTP 依赖本机时钟。机器时钟偏差超过一个周期（30 秒）会导致登录失败，需保证 NTP 正常。

---

## 10. 验收标准

1. **插件关闭**：DSH 行为与未安装一致。
2. **插件开启、未绑定**：访问站点仍是 DSH 原生认证；设置里出现绑定卡片。
3. **绑定成功**：当前浏览器直接进站；其他浏览器上的原生 cookie 失效。
4. **重启进程**：TOTP 保留，出现验证页；输入 6 位码 + 选 `1d` 后进站。
5. **四个有效期**：`session` 关闭浏览器即失效；`1d`/`7d`/`30d` 按各自期限。
6. **连续输错 5 次**：锁定 15 分钟；重启进程后仍锁定。
7. **解除绑定**：回到未绑定状态，DSH 原生认证恢复可用。
8. **已绑定时**：启动日志不打印带 token 的 URL。

---

## 11. 待定

（当前无。所有决策已与用户确认：Passkey 不做、微信/支付宝不做、OIDC 不做、纯插件、绑定入口在设置页、无 boot_token。）