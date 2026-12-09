# dsh-gateway-totp

DeepSeek Harness Web 的可选 TOTP 认证增强插件。

## 这是什么

DSH 默认用「每次启动打印的带 token 的 URL + 长期签名 cookie」认证。本插件提供一种**可选**的增强：

- **插件关闭**，或**插件开启但未绑定 TOTP**：完全不改变 DSH 行为，等同插件不存在。
- **插件开启且完成 TOTP 绑定后**：认证切换为 TOTP。打开站点必须输入 6 位动态码，并可选择 cookie 有效期（本次会话 / 1 天 / 7 天 / 30 天）。
- **DSH 重启后**：TOTP 绑定保留，所有 cookie 失效，必须重新验证。

一句话：**插件是认证模式的开关，TOTP 是切换后的认证方式。**

## 安装与启用

1. 安装插件：Plugin Manager → install_bundle，target 传本目录的绝对路径。
2. 插件默认关闭，按需启用。
3. 启用后，DSH 设置里会出现 **Gateway sign-in** 卡片。

## 使用

1. 用 DSH 启动日志里的带 `?token=` 的 URL 正常进站（未绑定时认证仍是 DSH 原生机制）。
2. 打开设置 → **Gateway sign-in** → 绑定 TOTP：扫二维码或手输密钥，输入 6 位码确认。
3. 绑定成功的瞬间：
   - 所有已签发的 DSH 原生 cookie 立即失效；
   - 当前浏览器自动获得 TOTP 会话，无需重新输入；
   - 之后每次打开站点都会进入验证页。
4. 重新绑定 / 解除绑定：在同一个设置卡片里操作，需要先输入当前有效的 6 位码。

## 恢复：认证器丢失

本插件不提供页面上的自助恢复（那会削弱认证强度）。本机操作：

1. 编辑 `~/.dsh/.credentials.yaml`，删除 `gateway-totp/totp` 记录；
2. 重启 DSH；
3. 回到未绑定状态，用 DSH 原生带 token 的 URL 进站，重新绑定。

## 安全注意事项

- `.credentials.yaml` 不加密（仅 0600 权限），备份它等于备份所有凭据，请妥善保管备份。
- 本插件假设 TLS 在上游代理（如 caddy）终止，且代理保留 `Host` 头。
- 已绑定时，插件会把启动 URL 改为不带 token 的形式，避免日志里出现可绕过 TOTP 的凭据。
- TOTP 依赖本机时钟，请确保 NTP 正常。

## 设计文档

行为契约、状态机、认证模式切换与已知缺口见 [docs/design.md](docs/design.md)。

## 未做的功能

- Passkey / WebAuthn
- 微信 / 支付宝扫码登录
- OIDC 通用 provider

## 许可证

MIT