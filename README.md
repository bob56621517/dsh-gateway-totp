# dsh-gateway-totp

DeepSeek Harness Web 的 TOTP 前置认证网关插件。

## 这是什么

DSH 默认用"每次启动打印的带 token 的 URL + 30 天签名 cookie"认证。本插件在它前面加一道基于 TOTP 的认证：

- **未绑定**：只能通过启动日志里打印的、带 `?token=` 的 URL 进入绑定页，扫码（或手输密钥）绑定 TOTP 后直接进站。
- **已绑定**：打开页面必须输入 6 位 TOTP 码，并可选择本次会话 / 1 天 / 7 天 / 30 天的 cookie 有效期。
- **DSH 重启**：TOTP 绑定保留，所有 cookie 全部失效，必须重新验证。
- **不配置部署文件**：插件完全不生效，DSH 使用原生认证，用户无感。

## 安装

1. 把本仓库目录安装到 DSH profile：

   ```text
   Plugin Manager → install_bundle，target 传本目录的绝对路径
   ```

2. 创建部署文件 `~/.dsh/gateway-totp.yml`（即 `$DSH_HOME/gateway-totp.yml`）：

   ```yaml
   site_origin: https://dsh.sxyz.top
   totp_issuer: DSH
   session_default: session
   ```

   `site_origin` 必须是浏览器实际访问的 `https://` 根。

3. 重启 DSH。启动日志里会出现：

   ```text
   dsh-gateway-totp: https://dsh.sxyz.top/?token=<boot_token>
   ```

4. 用这个 URL 打开绑定页，扫码绑定认证器 App，输入 6 位码，进站。

## 使用

- 日常登录：打开站点 → 验证页 → 输入 6 位码 → 选择有效期 → 进入。
- 改绑 / 解除绑定：DSH 设置页 → "Gateway sign-in" 段落；或登录后访问 `/__dsh_gate__/manage`。
- 解除绑定后系统回到"未绑定"状态，需要重新从启动日志里的 URL 进入。

## 恢复：认证器丢失

本插件不提供页面上的自助恢复（那会削弱认证强度）。本机操作：

1. 编辑 `~/.dsh/.credentials.yaml`，删除 `gateway-totp/totp` 这条记录；
2. 重启 DSH；
3. 从启动日志里新的带 `?token=` 的 URL 重新绑定。

## 安全注意事项

- **不要把带 `?token=` 的启动 URL 外传、截图、提交进仓库**。启动 token 是 DSH 原生的凭据，持有它可以绕过本插件直连 `/api`（纯插件方案无法拦截原生 `/api` 路由，详见设计文档 §9.1）。
- `.credentials.yaml` 不加密（仅 0600 权限），备份它等于备份所有凭据，请妥善保管备份。
- 本插件假设 TLS 在上游代理（如 caddy）终止，并且代理保留 `Host` 头、传递真实的客户端 IP 头。

## 设计文档

行为契约、状态机、风险与缺口见 [docs/design.md](docs/design.md)。

## 未做的功能

- Passkey / WebAuthn
- 微信 / 支付宝扫码登录
- OIDC 通用 provider

## 许可证

MIT