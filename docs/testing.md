# 自测套件

每个插件自带一套可独立运行的自测代码，跟着插件一起发布。它只测**本插件自己的功能点**，不关心别的插件是否存在。

调用与编排由**开发时的 agent** 决定：agent 读每个插件的声明、按序调用、判断失败归属。插件侧不提供编排器，也不扫描别的插件。

## 声明

每个插件在 `package.json` 的 `dsh.selftest` 里声明入口，供 agent 发现：

```jsonc
"dsh": {
  "selftest": {
    "entry": "test/e2e/gateway.e2e.mjs",
    "command": "node test/e2e/gateway.e2e.mjs",
    "requires": ["dsh", "playwright"],
    "description": "Optional TOTP sign-in: binding, gating, replay protection, ..."
  }
}
```

## 调用

```sh
npm run test:e2e          # 从已发布来源安装后自测
LINK=1 npm run test:e2e   # 直接测工作区代码，不必先推送
E2E_KEEP=1 ...            # 保留现场目录，便于排查
```

## 编排（agent 侧的约定）

插件自己起实例、自己清理。要让多个插件在同一进程里跑，agent 按序调用即可：

```sh
cd dsh-gateway-totp  && LINK=1 npm run test:e2e
cd dsh-octop-memory  && LINK=1 npm run test:e2e
```

判定规则：

- 两者都 PASS → 组合可用
- 后一个 FAIL → 大概率是前一个污染了共享状态（本次事故的形态：前者写坏共享凭证文档，后者登录失败）
- 单独跑也 FAIL → 是该插件自己的问题

因为每个插件只断言自己的功能点，失败消息直接指向责任插件，不需要额外归因。

## 结果语义

只有两种结果：

```
SELF-TEST PASS  <plugin>  (<n> checks, <s>s)

SELF-TEST FAIL  <plugin>  (<k> of <n> checks failed, <s>s)

  fail: <行为>
  reason: <原因>
```

**没有 skip / warning / 部分通过。** 降级过的结果不会有人处理，而这套测试存在的意义就是有人要处理它。

`reason` 写的是**原因**而非症状。例如：

- 差：`expected 302, got 401`
- 好：`a browser with no session reached DSH directly instead of the verification form, so the plugin is not gating page requests. Landed on http://... (HTTP 401).`

安装失败也会分因：网络不可达（`could not reach the registry or GitHub`，与代码无关，重跑即可）、端口冲突、包解析失败。

## 与单元测试的分层

| | 单元层 `npm test` | 自测层 `npm run test:e2e` |
|---|---|---|
| 回答 | 某模块在给定输入下是否正确 | 插件装进真实 DSH 后用户路径是否成立 |
| 环境 | 无依赖，秒级 | 真实进程 + 真浏览器，分钟级 |
| 何时跑 | 改纯函数或单模块 | 改交互、存储、跨插件协作时 |

单元测试全绿而产品坏掉，真实发生过：记忆插件把凭证记录写成 DSH 拒绝的形状，网关插件的登录因此返回 `internal error`。失败发生在进程边界上，任何模块级断言都看不到。

## 覆盖的功能点

**dsh-gateway-totp**（8 项）

绑定前不改变原生登录；绑定后接管登录；因子持久化；未登录跳验证页；错码拒绝；对码放行；重放拒绝；插件不写坏共享凭证文档。

**dsh-octop-memory**（5 项）

能装能启动；自持状态目录；token 不进共享文档；共享文档跑完后仍可读；重启复用状态。

## 已知的平台约束

这些是自测确认过的 DSH 行为，出现时按平台问题处理：

- **凭证文档损坏会让整个应用无法启动。** `dsh-credentials-local` 激活时解析整份 `.credentials.yaml`，失败即抛异常、无回退，`credentials` 不激活会连锁拖垮 `connection` 等 11 个插件并让进程退出。发生在任何插件代码执行之前。
- **绑定后约 1.5 秒门禁空窗。** 绑定要重载 Connection 作废原生 cookie，期间兜底位交还前端重建，页面请求得到原生 401 而非跳转。测试用 `waitForGate` 等它收敛。
- **绑定消费当前时间步。** 完成绑定的 6 位码不能立即用于登录，要等下一个 30 秒窗口。测试用 `waitForNextStep` 等待，并把成功登录用过的码固定下来供重放检查使用。
