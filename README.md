# dsh-gateway-totp

给 DeepSeek Harness 的网页界面加一道 6 位动态码验证。

---

## 解决什么问题

DSH 的网页界面第一次打开时，必须访问一个带 `token=` 的网址：

```
http://127.0.0.1:3080/?token=8yFlNGJC255tfbkhbJSIZVqnySxlZ98pQqferVdtUuo
```

**这个网址极其危险**——谁拿到它，谁就能进你的控制台，看会话、执行命令、读写文件。而它偏偏又长又随机，**几乎不可能手写**，只能复制粘贴。于是它出现在终端、日志、systemd journal、聊天窗口里，被截图、被误贴、被同事看见。

拿到之后，浏览器就存下一个 **30 天**的长期 cookie。之后这台设备畅通无阻，再没有第二道关卡。

**这个插件用 TOTP 替换这套机制：**

| 原来 | 换成 |
|---|---|
| 复制那个危险的 token 网址 | 输入手机 App 上显示的 6 位数字 |
| cookie 活 30 天 | 按你选择的档位：本次会话 / 1 天 / 7 天 / 30 天 |
| 没有第二因子 | 手机上的动态码，每 30 秒变一次 |
| 一次登录所有设备通用 | 绑定时其它设备立即掉线 |

**没绑定之前，插件完全不影响任何东西**——不点进设置页去绑，它等于没装。

## 安装

需要先装 `pnpm`（DSH 装插件时调用它）：

```sh
npm install -g pnpm
```

然后二选一：

**从 GitHub 装：**

```sh
dsh plugin --profile web add github:bob56621517/dsh-gateway-totp
```

**锁定版本装**（推荐，避免上游改动影响）：

```sh
dsh plugin --profile web add "git+ssh://git@github.com/bob56621517/dsh-gateway-totp.git#ef79ad5"
```

装完即生效，不需要重启。验证一下：

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3080/__dsh_gate__/verify
# 输出 200 就是装好了
```

---

## 开始用

1. 先用**启动日志里带 token 的网址**正常进站（这一步还是 DSH 自己的登录）；
2. 打开 **设置 → 网关登录**；
3. 点 **开始绑定认证器**，出现二维码；
4. 用手机 App 扫码（扫不了就点「显示设置密钥」手输）；
5. 把 App 上显示的 6 位数字填进去；
6. 选择这台浏览器保持登录多久；
7. 点 **开启两步验证**。

**绑定完成的那一刻：**

- 当前浏览器保持登录，不用再输一次；
- **其它所有设备立刻掉线**；
- 以后每次打开网页都要输 6 位码。

### 有效期怎么选

| 选项 | 含义 |
|---|---|
| 本次浏览器会话 | 关掉浏览器就失效，最长 12 小时 |
| 1 天 / 7 天 / 30 天 | 到期失效，写死在浏览器里 |

**不管选哪档，DSH 一重启就全部失效**，要重新输码。

---

## 日常使用

**登录**：打开网页 → 输入 App 上的 6 位码 → 进站。

- 同一个码用过一次就作废，要等 App 刷新出下一个（约 30 秒）；
- 连续输错 5 次锁定 15 分钟。

**改设置**：设置 → 网关登录，能看到绑定时间和最近使用时间。

| 操作 | 要输当前码吗 | 效果 |
|---|---|---|
| 更换认证器 | 要 | 换一个 App 绑定，旧的作废 |
| 关闭两步验证 | 要 | 回到原始状态，DSH 原生登录恢复 |
| 退出本浏览器 | 不用 | 只清这台设备，其它设备不受影响 |

---

## 手机丢了 / 认证器没了

页面**故意不提供自助恢复**——能自己解开的两步验证等于没有。

在运行 DSH 的机器上操作：

```sh
# 1. 备份
cp ~/.dsh/.credentials.yaml ~/.dsh/.credentials.yaml.bak

# 2. 编辑，删掉 gateway-totp/totp 这整段（含下面的 factors:）
#    删不干净下次启动会报 YAML 错误

# 3. 重启 DSH，用带 token 的网址进站，重新绑定
```

---

## 配置

在 `~/.dsh/profiles/web/cordis.patch.yml` 里改：

```yaml
- insert:
    - id: gateway-totp
      name: dsh-gateway-totp
      config:
        maxFailures: 3
        lockoutSeconds: 300
```

| 配置项 | 默认 | 说明 |
|---|---|---|
| `issuer` | `DSH` | 认证器里显示的服务名 |
| `accountLabel` | `owner` | 认证器里显示的账号名 |
| `cookieName` | `dsh-gw-session` | 会话 cookie 名，**别改** |
| `defaultTtl` | `session` | 登录页默认选中的有效期 |
| `maxFailures` | `5` | 输错几次锁定 |
| `lockoutSeconds` | `900` | 锁定多少秒 |
| `sessionMaxAgeHours` | `12` | 「本次会话」的服务端上限（小时） |
| `locale` | 跟随浏览器 | 强制验证页语言：`en` / `zh` |

---

## 注意事项

**别外传启动网址。** 插件管不了 DSH 打印的那个带 token 的网址，它在本进程存活期内一直能进站。重启 DSH 会换一个新的 token，旧的随之失效。

**cookie 的 `Secure` 是自动判断的。** 经过 HTTPS 代理访问就加 `Secure`，直接 HTTP 访问就不加，所以本机调试不会把自己锁在外面。

**这个插件依赖 DSH 的 4 处内部实现**，都记录在 [docs/verification.md](docs/verification.md)。它们失效时一律是「功能退化」，不会出现「本该拦住却放行」：

| 失效情况 | 表现 |
|---|---|
| 拿不到页面兜底席位 | 插件不生效，站点回到原始行为 |
| 读不到签名状态 | 后端 401，不放行任何人 |
| 找不到重载目标 | 旧 cookie 撑到下次重启 |

**`.credentials.yaml` 是明文**，只有 0600 文件权限。备份它等于备份所有凭据。

**依赖本机时钟。** 时间偏差超过 30 秒会登录失败，确保 NTP 正常。

---

## 开发

```sh
node test/run-tests.mjs          # 135 项断言，零依赖
node scripts/build-client.mjs    # 改完设置页后重新生成 client.js
```

`client.js` 是生成文件，不要直接改。设置页源码在 `lib/client/settings.js`。

---

## 许可证

MIT