# DeepSeek Account (Magpie / OpenCode provider plugin)

使用 **DeepSeek 账号平台的账号凭证**（`payload.token`）而不是 DeepSeek API Key 登录。登录流程逆向自 DSH 桌面的 `deepseek-account-platform`，实现与官方桌面端一致的 PKCE 浏览器授权、余额查询和模型列表。

Magpie 插件页：https://usemagpie.ai/p/opencode-deepseek-account-auth

## 安装

```sh
magpie plugin add opencode-deepseek-account-auth
```

也可指定版本：`magpie plugin add opencode-deepseek-account-auth@0.1.0`。OpenCode 中作为普通 provider 插件使用，除了 Magpie 专属的 `usage` 卡片外均兼容。

## 登录

```sh
magpie plugin login deepseek-account
```

提供两种方式：

1. **DeepSeek 账号 Token (payload.token)** — 直接粘贴 `payload.token = o0qu…`，也接受裸 token、`token=…` 或 DSH 的 grant JSON（`{"version":1,"token":"…"}` / `{"data":{"biz_data":{"token":"…"}}}`）。
   非交互模式下可从 stdin 传入：`echo 'payload.token = <token>' | magpie plugin login deepseek-account 'DeepSeek 账号 Token (payload.token)'`。
2. **浏览器登录 DeepSeek 账号** — 走 DSH 的 PKCE(S256) 流程：本地回环 `http://127.0.0.1:<port>/oauth/callback`、`POST /auth-api/v0/dsh/auth_init`、打开 `https://platform.deepseek.com/dsh/authorize?...`、回调校验 state 后 `POST /auth-api/v0/dsh/auth_exchange` 换取 token。无需手动复制授权码；取消登录会调用 `/auth-api/v0/dsh/auth_cancel`。

**登录信息存在哪里**：Magpie 保存在配置目录的 `plugin-auth.json`（权限 600，OpenCode 的 `auth.json` 格式，可在两者间迁移）；OpenCode 保存在 `auth.json`。退出登录：`magpie plugin logout deepseek-account`。

## 余额与模型

```sh
magpie quota deepseek-account          # 账户余额 + 累计消费
magpie provider show deepseek-account  # 当前账号可用模型
```

- 余额来自 `GET https://platform.deepseek.com/api/v0/users/get_user_summary`（普通钱包 + 赠送钱包，以及累计消费 `total_costs`），账号名来自 `GET /auth-api/v0/users/current`。
- 模型列表实时拉取 `GET https://api.deepseek.com/models`，当前为 `deepseek-flash`（DeepSeek-V4.1-Flash，支持文本/图片输入）与 `deepseek-v4-pro`（DeepSeek-V4-Pro，文本），上下文 1,048,576、最大输出 393,216，支持 low / high / max 推理档位。

## 请求与网络说明

- 所有平台请求带 `x-dsh-auth-token: <token>` 与 DSH 客户端标识头（`x-client-platform`、`x-client-version`、`x-client-bundle-id`、`x-client-locale`、`x-client-timezone-offset`），不使用 `Authorization: Bearer`。
- 推理走 `https://api.deepseek.com/anthropic/v1/messages`（Anthropic Messages API），按账号余额计费，与 DeepSeek API Key 的余额互相独立。
- 为绕过 Magpie 插件宿主 `fetch` 触发的 CloudFront WAF 403，平台与模型列表请求使用 `node:https`；若设置了 `MAGPIE_https_proxy` / `HTTPS_PROXY` / `ALL_PROXY`，会通过 HTTP CONNECT 代理连接。
- token 只发往 `platform.deepseek.com` 和 `api.deepseek.com`，不写日志、不落盘到插件目录。

## 常见问题

- **HTTP 401 / `code: 40003`**：账号凭证过期，Magpie 会标记账号为需重新登录，重新执行 `magpie plugin login deepseek-account` 即可。
- **HTTP 402 Insufficient Balance**：鉴权成功但账号余额不足（含欠费），需先在 DeepSeek 平台充值；本插件不提供充值入口。
- **浏览器登录超时**：本地回调端口需允许浏览器访问 `127.0.0.1`；超时会自动调用 `auth_cancel` 并提示重试。

## 开发

```sh
bun install
magpie plugin add . --yes   # 从源码目录加载
```

入口 `index.mjs` 只导出插件函数 `DeepSeekAccountPlugin` 和 `_internal`（测试用辅助对象），符合 Magpie 的插件导出规范。

## License

MIT
