/**
 * Telegram 订阅到期提醒 Bot — Cloudflare Workers + KV
 *
 * Bot 命令：
 *   /start                绑定当前聊天、显示帮助和应用入口
 *   /help                 帮助
 *   /list                 列出所有订阅及剩余天数
 *   /add 名称 | 链接 | 2026-09-14            按到期时间添加
 *   /add 名称 | 链接 | 2026-09-01 | 3m       按开始时间 + 期限添加
 *   /del 名称             删除订阅
 *   /refresh 名称         保留期限，把开始时间重置为今天
 *   /remind [阈值...]     自定义提醒阈值，如 120d 1w 2w（可多个）
 *
 * Web App（Mini App）：
 *   GET  /            面板页面
 *   POST /api/subs    列表       POST /api/add  添加
 *   POST /api/del     删除       POST /api/refresh 续期
 *   POST /api/remind  提醒阈值（name 为空设全局默认，否则设该订阅单独阈值）
 *   均以 Authorization: tma <initData> 校验身份
 *
 * Cron：每天 09:00（北京时间）检测，进入自定义阈值期（默认到期前 14/7/0 天）后每天提醒。
 */

const SUBS_KEY = "subs";
const CHATS_KEY = "chats";
const REMINDERS_KEY = "reminders";
// 默认提醒阈值：到期前 14 / 7 / 0 天
const DEFAULT_REMINDERS = [14, 7, 0];

// 注意：MarkdownV2 中反引号代码块内只能转义 \ 和 `，其余特殊字符原样保留
const HELP = [
  "📅 *订阅到期提醒 Bot*",
  "",
  "`/list` — 列出所有订阅",
  "`/add 名称 \\| 链接 \\| 到期日` — 按到期时间添加，如：",
  "`/add ChatGPT | https://example.com | 2026-09-14`",
  "`/add 名称 \\| 链接 \\| 开始日 \\| 期限` — 按期限添加，期限如 `30d` / `3m` / `1y`：",
  "`/add Netflix | https://example.com | 2026-09-01 | 3m`",
  "`/del 名称` — 删除订阅",
  "`/refresh 名称` — 保留期限，开始时间重置为今天",
  "`/remind` — 查看默认提醒阈值",
  "`/remind 120d 1w 2w` — 设默认阈值（可多个，0 即到期当天）",
  "`/remind 名称 120d 1w` — 给某订阅单独设阈值",
].join("\n");

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      // 从 env 中读取配置
      const BOT_TOKEN = env.BOT_TOKEN;
      const WEBHOOK_SECRET = env.WEBHOOK_SECRET;
      const WEB_APP_URL = env.WEB_APP_URL;
      const ALLOWED_USERNAME = env.ALLOWED_USERNAME;

      if (request.method === "GET" && (path === "/" || path === "/app")) {
        return new Response(HTML_PAGE, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (request.method === "POST" && path.startsWith("/api/")) {
        return handleApi(request, path, env);
      }

      if (request.method === "POST") {
        // 校验 Telegram 携带的 secret_token
        if (WEBHOOK_SECRET) {
          const headerToken = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
          if (headerToken !== WEBHOOK_SECRET) {
            return new Response("unauthorized", { status: 401 });
          }
        }
        const update = await request.json();
        if (update.message) await handleMessage(update.message, env);
        return new Response("ok");
      }
      return new Response("ok");
    } catch (err) {
      // 返回详细错误方便排查，生产环境可改为通用信息
      console.error("Worker fetch error:", err);
      return new Response(`Internal Server Error: ${err.message || err}`, { status: 500 });
    }
  },

  async scheduled(event, env) {
    // 从 env 中读取配置（仅 dailyCheck 需要 TG_SUBBOT，它是全局绑定）
    await dailyCheck(env);
  },
};

// ---------- Telegram Bot API ----------

async function tg(method, body, BOT_TOKEN) {
  const url = new URL("https://api.telegram.org");
  url.pathname = "/bot" + BOT_TOKEN + "/" + encodeURIComponent(method);
  const res = await fetch(url.href, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

function sendMessage(chatId, text, extra, BOT_TOKEN) {
  return tg("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "MarkdownV2",
    ...extra,
  }, BOT_TOKEN);
}

// 操作结果等含用户文本的消息：不带 parse_mode，避免 Markdown 解析失败
function sendPlain(chatId, text, BOT_TOKEN) {
  return tg("sendMessage", { chat_id: chatId, text }, BOT_TOKEN);
}

function mdEscape(s) {
  // MarkdownV2: escape all special chars in plain text
  return s.replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}

// MarkdownV2 代码块内只需转义 ` 和 \
function mdCode(s) {
  return "`" + s.replace(/([`\\])/g, "\\$1") + "`";
}

// ---------- 存储 ----------

async function getSubs(env) {
  return (await env.TG_SUBBOT.get(SUBS_KEY, "json")) || [];
}
async function saveSubs(subs, env) {
  await env.TG_SUBBOT.put(SUBS_KEY, JSON.stringify(subs));
}
async function getChats(env) {
  return (await env.TG_SUBBOT.get(CHATS_KEY, "json")) || [];
}
async function addChat(chatId, env) {
  const chats = await getChats(env);
  if (!chats.includes(chatId)) {
    chats.push(chatId);
    await env.TG_SUBBOT.put(CHATS_KEY, JSON.stringify(chats));
  }
}

// 提醒阈值（到期前天数列表，降序），全局生效
async function getReminders(env) {
  const v = await env.TG_SUBBOT.get(REMINDERS_KEY, "json");
  if (Array.isArray(v) && v.length && v.every((n) => typeof n === "number" && n >= 0)) {
    return [...new Set(v)].sort((a, b) => b - a);
  }
  return [...DEFAULT_REMINDERS];
}
async function saveReminders(days, env) {
  await env.TG_SUBBOT.put(REMINDERS_KEY, JSON.stringify(days));
}

// ---------- 日期工具 ----------

function parseDate(s) {
  if (typeof s !== "string") return null;
  const parts = s.trim().split("-");
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if ([y, mo, d].some((n) => isNaN(n) || n <= 0)) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (isNaN(date.getTime())) return null;
  // 防止 2026-13-01 之类被自动进位
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date;
}
function fmtDate(d) {
  return d.toISOString().slice(0, 10);
}
function todayUTC() {
  return new Date();
}
function daysBetween(a, b) {
  return Math.round((b - a) / 86400000);
}

// 期限解析："30d" / "3m" / "1y" -> 天数
function parseDuration(s) {
  if (typeof s !== "string") return null;
  s = s.trim().toLowerCase();
  if (!s) return null;
  // 纯数字按天计，0 表示到期当天
  if (s !== "" && [...s].every((c) => c >= "0" && c <= "9")) return parseInt(s, 10);
  const unit = s.slice(-1);
  const num = parseInt(s.slice(0, -1), 10);
  if (isNaN(num)) return null;
  if (unit === "d") return num;
  if (unit === "w") return num * 7;
  if (unit === "m") return num * 30;
  if (unit === "y") return num * 365;
  return null;
}

// ---------- URL 校验（仅 http/https，拒绝本地/私有/保留地址） ----------

function isSafeUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  // IPv4 字面量：拒绝环回 / 私有 / 保留段
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = ipv4.slice(1).map(Number);
    if (a === 0 || a === 127 || a === 10) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  // IPv6 字面量：拒绝环回、未指定与唯一本地地址
  if (host.includes(":")) {
    if (host === "::1" || host === "::") return false;
    if (/^f[cd][0-9a-f]{2}:/i.test(host)) return false;
  }
  return true;
}

// ---------- 核心操作（bot 命令与 Web App 共用） ----------

async function coreAdd(name, url, d1, d2, env) {
  if (!name || !url || !d1) return { ok: false, error: "名称、链接、日期均不能为空。" };
  if (!isSafeUrl(url)) return { ok: false, error: "链接无效（仅支持 http/https 公网地址）。" };
  let start, expire, durationDays;
  if (d2) {
    start = parseDate(d1);
    durationDays = parseDuration(d2);
    if (!start || !durationDays) return { ok: false, error: "日期格式应为 YYYY-MM-DD，期限如 30d / 3m / 1y。" };
    expire = new Date(start.getTime() + durationDays * 86400000);
  } else {
    expire = parseDate(d1);
    if (!expire) return { ok: false, error: "日期格式应为 YYYY-MM-DD。" };
    start = todayUTC();
    durationDays = daysBetween(start, expire);
  }
  const subs = await getSubs(env);
  if (subs.some((s) => s.name === name)) return { ok: false, error: "已存在同名订阅。" };
  subs.push({
    id: crypto.randomUUID(),
    name,
    url,
    start: fmtDate(start),
    expire: fmtDate(expire),
    durationDays,
  });
  await saveSubs(subs, env);
  return { ok: true, message: `已添加，到期 ${fmtDate(expire)}，期限 ${durationDays} 天。` };
}

async function coreDel(name, env) {
  const subs = await getSubs(env);
  const idx = subs.findIndex((s) => s.name === name);
  if (idx === -1) return { ok: false, error: "未找到该订阅。" };
  const removed = subs.splice(idx, 1)[0];
  await saveSubs(subs, env);
  return { ok: true, message: `已删除 ${removed.name}。` };
}

async function coreRefresh(name, env) {
  const subs = await getSubs(env);
  const sub = subs.find((s) => s.name === name);
  if (!sub) return { ok: false, error: "未找到该订阅。" };
  const start = todayUTC();
  const dur = sub.durationDays || daysBetween(parseDate(sub.start), parseDate(sub.expire));
  sub.start = fmtDate(start);
  sub.durationDays = dur;
  sub.expire = fmtDate(new Date(start.getTime() + dur * 86400000));
  await saveSubs(subs, env);
  return { ok: true, message: `已刷新，新到期日 ${sub.expire}。` };
}

// 校验并归一化提醒阈值（非负整数天数组，去重降序）；无效返回 null
function normalizeReminders(days) {
  if (!Array.isArray(days) || days.length > 20) return null;
  for (const n of days) {
    if (typeof n !== "number" || !isFinite(n) || n < 0 || Math.round(n) !== n) return null;
  }
  return [...new Set(days)].sort((a, b) => b - a);
}

// 设置提醒阈值：name 为空设全局默认，否则设某订阅的单独阈值（空数组表示跟随默认）
async function coreSetRemind(name, days, env) {
  const norm = normalizeReminders(days);
  if (!norm) return { ok: false, error: "提醒阈值无效（应为非负整数天数的数组）。" };
  if (!name) {
    await saveReminders(norm, env);
    return { ok: true, reminders: norm, message: norm.length ? "默认提醒已设为到期前 " + fmtDurList(norm) + "。" : "默认提醒已清空。" };
  }
  const subs = await getSubs(env);
  const sub = subs.find((s) => s.name === name);
  if (!sub) return { ok: false, error: "未找到该订阅。" };
  sub.reminders = norm;
  await saveSubs(subs, env);
  return { ok: true, reminders: norm, message: norm.length ? "「" + name + "」提醒已设为到期前 " + fmtDurList(norm) + "。" : "「" + name + "」已恢复跟随默认提醒。" };
}

function listWithStatus(subs) {
  const now = todayUTC();
  return subs
    .map((s) => ({
      name: s.name,
      url: s.url,
      start: s.start,
      expire: s.expire,
      durationDays: s.durationDays,
      reminders: s.reminders || [],
      daysLeft: daysBetween(now, parseDate(s.expire)),
    }))
    .sort((a, b) => a.expire.localeCompare(b.expire));
}

// 把天数列表转成可读文字，如 [120,7,0] -> "120天、7天、到期当天"
function fmtDurList(days) {
  return days.map((d) => (d <= 0 ? "到期当天" : d + "天")).join("、");
}

// ---------- Bot 消息处理 ----------

async function handleMessage(msg, env) {
  const { BOT_TOKEN, ALLOWED_USERNAME, WEB_APP_URL } = env;
  const chatId = msg.chat.id;
  const from = msg.from || {};
  const allowed = (ALLOWED_USERNAME || "").replace(/^@/, "");
  if (!allowed || (from.username || "").toLowerCase() !== allowed.toLowerCase()) {
    await sendMessage(chatId, "⛔ 你没有权限使用这个 bot。", {}, BOT_TOKEN);
    return;
  }
  await addChat(chatId, env);

  const text = (msg.text || "").trim();
  const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();

  try {
    if (cmd === "/start") {
      await sendMessage(chatId, "📅 *订阅到期提醒 Bot*\n\n" + HELP, {
        reply_markup: {
          inline_keyboard: WEB_APP_URL
            ? [[{ text: "📅 打开订阅面板", web_app: { url: WEB_APP_URL } }]]
            : [],
        },
      }, BOT_TOKEN);
    } else if (cmd === "/help") {
      await sendMessage(chatId, HELP, {}, BOT_TOKEN);
    } else if (cmd === "/list") {
      const subs = listWithStatus(await getSubs(env));
      if (!subs.length) {
        await sendMessage(chatId, "暂无订阅，用 /add 添加。", {}, BOT_TOKEN);
        return;
      }
      const lines = subs.map((s) => {
        let status;
        if (s.daysLeft > 0) status = "剩余 *" + s.daysLeft + "* 天";
        else if (s.daysLeft === 0) status = "⚠️ *今天到期*";
        else status = "已过期 *" + -s.daysLeft + "* 天";
        const link = s.url ? "  [打开链接](" + mdLinkUrl(s.url) + ")" : "";
        return "• *" + mdEscape(s.name) + "* — 到期 `" + s.expire + "`，" + status + link;
      });
      await sendMessage(chatId, "📋 *订阅列表*\n\n" + lines.join("\n"), {}, BOT_TOKEN);
    } else if (cmd === "/add") {
      const body = text.replace(/^\/\S+\s*/, "");
      const parts = body.split("|").map((p) => p.trim());
      if (parts.length < 3 || parts.length > 4) {
        await sendMessage(chatId, "用法：`/add 名称 | 链接 | 到期日` 或 `/add 名称 | 链接 | 开始日 | 期限`", {}, BOT_TOKEN);
        return;
      }
      const r = await coreAdd(parts[0], parts[1], parts[2], parts[3], env);
      await sendPlain(chatId, (r.ok ? "✅ " : "❌ ") + (r.ok ? r.message : r.error), BOT_TOKEN);
    } else if (cmd === "/del" || cmd === "/delete" || cmd === "/rm") {
      const name = text.replace(/^\/\S+\s*/, "").trim();
      if (!name) {
        await sendMessage(chatId, "用法：`/del 名称`", {}, BOT_TOKEN);
        return;
      }
      const r = await coreDel(name, env);
      await sendPlain(chatId, (r.ok ? "🗑 " : "❌ ") + (r.ok ? r.message : r.error), BOT_TOKEN);
    } else if (cmd === "/remind" || cmd === "/setremind") {
      const body = text.replace(/^\/\S+\s*/, "").trim();
      const subs = await getSubs(env);
      if (!body) {
        const cur = await getReminders(env);
        await sendPlain(
          chatId,
          "默认提醒阈值（到期前）：" + fmtDurList(cur)
            + "\n\n设默认：/remind 120d 1w 2w\n设某订阅：/remind 名称 120d 1w 2w\n查看某订阅：/remind 名称",
          BOT_TOKEN
        );
        return;
      }
      const toks = body.split(/\s+/);
      // 首个 token 不是期限则视为订阅名；不存在时明确报错
      let target = null;
      if (parseDuration(toks[0]) == null) {
        const hit = subs.find((s) => s.name === toks[0]);
        if (hit) { target = toks[0]; toks.shift(); }
        else {
          await sendPlain(chatId, "❌ 未找到订阅「" + toks[0] + "」，用 /list 查看名称。", BOT_TOKEN);
          return;
        }
      }
      // 仅「名称」无期限 -> 查看该订阅的阈值
      if (target && toks.length === 0) {
        const sub = subs.find((s) => s.name === target);
        const list = sub.reminders && sub.reminders.length ? sub.reminders : await getReminders(env);
        await sendPlain(chatId, "「" + target + "」提醒阈值（到期前）：" + fmtDurList(list), BOT_TOKEN);
        return;
      }
      const days = [];
      for (const tok of toks) {
        const d = parseDuration(tok);
        if (d == null) {
          await sendPlain(chatId, "❌ 无效阈值：" + tok + "（支持 30d / 2w / 3m / 1y，0=到期当天）", BOT_TOKEN);
          return;
        }
        days.push(d);
      }
      if (!days.length) {
        await sendPlain(chatId, "❌ 请提供至少一个时间，如 120d 1w 2w", BOT_TOKEN);
        return;
      }
      const uniq = [...new Set(days)].sort((a, b) => b - a);
      if (target) {
        const sub = subs.find((s) => s.name === target);
        sub.reminders = uniq;
        await saveSubs(subs, env);
        await sendPlain(chatId, "✅ 「" + target + "」提醒阈值设为：" + fmtDurList(uniq), BOT_TOKEN);
      } else {
        await saveReminders(uniq, env);
        await sendPlain(chatId, "✅ 默认提醒阈值设为：" + fmtDurList(uniq) + "\n（未单独设阈值的订阅按此默认提醒）", BOT_TOKEN);
      }
    } else if (cmd === "/refresh") {
      const name = text.replace(/^\/\S+\s*/, "").trim();
      if (!name) {
        await sendMessage(chatId, "用法：`/refresh 名称`", {}, BOT_TOKEN);
        return;
      }
      const r = await coreRefresh(name, env);
      await sendPlain(chatId, (r.ok ? "🔄 " : "❌ ") + (r.ok ? r.message : r.error), BOT_TOKEN);
    } else {
      await sendMessage(chatId, "未知命令，发送 /help 查看帮助。", {}, BOT_TOKEN);
    }
  } catch (e) {
    await sendMessage(chatId, "❌ 出错：" + mdEscape(String(e && e.message ? e.message : e)), {}, BOT_TOKEN);
  }
}

// ---------- Web App：initData 校验 ----------

async function hmacHex(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// 按 Telegram Mini App 规范校验 initData 的 hash
async function validateInitData(initData, BOT_TOKEN) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const pairs = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const dataCheckString = pairs.map((kv) => kv.join("=")).join("\n");
  const secret = await hmacHex(new TextEncoder().encode("WebAppData"), BOT_TOKEN);
  const computed = await hmacHex(hexToBytes(secret), dataCheckString);
  if (computed !== hash) return null;
  const authDate = parseInt(params.get("auth_date") || "0", 10);
  if (!authDate || Date.now() / 1000 - authDate > 86400) return null; // 24h 有效
  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function handleApi(request, path, env) {
  const { BOT_TOKEN, ALLOWED_USERNAME } = env;
  const auth = request.headers.get("Authorization") || "";
  const initData = auth.startsWith("tma ") ? auth.slice(4) : "";
  const user = await validateInitData(initData, BOT_TOKEN);
  const allowed = (ALLOWED_USERNAME || "").replace(/^@/, "").toLowerCase();
  if (!user || (user.username || "").toLowerCase() !== allowed) {
    return jsonResp({ ok: false, error: "无权限" }, 403);
  }

  const body = await request.json().catch(() => ({}));
  switch (path) {
    case "/api/subs":
      return jsonResp({ ok: true, subs: listWithStatus(await getSubs(env)), defaultReminders: await getReminders(env) });
    case "/api/add":
      return jsonResp(await coreAdd((body.name || "").trim(), (body.url || "").trim(), body.date || "", body.duration || "", env));
    case "/api/del":
      return jsonResp(await coreDel((body.name || "").trim(), env));
    case "/api/refresh":
      return jsonResp(await coreRefresh((body.name || "").trim(), env));
    case "/api/remind":
      return jsonResp(await coreSetRemind((body.name || "").trim(), body.reminders, env));
    default:
      return jsonResp({ ok: false, error: "未知接口" }, 404);
  }
}

// ---------- 每日检测（cron 每天 09:00 北京时间触发） ----------

// MarkdownV2 行内链接的 URL 里 ) 和 \ 必须转义，否则整条消息被拒
function mdLinkUrl(url) {
  return url.split("\\").join("\\\\").split(")").join("\\)");
}

async function dailyCheck(env) {
  const BOT_TOKEN = env.BOT_TOKEN;
  const subs = await getSubs(env);
  const chats = await getChats(env);
  if (!subs.length || !chats.length) return;
  const globalThresholds = await getReminders(env);

  const now = todayUTC();
  const due = [];
  for (const sub of subs) {
    const expireDate = parseDate(sub.expire);
    if (!expireDate) continue; // 脏数据跳过，避免 NaN 比较导致永不提醒
    const left = daysBetween(now, expireDate);
    // 订阅单独设置过阈值则用它，否则回退全局默认；
    // 剩余天数落入任一阈值即提醒，**每天重复**，直到用户 /refresh 续期
    const thresholds =
      sub.reminders && sub.reminders.length
        ? [...new Set(sub.reminders)].sort((a, b) => b - a)
        : globalThresholds;
    if (thresholds.some((t) => left <= t)) due.push({ sub, left });
  }
  if (!due.length) return;

  // 到期日近的先发
  due.sort((a, b) => a.left - b.left);
  for (const { sub, left } of due) {
    const when =
      left < 0 ? "⚠️ *已过期*（" + -left + " 天）"
      : left === 0 ? "⚠️ *今天到期！*"
      : "⏰ *到期提醒*（剩余 *" + left + "* 天）";
    const link = sub.url ? "\n[打开链接](" + mdLinkUrl(sub.url) + ")" : "";
    for (const chatId of chats) {
      await sendMessage(
        chatId,
        when + "\n*" + mdEscape(sub.name) + "* 到期日 `" + sub.expire + "`" + link
          + "\n\n续订后用 " + mdCode("/refresh " + sub.name) + " 重置。",
        {},
        BOT_TOKEN
      );
    }
  }
}

// ---------- Mini App 页面 ----------
// 列表渲染不把任何数据拼进 JS 代码字符串：按钮只带 data-index，
// 点击时用事件委托从当前数组取值，避免代码注入。

const HTML_PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>订阅面板</title>
<script src="https://telegram.org/js/telegram-web-app.js"><\/script>
<style>
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  :root{
    --bg:var(--tg-theme-bg-color,#0e1621);
    --panel:var(--tg-theme-secondary-bg-color,#17212b);
    --text:var(--tg-theme-text-color,#ffffff);
    --sub:var(--tg-theme-hint-color,#7f91a4);
    --accent:var(--tg-theme-button-color,#2aabee);
    --accent-text:var(--tg-theme-button-text-color,#ffffff);
    --sep:rgba(255,255,255,.08); --track:rgba(255,255,255,.10);
    --danger:#ec5362; --warn:#f4a100;
  }
  html[data-tg="light"]{--sep:rgba(0,0,0,.08);--track:rgba(0,0,0,.07)}
  body{margin:0;background:var(--bg);color:var(--text);font-family:Roboto,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .page{max-width:520px;margin:0 auto;padding:16px 16px 96px;min-height:100vh}
  .head{display:flex;align-items:flex-start;justify-content:space-between}
  h1{font-size:20px;font-weight:500;margin:2px 0 2px}
  .summary{font-size:13px;color:var(--sub);margin:0 0 14px}
  .summary b{color:var(--danger);font-weight:600}
  .icon-btn{width:38px;height:38px;border-radius:50%;border:0;background:none;color:var(--sub);font-size:20px;cursor:pointer;flex:none}
  .icon-btn:active{background:var(--track)}
  .search{display:flex;align-items:center;gap:8px;background:var(--track);border-radius:22px;padding:0 14px;height:42px;margin-bottom:16px}
  .search svg{width:19px;height:19px;fill:var(--sub);flex:none}
  .search input{flex:1;min-width:0;border:0;background:none;outline:none;color:var(--text);font-size:15px;font-family:inherit}
  .search input::placeholder{color:var(--sub)}
  .list{background:var(--panel);border-radius:16px;overflow:hidden}
  .row{display:flex;gap:12px;width:100%;align-items:flex-start;text-align:left;background:none;border:0;color:var(--text);font-family:inherit;padding:13px 16px;cursor:pointer;position:relative}
  .row + .row::before{content:"";position:absolute;top:0;left:74px;right:0;height:1px;background:var(--sep)}
  .row:active{background:var(--track)}
  .avatar{flex:none;width:46px;height:46px;border-radius:50%;display:grid;place-items:center;color:#fff;font-size:19px;font-weight:500}
  .main{flex:1;min-width:0}
  .name{font-size:16px;font-weight:500;display:flex;align-items:center;gap:8px}
  .name .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .pill{flex:none;font-size:11px;font-weight:700;color:#fff;border-radius:9px;padding:2px 8px}
  .pill.danger{background:var(--danger)}.pill.warn{background:var(--warn)}.pill.info{background:var(--accent)}.pill.ok{background:#5a6b7a}
  .meta{display:block;font-size:13px;color:var(--sub);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .bar{display:block;height:3px;border-radius:2px;background:var(--track);margin-top:9px;overflow:hidden}
  .bar i{display:block;height:100%}
  .empty{text-align:center;color:var(--sub);padding:52px 20px;font-size:14px;line-height:1.7}

  .addbar{position:fixed;left:0;right:0;bottom:0;padding:10px 16px calc(10px + env(safe-area-inset-bottom,0px));background:var(--bg);z-index:15}
  .addbar .inner{max-width:488px;margin:0 auto}
  .btn-main{width:100%;height:48px;border:0;border-radius:12px;background:var(--accent);color:var(--accent-text);font-size:16px;font-weight:500;cursor:pointer;font-family:inherit}
  .btn-main:active{opacity:.85}
  .hidden{display:none!important}

  /* 详情弹层 */
  .dim{position:fixed;inset:0;background:rgba(0,0,0,.5);opacity:0;pointer-events:none;transition:opacity .25s;z-index:30}
  .dim.show{opacity:1;pointer-events:auto}
  .sheet{position:fixed;left:0;right:0;bottom:0;background:var(--panel);border-radius:20px 20px 0 0;transform:translateY(105%);transition:transform .3s cubic-bezier(.32,.72,.24,1);z-index:31;max-height:88vh;overflow-y:auto;padding:8px 0 calc(20px + env(safe-area-inset-bottom,0px))}
  .sheet.show{transform:translateY(0)}
  .sheet-inner{max-width:520px;margin:0 auto}
  .handle{width:32px;height:4px;border-radius:2px;background:var(--sub);opacity:.5;margin:4px auto 16px}
  .s-head{display:flex;gap:13px;align-items:center;padding:0 18px}
  .s-head .avatar{width:52px;height:52px;font-size:21px}
  .s-head h2{font-size:18px;font-weight:500;margin:0}
  .s-head p{font-size:13px;color:var(--sub);margin:4px 0 0}
  .sec{font-size:13px;font-weight:600;color:var(--accent);margin:22px 18px 8px;letter-spacing:.4px}
  .rows-box{margin:0 18px}
  .rows-box > div + div, .rows-box > button + button{border-top:1px solid var(--sep)}
  .field{display:flex;justify-content:space-between;padding:12px 2px;font-size:15px}
  .field .k{color:var(--sub)} .field .link{color:var(--accent)}
  .sw-row{display:flex;align-items:center;gap:12px;width:100%;background:none;border:0;color:var(--text);font-family:inherit;font-size:15px;padding:13px 2px;cursor:pointer;text-align:left}
  .sw-row .lbl{flex:1}
  .switch{flex:none;width:46px;height:27px;border-radius:14px;background:rgba(120,120,128,.45);position:relative;transition:background .18s}
  .switch::after{content:"";position:absolute;top:3px;left:4px;width:15px;height:15px;border-radius:50%;background:#fff;transition:.18s;box-shadow:0 1px 3px rgba(0,0,0,.3)}
  .switch.on{background:var(--accent)} .switch.on::after{left:25px;width:19px;height:19px;top:2px}
  .hint{font-size:12px;color:var(--sub);line-height:1.6;margin:8px 18px 0}
  .actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:18px 18px 0}
  .btn-sec{height:46px;border-radius:12px;border:0;font-size:15px;font-weight:500;cursor:pointer;font-family:inherit;background:var(--accent);color:var(--accent-text)}
  .btn-sec.plain{background:var(--track);color:var(--text)}
  .btn-sec:active,.btn-del:active{opacity:.75}
  .btn-del{display:block;width:calc(100% - 36px);margin:10px 18px 0;height:46px;border-radius:12px;border:0;background:none;color:var(--danger);font-size:15px;font-weight:500;cursor:pointer;font-family:inherit}

  /* 添加视图 */
  .back{display:flex;align-items:center;gap:2px;border:0;background:none;color:var(--accent);font-size:16px;cursor:pointer;font-family:inherit;padding:4px 0;margin-bottom:8px}
  .f{margin-bottom:18px}
  .f label{display:block;font-size:12px;font-weight:600;color:var(--sub);margin-bottom:2px}
  .f:focus-within label{color:var(--accent)}
  .f input{width:100%;border:0;background:none;outline:none;color:var(--text);font-size:16px;font-family:inherit;padding:9px 0 8px;border-bottom:1px solid var(--sep)}
  .f input:focus{border-bottom:2px solid var(--accent)}
  .f input::placeholder{color:var(--sub)}
  input[type="date"]{color-scheme:dark}
  html[data-tg="light"] input[type="date"]{color-scheme:light}
  .segmode{display:flex;background:var(--track);border-radius:11px;padding:2px;margin-bottom:16px}
  .segmode button{flex:1;border:0;background:none;padding:9px;border-radius:9px;font-size:14px;font-weight:500;color:var(--sub);cursor:pointer;font-family:inherit}
  .segmode button.on{background:var(--panel);color:var(--text);box-shadow:0 1px 4px rgba(0,0,0,.25)}
  .chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
  .chip{border:1px solid var(--sep);background:none;color:var(--text);border-radius:17px;padding:8px 14px;font-size:14px;cursor:pointer;font-family:inherit}
  .chip.on{background:var(--accent);color:var(--accent-text);border-color:var(--accent)}
  .preview{font-size:13px;color:var(--sub);line-height:1.65;background:var(--track);border-radius:12px;padding:11px 13px;margin-top:6px}
  .preview b{color:var(--accent)}

  .toast{position:fixed;left:50%;bottom:84px;transform:translate(-50%,8px);background:rgba(30,30,32,.94);color:#fff;font-size:13px;padding:9px 16px;border-radius:17px;opacity:0;pointer-events:none;transition:.2s;z-index:60;max-width:86vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .toast.show{opacity:1;transform:translate(-50%,0)}
</style>
</head>
<body>
<div class="page">
  <div id="view-list">
    <div class="head">
      <div>
        <h1>订阅面板</h1>
        <p class="summary" id="summary">加载中…</p>
      </div>
      <button class="icon-btn" id="btn-reload" title="刷新" aria-label="刷新">↻</button>
    </div>
    <div class="search">
      <svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"/></svg>
      <input id="search" type="search" placeholder="搜索订阅" aria-label="搜索订阅">
    </div>
    <div class="list" id="list"><div class="empty">加载中…</div></div>
  </div>

  <div id="view-add" class="hidden">
    <button class="back" id="add-back">‹ 返回</button>
    <h1 style="margin-bottom:16px">添加订阅</h1>
    <div class="f"><label for="f-name">名称</label><input id="f-name" placeholder="例如 ChatGPT Plus"></div>
    <div class="f"><label for="f-url">链接</label><input id="f-url" placeholder="https://..." inputmode="url"></div>
    <div class="segmode" id="seg-mode">
      <button class="on" data-v="expire" type="button">按到期日期</button>
      <button data-v="duration" type="button">开始日期 + 期限</button>
    </div>
    <div id="mode-expire"><div class="f"><label for="f-expire">到期日期</label><input id="f-expire" type="date"></div></div>
    <div id="mode-duration" class="hidden">
      <div class="f"><label for="f-start">开始日期</label><input id="f-start" type="date"></div>
      <div class="f"><label for="f-dur">期限（30d / 3m / 1y）</label><input id="f-dur" value="3m"></div>
      <div class="chips" id="dur-chips">
        <button class="chip" data-d="30d" type="button">30 天</button>
        <button class="chip on" data-d="3m" type="button">3 个月</button>
        <button class="chip" data-d="6m" type="button">6 个月</button>
        <button class="chip" data-d="1y" type="button">1 年</button>
      </div>
    </div>
    <p class="preview" id="add-preview"></p>
    <button class="btn-main" id="add-submit" style="margin-top:18px">添加订阅</button>
  </div>
</div>

<div class="addbar" id="addbar"><div class="inner"><button class="btn-main" id="btn-add-open">＋ 添加订阅</button></div></div>

<div class="dim" id="dim"></div>
<section class="sheet" id="sheet" aria-label="订阅详情">
  <div class="sheet-inner">
    <div class="handle"></div>
    <div class="s-head">
      <div class="avatar" id="d-avatar">?</div>
      <div><h2 id="d-name"></h2><p id="d-status"></p></div>
    </div>
    <p class="sec">订阅信息</p>
    <div class="rows-box">
      <div class="field"><span class="k">开始日期</span><span id="d-start"></span></div>
      <div class="field"><span class="k">到期日期</span><span id="d-expire"></span></div>
      <div class="field"><span class="k">期限</span><span id="d-dur"></span></div>
      <div class="field"><span class="k">链接</span><span class="link" id="d-url"></span></div>
    </div>
    <p class="sec">提醒阈值</p>
    <div class="rows-box" id="d-switches"></div>
    <p class="hint" id="d-hint"></p>
    <div class="actions">
      <button class="btn-sec" id="d-open">打开链接</button>
      <button class="btn-sec plain" id="d-refresh">续期</button>
    </div>
    <button class="btn-del" id="d-delete">删除订阅</button>
  </div>
</section>

<div class="toast" id="toast"></div>

<script>
var tg = (window.Telegram && window.Telegram.WebApp) || {};
try { if (tg.expand) tg.expand(); if (tg.ready) tg.ready(); } catch (e) {}
if (tg.colorScheme) document.documentElement.dataset.tg = tg.colorScheme;

var current = [];
var defaultReminders = [14, 7, 0];
var curIdx = 0;
var mode = "expire";
var BASE_REMINDERS = [90, 30, 14, 7, 1, 0];

function api(path, body) {
  return fetch(path, {
    method: "POST",
    headers: { Authorization: "tma " + (tg.initData || ""), "Content-Type": "application/json" },
    body: JSON.stringify(body || {})
  }).then(function (r) { return r.json(); }).catch(function () {
    return { ok: false, error: "网络异常，请重试" };
  });
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function hap() {
  try { if (tg.HapticFeedback) tg.HapticFeedback.impactOccurred("light"); } catch (e) {}
}
function fmtMD(iso) {
  var p = String(iso).split("-");
  return parseInt(p[1], 10) + "月" + parseInt(p[2], 10) + "日";
}
function statusOf(s) {
  var d = s.daysLeft;
  if (d < 0) return { t: "已过期 " + (-d) + " 天", c: "danger", col: "var(--danger)" };
  if (d === 0) return { t: "今天到期", c: "danger", col: "var(--danger)" };
  if (d <= 7) return { t: "还剩 " + d + " 天", c: "warn", col: "var(--warn)" };
  if (d <= 30) return { t: "还剩 " + d + " 天", c: "info", col: "var(--accent)" };
  return { t: "还剩 " + d + " 天", c: "ok", col: "#5a6b7a" };
}
function progress(s) {
  var a = Date.parse(s.start + "T00:00:00Z"), b = Date.parse(s.expire + "T00:00:00Z");
  if (isNaN(a) || isNaN(b) || b <= a) return 0;
  var p = Math.round((Date.now() - a) / (b - a) * 100);
  return Math.max(2, Math.min(100, p));
}
function fmtDays(days) {
  return days.map(function (d) { return d === 0 ? "到期当天" : "前 " + d + " 天"; }).join("、");
}
function notify(text) {
  var t = document.getElementById("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(notify._t);
  notify._t = setTimeout(function () { t.classList.remove("show"); }, 2100);
}

function render() {
  var q = (document.getElementById("search").value || "").trim().toLowerCase();
  var html = "";
  current.forEach(function (s, i) {
    if (q && s.name.toLowerCase().indexOf(q) < 0) return;
    var x = statusOf(s);
    html += '<button class="row" data-i="' + i + '">'
      + '<span class="avatar" style="background:' + avatarColor(s.name) + '">' + esc(s.name.charAt(0)) + "</span>"
      + '<span class="main"><span class="name"><span class="nm">' + esc(s.name) + '</span>'
      + '<span class="pill ' + x.c + '">' + x.t + "</span></span>"
      + '<span class="meta">' + esc(fmtMD(s.expire)) + "到期 · 期限 " + esc(s.durationDays) + " 天 · " + esc(s.expire) + "</span>"
      + '<span class="bar"><i style="width:' + progress(s) + "%;background:" + x.col + '"></i></span></span></button>';
  });
  document.getElementById("list").innerHTML = html || '<div class="empty">' + (current.length ? "没有匹配的订阅" : "暂无订阅，点击下方添加") + "</div>";

  var ex = current.filter(function (s) { return s.daysLeft < 0; }).length;
  var soon = current.filter(function (s) { return s.daysLeft >= 0 && s.daysLeft <= 7; }).length;
  document.getElementById("summary").innerHTML =
    "共 " + current.length + " 个订阅 · <b>" + ex + " 个已过期，" + soon + " 个 7 天内到期</b>";
}
function avatarColor(name) {
  var colors = ["#10a37f", "#2aabee", "#d97757", "#3693f3", "#1db954", "#ff0033", "#8e44ad", "#e67e22", "#16a085", "#c0392b"];
  var h = 0;
  for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return colors[h % colors.length];
}
function load(announce) {
  return api("/api/subs").then(function (data) {
    if (data.ok) {
      current = data.subs;
      if (data.defaultReminders && data.defaultReminders.length) defaultReminders = data.defaultReminders;
      render();
      if (announce) notify("已加载 " + data.subs.length + " 个订阅");
    } else {
      document.getElementById("summary").textContent = data.error || "加载失败";
      document.getElementById("list").innerHTML = '<div class="empty">' + esc(data.error || "加载失败") + "<br>请关闭后重新打开，或点右上角刷新重试</div>";
      notify(data.error || "加载失败");
    }
    return data;
  });
}

function closeDetail() {
  document.getElementById("sheet").classList.remove("show");
  document.getElementById("dim").classList.remove("show");
}
function openDetail(idx) {
  curIdx = idx;
  var s = current[idx];
  if (!s) return;
  hap();
  var x = statusOf(s);
  var av = document.getElementById("d-avatar");
  av.textContent = s.name.charAt(0);
  av.style.background = avatarColor(s.name);
  document.getElementById("d-name").textContent = s.name;
  document.getElementById("d-status").textContent = x.t + " · " + fmtMD(s.expire) + "到期";
  document.getElementById("d-start").textContent = s.start;
  document.getElementById("d-expire").textContent = s.expire;
  document.getElementById("d-dur").textContent = s.durationDays + " 天";
  document.getElementById("d-url").textContent = String(s.url || "").replace(/^https?:\\/\\//, "");

  var own = s.reminders && s.reminders.length ? s.reminders : [];
  var opts = BASE_REMINDERS.concat(own, defaultReminders)
    .filter(function (v, i, a) { return a.indexOf(v) === i; })
    .sort(function (a, b) { return b - a; });
  document.getElementById("d-hint").textContent = own.length
    ? "该订阅使用单独阈值（到期前 " + fmtDays(own) + "），每天早上 9 点提醒。"
    : "跟随默认提醒（到期前 " + fmtDays(defaultReminders) + "），进入阈值后每天早上 9 点提醒。打开任意开关即改为单独设置。";
  var wrap = document.getElementById("d-switches");
  wrap.innerHTML = "";
  opts.forEach(function (d) {
    var b = document.createElement("button");
    b.className = "sw-row";
    b.type = "button";
    var lbl = document.createElement("span");
    lbl.className = "lbl";
    lbl.textContent = d === 0 ? "到期当天" : "到期前 " + d + " 天";
    var sw = document.createElement("span");
    sw.className = "switch" + (own.indexOf(d) >= 0 ? " on" : "");
    b.appendChild(lbl);
    b.appendChild(sw);
    b.addEventListener("click", function () {
      hap();
      var arr = (s.reminders || []).slice();
      var j = arr.indexOf(d);
      if (j >= 0) arr.splice(j, 1); else arr.push(d);
      arr.sort(function (p, q2) { return q2 - p; });
      sw.classList.toggle("on");
      api("/api/remind", { name: s.name, reminders: arr }).then(function (data) {
        if (data.ok) {
          s.reminders = arr;
          notify(arr.length ? "提醒设为到期前 " + fmtDays(arr) : "已恢复默认提醒");
          openDetailRefreshHint(s);
        } else {
          sw.classList.toggle("on");
          notify(data.error || "保存失败");
        }
      });
    });
    wrap.appendChild(b);
  });

  document.getElementById("sheet").classList.add("show");
  document.getElementById("dim").classList.add("show");
}
function openDetailRefreshHint(s) {
  var own = s.reminders && s.reminders.length ? s.reminders : [];
  document.getElementById("d-hint").textContent = own.length
    ? "该订阅使用单独阈值（到期前 " + fmtDays(own) + "），每天早上 9 点提醒。"
    : "跟随默认提醒（到期前 " + fmtDays(defaultReminders) + "），进入阈值后每天早上 9 点提醒。打开任意开关即改为单独设置。";
}
document.getElementById("list").addEventListener("click", function (ev) {
  var row = ev.target.closest("[data-i]");
  if (row) openDetail(parseInt(row.getAttribute("data-i"), 10));
});
document.getElementById("dim").addEventListener("click", closeDetail);
document.getElementById("d-open").addEventListener("click", function () {
  var s = current[curIdx];
  if (!s || !s.url) return;
  if (tg.openLink) tg.openLink(s.url); else window.open(s.url, "_blank");
});
document.getElementById("d-refresh").addEventListener("click", function () {
  var s = current[curIdx];
  if (!s) return;
  api("/api/refresh", { name: s.name }).then(function (data) {
    notify(data.ok ? data.message : data.error);
    if (data.ok) { closeDetail(); load(false); }
  });
});
document.getElementById("d-delete").addEventListener("click", function () {
  var s = current[curIdx];
  if (!s) return;
  var doDel = function () {
    api("/api/del", { name: s.name }).then(function (data) {
      notify(data.ok ? data.message : data.error);
      if (data.ok) { closeDetail(); load(false); }
    });
  };
  var msg = "删除「" + s.name + "」？此操作无法撤销。";
  if (tg.showConfirm) tg.showConfirm(msg, function (ok) { if (ok) doDel(); });
  else if (window.confirm(msg)) doDel();
});
document.getElementById("search").addEventListener("input", render);
document.getElementById("btn-reload").addEventListener("click", function () { load(true); });

/* 添加视图 */
function showAdd(show) {
  document.getElementById("view-list").classList.toggle("hidden", show);
  document.getElementById("view-add").classList.toggle("hidden", !show);
  document.getElementById("addbar").classList.toggle("hidden", show);
  if (show) updatePreview();
}
document.getElementById("btn-add-open").addEventListener("click", function () { showAdd(true); });
document.getElementById("add-back").addEventListener("click", function () { showAdd(false); });
document.getElementById("seg-mode").addEventListener("click", function (ev) {
  var b = ev.target.closest("button");
  if (!b) return;
  mode = b.getAttribute("data-v");
  this.querySelectorAll("button").forEach(function (x) { x.classList.toggle("on", x === b); });
  document.getElementById("mode-expire").classList.toggle("hidden", mode !== "expire");
  document.getElementById("mode-duration").classList.toggle("hidden", mode !== "duration");
  updatePreview();
});
document.getElementById("dur-chips").addEventListener("click", function (ev) {
  var b = ev.target.closest(".chip");
  if (!b) return;
  this.querySelectorAll(".chip").forEach(function (x) { x.classList.remove("on"); });
  b.classList.add("on");
  document.getElementById("f-dur").value = b.getAttribute("data-d");
  updatePreview();
});
function parseDur(v) {
  v = String(v || "").trim().toLowerCase();
  if (!v) return null;
  if (/^\\d+$/.test(v)) return parseInt(v, 10);
  var n = parseInt(v, 10), u = v.slice(-1);
  if (isNaN(n)) return null;
  return u === "d" ? n : u === "w" ? n * 7 : u === "m" ? n * 30 : u === "y" ? n * 365 : null;
}
function isoDay(offset) {
  return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
}
function updatePreview() {
  var el = document.getElementById("add-preview");
  if (mode === "expire") {
    var v = document.getElementById("f-expire").value;
    if (!v) { el.textContent = "请选择到期日期。"; return; }
    var d = Math.round((Date.parse(v + "T00:00:00Z") - Date.now()) / 86400000);
    el.innerHTML = "到期日 <b>" + esc(v) + "</b>，" + (d >= 0 ? "从今天起还有 <b>" + d + " 天</b>。" : "已过期 <b>" + (-d) + " 天</b>，建议直接续期。");
  } else {
    var s = document.getElementById("f-start").value;
    var dur = parseDur(document.getElementById("f-dur").value);
    if (!s || !dur) { el.textContent = "请选择开始日期并填写期限，如 3m。"; return; }
    var exp = new Date(Date.parse(s + "T00:00:00Z") + dur * 86400000).toISOString().slice(0, 10);
    el.innerHTML = "开始 <b>" + esc(s) + "</b> · 期限 <b>" + dur + " 天</b> · 到期预计 <b>" + esc(exp) + "</b>。";
  }
}
["f-expire", "f-start", "f-dur"].forEach(function (id) {
  document.getElementById(id).addEventListener("input", updatePreview);
});
document.getElementById("f-expire").value = isoDay(31);
document.getElementById("f-start").value = isoDay(0);
document.getElementById("add-submit").addEventListener("click", function () {
  var name = document.getElementById("f-name").value.trim();
  var url = document.getElementById("f-url").value.trim();
  var date = mode === "expire" ? document.getElementById("f-expire").value : document.getElementById("f-start").value;
  var duration = mode === "duration" ? document.getElementById("f-dur").value.trim() : "";
  if (!name || !url || !date) { notify("请填写名称、链接和日期"); return; }
  if (mode === "duration" && !duration) { notify("请填写期限，如 3m"); return; }
  api("/api/add", { name: name, url: url, date: date, duration: duration }).then(function (data) {
    notify(data.ok ? data.message : data.error);
    if (data.ok) {
      document.getElementById("f-name").value = "";
      document.getElementById("f-url").value = "";
      showAdd(false);
      load(false);
    }
  });
});

load(false);
<\/script>
</body>
</html>`;
