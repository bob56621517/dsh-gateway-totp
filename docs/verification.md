# 验证报告（VERIFICATION）

> 对应 `docs/HANDOFF.md` §5 的 V1–V5。全部实验在**临时 DSH 实例**上完成
> （`DSH_HOME=/tmp/dsh-gw-test-HOME`，端口 3081），未触碰生产 `dsh.service`。
> DSH 版本 `0.2.2-rc.5`。
> 实验时间：2026-12-09。

---

## 结论速览

| # | 假设 | 结果 | 对实现的影响 |
|---|---|---|---|
| V1 | 删除 `client-connection/browser-session` 能让原生 cookie 失效 | **部分成立，需补一步** | 删记录**单独不够**（内存密钥决定验签）；再 `fiber.update()` 重载 Connection 条目后**旧 cookie 立即 401**，且新密钥自动重建。插件可实现「绑定即作废」。 |
| V2 | 插件能取代 frontend-static 的 fallback 席位 | **成立** | 运行时 `webServer.fallback` 可读（`{ resource }`），可在其后包裹替换。 |
| V3 | `webserver/index-inject` 能注入 `__DSH_TRANSPORT__` | **成立** | `<head>` 中 `global` 行先于 shell 模块脚本，页面能读到。 |
| V4 | 能用 `ctx.connection.rpc.handle('/gwapi')` 开自有通道 | **不成立** | `rpc.handle` 的 owner 是 Connection 服务自身 ctx（无 `webServer`），调用即抛错。改用 `webServer.register` 自开前缀路由。 |
| V5 | 已绑定时启动 URL 不带 token | **不成立，但已用替代方案解决** | 插件改不了 DSH 打印的 URL（`console.log` 拦不住）；改为绑定成功时**作废 token 本身**（见 V7），旧 URL 随即失效。 |

---

## V1：删除原生签名密钥是否立即失效

### 实验

1. 临时实例启动，用启动 token 换到原生 cookie `dsh-auth-*`（v1 payload，`authority=127.0.0.1:3081`）。
2. 基线：`GET /` + 该 cookie → **200**。
3. 只删凭据记录（`credentials.deleteRecord(credentialKey('client-connection','browser-session'))`）：
   `GET /` → **仍 200**。
   → 证实交接文档的推测：**验签用的是激活时加载到内存的 secret，删盘不算数**。
4. 追加：`connectionEntry.fiber.update(connectionEntry.options.config, true)` 重载条目。

### 结果

```json
{
  "recordBefore": "present",
  "deleted": true,
  "recordAfterDelete": null,
  "restarted": true,
  "recordAfterRestart": "present",
  "recordShape": { "kind": "grant", "payload": { "version": 1, "secret": "<重新生成>" } }
}
```

- 旧 cookie 请求：**HTTP 401 `dsh web authentication required`**。
- `.credentials.yaml` 中 `client-connection/browser-session` 被**自动重建**为新 secret。

### 结论与实现约束

- **绑定成功时的作废步骤 = 删记录 + 重载 Connection 条目**，缺一不可。
- 重载会短暂断开 `/api` 与 `/gwstream`；因此必须在**给当前浏览器签发 TOTP cookie 之后**再重载，且前端要容忍一次重连。
- 定位条目：`ctx.root.loader.entries()` → `entry.options.name === '@deepseek-ai/dsh-client-connection'`（实测 id 为 `include:connection`，**不要按 id 匹配**）。
- 条目不存在或 `fiber` 缺失时降级为「只删记录」，并在结果里如实回报，不抛错。

---

## V2：兜底席位能否被插件取代

### 实验

访问探针读 `root.get('webServer').fallback`。

### 结果

```json
{ "fallbackPresent": true, "fallbackKind": ["resource"], "hasTapIndex": true, "hasCollect": true, "hasRegisterUpgrade": true }
```

### 结论

- 席位持有者是 `{ resource }` 形态（`dsh-host-frontend-static`），运行时可直接读取。
- 实现：保存原 `resource`，再 `registerFallback({ resource: 包裹者 })`；包裹者先跑鉴权判定，未认证 → 302 到验证页，否则 `await 原resource(request, peer)`。
- `fallback` 是 TypeScript `private`，**运行时合法可读**。插件不 monkey-patch 方法，只做一次性读取 + 重新注册，卸载时还原。

---

## V3：`__DSH_TRANSPORT__` 注入是否生效

### 实验

插件在 `webserver/index-inject` 中 push `{ kind: 'global', name: '__DSH_TRANSPORT__', value: {...} }`。

### 结果

- 日志：`[probe] index-inject fired, table length 14`
- 渲染出的 HTML head：`globalThis["__DSH_TRANSPORT__"] = {"probe":"pushed"}`，位置在 `__DSH_BOOT__` 之前、shell 模块脚本之前。

### 结论

成立。`global` 行由 `renderIndexInjections` 放在 `<head>` 开头，`dsh-client-connection` 的 `client.browser.js` 在其后执行，能读到。

---

## V4：`rpc.handle('/gwapi')` 能否用于转发

### 实验 1（失败）

```js
ctx.connection.rpc.handle('/gwapi', handler)   // ctx 为本插件、声明 inject: ['webServer','connection']
```

结果：

```
Error: cannot get property "webServer" without inject
  at Object.handle (.../dsh-client-connection/lib/index.js:727:39)
```

### 原因（源码定位）

`dsh-client-connection` 的 `rpc` 取值器：

```js
get rpc() {
  const owner = this.ctx          // ← 服务自身的 ctx，没有 webServer
  return { handle: (channel, handler) => this.register(owner, channel, handler) }
}
```

`register()` 里执行 `owner.webServer.register(route)`，而 `owner` 是 Connection 服务自己的 fiber，其 inject 不含 `webServer`。所以**任何外部插件都无法用 `rpc.handle`**。这是 DSH 内部行为，不是配置问题。

### 结果

- `rpc.handle` 路线**放弃**。
- 改用：插件自己 `webServer.register({ kind:'prefix', path:'/gwapi' })`，在 handler 里 `ctx.connection.createPeer({ principal:{ kind:'owner' } })` 建 Peer 后转发。
- 注意：`connection.rpc.intercept('/api')` 已被 `dsh-api-gateway` 占用，二次注册抛 `already has an interceptor`，同样不可用。

---

## V5：已绑定时启动 URL 不带 token

### 实验

读 `ctx.root.get('webApp').getAdvertisedUrl()`。

### 结果

```
advertisedUrl = "http://127.0.0.1:3081/"    （本身干净）
```

token 由 `BrowserAuth` 私有字段 `launchToken` 持有并通过 `authenticatedUrl()` 注入，调用方是 `dsh-web-app` 启动时的一次 `console.log`。插件既拿不到该 token，也无法拦截 `console.log`。

### 结论

**未实现**，与设计 §6.1 的降级路径一致。README 已写明：不要把带 token 的启动 URL 外传；该 URL 直连 `/api` 的缺口见设计 §9.1。

---

## 额外发现（不在 V1–V5 内，但影响实现）

1. **插件不能从自身位置 `import '@deepseek-ai/dsh-credentials'`**：
   `ERR_MODULE_NOT_FOUND`。插件若需要 `credentialKey()`，必须用一个**本地等价实现**（两个小写连字符段拼成 `scope/id`），或经 `ctx.root.get('credentials')` 只调方法、不导入符号。
   → 实现采用本地实现，零外部依赖。
2. **手动编辑 `.credentials.yaml` 删记录必须走 YAML 解析**：直接删行会把父级 `records:` 变成 null，导致下次启动 `Expected YAML collection at records`。
   → 插件一律用 `credentials.deleteRecord()` / `modifyRecord()`，绝不手写文件。
3. **`ctx.inject(['webServer'], cb)` 内的 `cb.on('webserver/index-inject')` 能触发**，但**必须该子上下文自身声明依赖**；`apply` 顶层 `ctx.on` 亦可。
4. **插件行名可以是文件绝对路径**（`cordis.patch.yml` 里 `name: /tmp/gwprobe/index.js`），自测很方便；正式包用包名。

---

## 对实现方案的最终修订

| 设计条目 | 原方案 | 实测后采用 |
|---|---|---|
| §5 作废原生 cookie | 只删记录 | **删记录 + 重载 Connection 条目** |
| §6 `/gwapi` 转发 | `connection.rpc.handle` | **`webServer.register` 自开前缀路由 + `createPeer`** |
| §6 `/gwstream` | `registerUpgrade` | `registerUpgrade`（未变，简单） |
| §6.1 启动 URL | 改成不带 token | **未实现，文档记录** |
| 依赖 | 可从 dsh 安装目录解析 | **零依赖，本地实现 credentialKey 等价物** |

---

## V6（实现中新增）：绑定后 `/api` 与 WebSocket 不可用

### 现象

按设计 §5 作废原生 cookie 后，实测：

- 页面可打开（fallback 接管成功）；
- 但 `POST /api/*` 与 `WS /api/remote.mux` 全部 **401**，控制台刷出 `HTTP Authentication failed; no valid credentials available`；
- 后果是**合法用户自己**也用不了应用后端——比 design §9.1 预估的「只有 token 外传才被利用」严重得多。

### 原因（源码定位）

`dsh-client-connection` 把 `/api` 注册为具名路由，处理函数第一行就是 `connection.admit(req)`，按原生 cookie 判定，失败即 401 返回，**不进入任何扩展点**。插件可用的 `registerFallback`、`registerUpgrade`、`index-inject` 全在兜底之后或页面层。

已排除的三条替代路：

| 尝试 | 结果 |
|---|---|
| `connection.rpc.handle('/gwapi')` | 抛错：内部 owner 是服务自身 ctx |
| `connection.rpc.intercept('/api')` | 已被 `dsh-api-gateway` 占用，二次注册抛错 |
| `connection/request` waterfall | 在 `admit()` 之后执行，cookie 已判定完毕 |

### 采用方案：为**已验证的浏览器**补签原生 cookie

已与用户确认采用（选项 A，要求有效期取 min）。

- 当请求持有有效 TOTP 会话并加载页面时，插件读取 Connection 内存中的签名状态
  （`connection.browserAuth.secret` / `maxAgeMilliseconds`，实测可读），
  按 `BrowserAuth.encodeCookie` 的**字节格式**重签一个原生 cookie 附在页面响应上。
- 有效期取 `min(TOTP 会话剩余时长, DSH 自身 cookie 时长)`，使 `session` / `1d` 选型同样约束后端凭据。
- 只给当前浏览器补签，其他设备仍拿不到可用凭据（实测绑定前旧 cookie 全部 401）。
- 不 patch、不包裹任何 DSH 方法。

### 实测结果

```
页面响应: 200 + set-cookie: dsh-auth-<hash>=v1.<payload>.<sig>
用该 cookie 请求 /api/llm/listProviders → 200
浏览器端以验证页登录 → 控制台 0 error，可新建会话，刷新后仍 0 error
```

### 残留风险

- 读取的是 Connection 的私有字段。若未来 DSH 改名，`nativeSigningState` 返回 undefined →
  **不补签、后端 401**，属于安全失败而非放行；README 已记录该依赖。
- 语义上从「TOTP 完全接管」变为「TOTP 守门 + 每个浏览器在通过后获得受限原生凭据」。
  设计 §5 的表述已按此更新。
- `/api` 仍接受启动 token 直连（§9.1 原缺口），补签不加重它。


---

## V7：绑定后作废 launch token（可选，默认关闭）

### 背景

`BrowserAuth` 在进程启动时生成 32 字节随机 token 并贴在启动 URL 上，该 URL 可反复换取可用的浏览器 cookie，
**没有过期时间字段**，生命周期等于进程。所以「缩短 token 有效期」在纯插件范围内不可能实现。

### 方案

token 只存在 `connection.browserAuth.launchToken` 这个内存字段里。
绑定成功时把它**替换**为同形状的新随机值（43 字符 base64url），
`tokenMatches(url.token, this.launchToken)` 于是不再匹配旧值，之前打印过的 URL 全部作废。

配置项 `invalidateLaunchToken`，**默认 `false`**。

### 实测

```
绑定响应: { "bound": true, "launchTokenInvalidated": true }
绑定前: GET /?token=<old> → 303（成功进站）
绑定后: GET /?token=<old> → 302（重定向到验证页，被 TOTP 拦下）
绑定后: POST /api/... 不带有效 cookie → 401
```

### 风险与边界

- 写的是 Connection 的私有字段。字段缺失或只读时返回
  `launchTokenInvalidated: false` 并附 `launchTokenNote`，**不假装成功**。
- 每次 DSH 重启会生成新 token，所以重启后仍需重新作废。
- 这是 README 里 `invalidateLaunchToken` 项的说明来源。

---

## 依赖的 DSH 内部实现清单

| # | 依赖点 | 性质 | 失效后果（均为安全失败） |
|---|---|---|---|
| 1 | `webServer.fallback` | TS `private`，读写 | 拿不到席位 → 页面层不生效，站点回到原生行为 |
| 2 | `connection.browserAuth.secret` / `.maxAgeMilliseconds` | `private`，读 | 不补签 → 后端 401，不放行任何人 |
| 3 | `connection.browserAuth.launchToken` | `private`，可选写 | 报告 `token-field-missing`，token 保持有效 |
| 4 | Loader 条目按包名匹配 + `fiber.update()` | 事实约定 | 只删记录不重载 → 旧 cookie 撑到下次重启 |

已实测排除的替代路径：`rpc.handle('/gwapi')`（内部 owner 无 webServer，抛错）、
`rpc.intercept('/api')`（已被 api-gateway 占用）、`connection/request` waterfall（在 `admit()` 之后）。
