import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { connect as netConnect } from "node:net"
import { connect as tlsConnect } from "node:tls"
import { request as httpsRequest } from "node:https"
import { arch, platform, release } from "node:os"

const PROVIDER = "deepseek-account"
const PLATFORM = "https://platform.deepseek.com"
const API = "https://api.deepseek.com"
const ANTHROPIC_API = API + "/anthropic/v1"

// Magpie's patched fetch trips DeepSeek's CloudFront WAF; plain node HTTPS through its proxy works.
function proxyUrl() {
  const raw = process.env.MAGPIE_https_proxy || process.env.HTTPS_PROXY || process.env.MAGPIE_all_proxy || process.env.ALL_PROXY
  try { return raw ? new URL(raw) : null } catch { return null }
}

function httpsFetch(url, { method = "GET", headers = {}, body, signal } = {}) {
  const u = new URL(url)
  const proxy = proxyUrl()
  headers = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined))
  return new Promise((resolve, reject) => {
    let socket
    let settled = false
    const abort = () => {
      if (settled) return
      settled = true
      socket?.destroy()
      reject(Object.assign(new Error("请求已取消"), { name: "AbortError" }))
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener("abort", abort)
      fn(value)
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener("abort", abort, { once: true })
    const send = (tls) => {
      socket = tls
      const req = httpsRequest(u, {
        method,
        headers,
        agent: false,
        createConnection: () => tls,
      }, (res) => {
        const chunks = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () => {
          const text = () => Buffer.concat(chunks).toString("utf8")
          finish(resolve, {
            status: res.statusCode || 0,
            ok: res.statusCode >= 200 && res.statusCode < 300,
            headers: res.headers,
            text,
            async json() { return JSON.parse(text()) },
          })
        })
        res.on("error", (e) => finish(reject, e))
      })
      req.on("error", (e) => finish(reject, e))
      if (body) req.write(body)
      req.end()
    }
    if (proxy) {
      socket = netConnect(Number(proxy.port) || 80, proxy.hostname, () => {
        const target = u.hostname + ":" + (u.port || 443)
        const auth = proxy.username
          ? "Proxy-Authorization: Basic " + Buffer.from(decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password || "")).toString("base64") + "\r\n"
          : ""
        socket.write("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n" + auth + "\r\n")
      })
      let buf = ""
      const onData = (chunk) => {
        buf += chunk.toString()
        const end = buf.indexOf("\r\n\r\n")
        if (end === -1) return
        socket.removeListener("data", onData)
        const status = Number(buf.slice(0, end).split("\r\n")[0].split(" ")[1])
        if (status !== 200) return finish(reject, new Error("代理 CONNECT 失败: " + status))
        send(tlsConnect({ socket, servername: u.hostname }))
      }
      socket.on("data", onData)
      socket.on("error", (e) => finish(reject, e))
    } else {
      send(tlsConnect({ host: u.hostname, port: Number(u.port) || 443, servername: u.hostname }))
    }
  })
}

function clientHeaders() {
  return {
    "x-client-platform": "desktop-" + (platform() === "darwin" ? "mac" : platform() === "win32" ? "win" : "linux"),
    "x-client-version": "0.3.0-rc.5",
    "x-client-bundle-id": "",
    "x-client-locale": "zh_CN",
    "x-client-timezone-offset": String(-new Date().getTimezoneOffset() * 60),
  }
}

// Both a raw payload.token and a "payload.token = ..." / grant JSON paste work.
function tokenOf(auth) {
  let raw = String(auth?.key ?? auth?.access ?? "").trim()
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw)
      raw = String(parsed?.data?.biz_data?.token ?? parsed?.token ?? raw)
    } catch {}
  }
  return raw.replace(/^(?:payload\.)?token\s*[:=]\s*/i, "").trim()
}

function platformHeaders(token) {
  return { ...clientHeaders(), "x-dsh-auth-token": token, "user-agent": "Bun/1.4.4" }
}

function expired(message) {
  return Object.assign(new Error(message), { signIn: "expired" })
}

async function platformRequest(path, payload, token) {
  const body = payload ? JSON.stringify(payload) : undefined
  const res = await httpsFetch(PLATFORM + path, {
    method: body ? "POST" : "GET",
    headers: {
      ...platformHeaders(token),
      ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
    },
    body,
    signal: AbortSignal.timeout(20000),
  })
  if (res.status === 401) throw expired("DeepSeek 账号登录已过期，请重新登录")
  if (!res.ok) throw new Error("DeepSeek answered " + res.status + ": " + (await res.text()).slice(0, 200))
  const answer = await res.json()
  if (answer?.code === 40003) throw expired("DeepSeek 账号登录已过期，请重新登录")
  if (answer?.code !== 0 || answer?.data?.biz_code !== 0) {
    throw new Error(answer?.data?.biz_msg || answer?.msg || "DeepSeek 请求失败")
  }
  return answer?.data?.biz_data ?? {}
}

async function browserSignIn() {
  const verifier = randomBytes(32).toString("base64url")
  const state = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  let server, timer, hostPort, redirectUri, authorizeId, settled = false, received = false
  let resolveDone
  const done = new Promise((resolve) => { resolveDone = resolve })
  const finish = (result) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    server?.close()
    server?.closeIdleConnections?.()
    resolveDone(result)
  }
  const cancel = () => authorizeId
    ? platformRequest("/auth-api/v0/dsh/auth_cancel", { authorize_id: authorizeId, code_verifier: verifier }).catch(() => {})
    : Promise.resolve()
  const reply = (res, status, text) => {
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'",
    })
    res.end('<!doctype html><meta charset="utf-8"><title>DeepSeek 登录</title><p style="font:16px system-ui;padding:32px">' + text + "</p>")
  }

  server = createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1")
    if (req.headers.host !== hostPort || u.pathname !== "/oauth/callback" || req.method !== "GET") {
      return reply(res, 404, "页面不存在")
    }
    const q = u.searchParams
    if (q.getAll("state").length !== 1 || q.getAll("code").length > 1) {
      return reply(res, 400, "回调参数无效")
    }
    const got = Buffer.from(q.get("state") || "")
    const want = Buffer.from(state)
    if (got.length !== want.length || !timingSafeEqual(got, want)) {
      return reply(res, 400, "回调不属于本次登录")
    }
    if (settled || received) return reply(res, 409, "本次登录已处理，请回到 Magpie 查看结果")
    received = true
    if (q.get("error")) {
      reply(res, 400, "登录被拒绝，请回到 Magpie 重试")
      return finish({ type: "failed", error: "DeepSeek 授权失败：" + q.get("error") })
    }
    const code = q.get("code")
    if (!code) {
      reply(res, 400, "缺少授权码")
      return finish({ type: "failed", error: "DeepSeek 回调缺少授权码" })
    }
    try {
      const data = await platformRequest("/auth-api/v0/dsh/auth_exchange", {
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        device_id: randomUUID(),
        device_model: platform() + "-" + arch(),
        os_version: platform() + " " + release(),
      })
      const token = data.token
      if (!token || !/^[\x21-\x7e]+$/.test(token)) throw new Error("DeepSeek 没有返回有效的账号 token")
      let metadata = {}
      try {
        const profile = await platformRequest("/auth-api/v0/users/current", undefined, token)
        const name = profile?.id_profile?.name || profile?.email || profile?.mobile_number
        if (name) metadata.accountId = name
        if (profile?.id_profile?.name) metadata.name = profile.id_profile.name
      } catch {}
      reply(res, 200, "登录成功，可以关闭此页面并回到 Magpie。")
      finish({ type: "success", key: token, metadata })
    } catch (e) {
      reply(res, 502, "登录未完成，请回到 Magpie 查看原因后重试")
      finish({ type: "failed", error: e?.message ?? String(e) })
    }
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  hostPort = "127.0.0.1:" + server.address().port
  redirectUri = "http://" + hostPort + "/oauth/callback"
  const init = await platformRequest("/auth-api/v0/dsh/auth_init", {
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    redirect_uri: redirectUri,
    locale: "zh_CN",
    login_source: "desktop",
  })
  authorizeId = init.authorize_id
  timer = setTimeout(() => {
    cancel()
    finish({ type: "failed", error: "DeepSeek 登录超时，请重试" })
  }, Math.min(600000, Math.max(30000, (Number(init.expires_in) || 600) * 1000)))
  timer.unref?.()
  return {
    url: init.authorize_url,
    instructions: "在浏览器完成 DeepSeek 账号登录，授权成功后会自动回到 Magpie。",
    method: "auto",
    async callback(_code, { signal } = {}) {
      signal?.addEventListener("abort", () => {
        cancel()
        finish({ type: "failed", error: "登录已取消" })
      }, { once: true })
      return await done
    },
  }
}

export const DeepSeekAccountPlugin = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= {
      name: "DeepSeek Account",
      npm: "@ai-sdk/anthropic",
      api: ANTHROPIC_API,
      models: {
        "deepseek-flash": {
          name: "DeepSeek-V4.1-Flash",
          limit: { context: 1048576, output: 393216 },
          tool_call: true,
          modalities: { input: ["text", "image"], output: ["text"] },
        },
        "deepseek-v4-pro": {
          name: "DeepSeek-V4-Pro",
          limit: { context: 1048576, output: 393216 },
          tool_call: true,
          modalities: { input: ["text"], output: ["text"] },
        },
      },
    }
  },
  auth: {
    provider: PROVIDER,
    methods: [
      {
        type: "api",
        label: "DeepSeek 账号 Token (payload.token)",
        placeholder: "o0qu…",
      },
      {
        type: "oauth",
        label: "浏览器登录 DeepSeek 账号",
        async authorize() { return await browserSignIn() },
      },
    ],
    async loader(getAuth) {
      const token = tokenOf(await getAuth())
      if (!token) return {}
      return {
        baseURL: ANTHROPIC_API,
        apiKey: token,
        headers: platformHeaders(token),
      }
    },
    async usage(getAuth) {
      const token = tokenOf(await getAuth())
      if (!token) return { error: "未登录 DeepSeek 账号", windows: [] }
      try {
        const [profile, summary] = await Promise.all([
          platformRequest("/auth-api/v0/users/current", undefined, token),
          platformRequest("/api/v0/users/get_user_summary", undefined, token),
        ])
        const wallets = [...(summary.normal_wallets || []), ...(summary.bonus_wallets || [])]
        const currency = wallets[0]?.currency || profile?.currency || "CNY"
        const sign = currency === "CNY" ? "¥" : currency === "USD" ? "$" : currency + " "
        const balance = wallets.reduce((sum, w) => sum + (Number(w.balance) || 0), 0)
        const totalCost = (summary.total_costs || []).reduce((sum, c) => sum + (Number(c.amount) || 0), 0)
        const money = (n) => sign + Number(n.toFixed(4))
        return {
          plan: "DeepSeek 账号",
          user: profile?.id_profile?.name || profile?.email || profile?.mobile_number || profile?.id,
          balance,
          windows: [{
            name: "账户余额",
            balance,
            balanceText: money(balance) + " · 累计消费 " + money(totalCost),
          }],
        }
      } catch (e) {
        return { error: e?.message ?? String(e), ...(e?.signIn ? { signIn: e.signIn } : {}), windows: [] }
      }
    },
  },
  provider: {
    id: PROVIDER,
    async models(provider, { auth } = {}) {
      const token = tokenOf(auth)
      if (!token) return provider.models
      try {
        const res = await httpsFetch(API + "/models", {
          headers: platformHeaders(token),
          signal: AbortSignal.timeout(15000),
        })
        if (res.status === 401) throw expired("DeepSeek 账号登录已过期，请重新登录")
        if (!res.ok) return provider.models
        const { data } = await res.json()
        if (!Array.isArray(data) || !data.length) return provider.models
        return Object.fromEntries(data.map((m) => [m.id, {
          ...(provider.models?.[m.id] || {}),
          name: m.name || m.id,
          tool_call: true,
          ...(m.context_window ? { limit: { context: m.context_window, output: m.max_output_tokens || 8192 } } : {}),
          ...(Array.isArray(m.input_modalities) ? { modalities: { input: m.input_modalities, output: m.output_modalities || ["text"] } } : {}),
          ...(m.effort?.supported_levels?.length ? { variants: Object.fromEntries(m.effort.supported_levels.map((v) => [v, {}])) } : {}),
        }]))
      } catch (e) {
        if (e?.signIn === "expired") throw e
        return provider.models
      }
    },
  },
})

export const _internal = { tokenOf, platformHeaders, platformRequest, httpsFetch }
