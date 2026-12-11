// tail-trim.middleware.js
//
// Strip a provider-added "tail" off the END of a reply — e.g.
// "\n\n——本回复由XX中转生成" or "\n\nvia xxx.com" — for the providers you
// list, streaming (SSE) or whole (JSON), across all four gateway protocols
// (chat / responses / anthropic / gemini). Every other provider's replies
// pass through byte-for-byte.
//
//   options: { "providerTails": { "<provider id or name>": ["<tail>", …] } }
//   a tail is a literal string, or { "regex": "…", "flags": "…", "maxLen": 200 }
//   to match a pattern at the end (maxLen = longest possible match, for the
//   sliding window; default 200).
//
// Only the end is matched (endsWith), never the middle, so the same words
// in the body are left alone. A tail split across two streamed events is
// caught: the last `window` characters are held back and only released once
// they can no longer be the tail (the sliding window below).
//
// No `events` export on purpose: Chat Completions and Gemini events have no
// name, so declaring `events` would stop onEvent from ever seeing them
// (plugins/middleware/middleware.go event()). We dispatch on ev shape.

export const options = {
  // provider id or display name -> tail strings, matched at the end of the reply
  providerTails: {},
}

// --- provider match / per-request state -----------------------------------

// setup fills ctx.state for this request from the matched provider, or sets
// trim=false so every hook passes through untouched.
function setup(ctx) {
  const map = (ctx.options && ctx.options.providerTails) || {}
  const p = ctx.provider || {}
  let raw = map[p.id] != null ? map[p.id] : map[p.name]
  raw = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : []
  // entry: string (literal) or { regex, flags?, maxLen? } (matches at the end)
  const tails = []
  for (const t of raw) {
    if (typeof t === "string" && t.length) {
      tails.push({ lit: t, len: t.length })
    } else if (t && typeof t.regex === "string") {
      try {
        const flags = (typeof t.flags === "string" ? t.flags : "").replace(/g/g, "")
        const maxLen = Number.isFinite(t.maxLen) && t.maxLen > 0 ? t.maxLen : 200
        tails.push({ re: new RegExp("(?:" + t.regex + ")$", flags), len: maxLen })
      } catch {
        // bad regex: skip it, fail-open for this entry
      }
    }
  }
  const st = ctx.state
  if (tails.length === 0) {
    st.trim = false
    return
  }
  tails.sort((a, b) => b.len - a.len) // longest first: longest tail wins
  st.trim = true
  st.tails = tails
  st.window = tails[0].len + 2 // +2 for trailing punctuation/space slack
  st.buf = ""
}

// ensure runs setup once if onProvider hasn't (it always has in practice).
function ensure(ctx) {
  if (ctx.state.trim === undefined) setup(ctx)
  return ctx.state.trim === true
}

// --- tail helpers ---------------------------------------------------------

// stripEnd returns text with one trailing tail removed (longest match wins),
// or text unchanged when none matches. Literal entries use endsWith; regex
// entries must match at the end of text.
function stripEnd(text, tails) {
  let best = 0
  for (let i = 0; i < tails.length; i++) {
    const t = tails[i]
    if (t.lit != null) {
      if (text.endsWith(t.lit)) best = Math.max(best, t.lit.length)
    } else {
      t.re.lastIndex = 0
      const m = t.re.exec(text)
      if (m) best = Math.max(best, m[0].length)
    }
  }
  return best ? text.slice(0, text.length - best) : text
}

// release appends text to the per-request buffer and returns the part that is
// safe to send now, holding the last `window` characters back (they might be
// the start of a tail). Returns "" when everything is held.
function release(st, text) {
  const buf = st.buf + text
  if (buf.length <= st.window) {
    st.buf = buf
    return ""
  }
  const k = buf.length - st.window
  st.buf = buf.slice(k)
  return buf.slice(0, k)
}

// --- hooks ----------------------------------------------------------------

export function onProvider(body, ctx) {
  setup(ctx)
}

export function onEvent(ev, ctx) {
  if (!ensure(ctx)) return
  const st = ctx.state
  switch (ctx.protocol) {
    case "chat":
      return chatEvent(ev, st)
    case "gemini":
      return geminiEvent(ev, st)
    case "responses":
      return responsesEvent(ev, st)
    case "anthropic":
      return anthropicEvent(ev, st)
  }
}

export function onResponse(body, ctx) {
  if (!ensure(ctx) || ctx.status >= 400) return
  const tails = ctx.state.tails
  let changed = false
  const fix = (obj, key) => {
    if (obj && typeof obj[key] === "string") {
      const u = stripEnd(obj[key], tails)
      if (u !== obj[key]) {
        obj[key] = u
        changed = true
      }
    }
  }
  switch (ctx.protocol) {
    case "chat":
      if (Array.isArray(body.choices)) for (const c of body.choices) fix(c && c.message, "content")
      break
    case "anthropic":
      if (Array.isArray(body.content)) for (const b of body.content) if (b && b.type === "text") fix(b, "text")
      break
    case "responses":
      if (Array.isArray(body.output))
        for (const it of body.output) if (it && Array.isArray(it.content)) for (const p of it.content) fix(p, "text")
      break
    case "gemini":
      if (Array.isArray(body.candidates))
        for (const c of body.candidates)
          if (c && c.content && Array.isArray(c.content.parts)) for (const p of c.content.parts) fix(p, "text")
      break
  }
  return changed ? body : undefined
}

// --- chat (OpenAI Chat Completions) --------------------------------------
// Text is choices[].delta.content; the last chunk carries finish_reason and
// is where held text is flushed (merged into its content).

function chatEvent(ev, st) {
  const ch = Array.isArray(ev.choices) ? ev.choices : null
  if (!ch) return
  let changed = false
  for (const c of ch) {
    if (!c || !c.delta) continue
    const d = c.delta
    if (c.finish_reason != null) {
      const prev = typeof d.content === "string" ? d.content : ""
      const out = stripEnd(st.buf + prev, st.tails)
      st.buf = ""
      d.content = out
      changed = true
    } else if (typeof d.content === "string") {
      const out = release(st, d.content)
      if (out !== d.content) {
        d.content = out
        changed = true
      }
    }
  }
  return changed ? ev : undefined
}

// --- gemini ---------------------------------------------------------------
// Text is candidates[0].content.parts[].text; the last chunk carries
// finishReason. functionCall / thought parts are left untouched.

function geminiEvent(ev, st) {
  const cand = Array.isArray(ev.candidates) ? ev.candidates[0] : null
  if (!cand || !cand.content || !Array.isArray(cand.content.parts)) return
  const parts = cand.content.parts
  const textParts = parts.filter((p) => p && typeof p.text === "string")
  if (textParts.length === 0) return
  let combined = ""
  for (const p of textParts) combined += p.text
  let out
  if (cand.finishReason != null) {
    out = stripEnd(st.buf + combined, st.tails)
    st.buf = ""
  } else {
    out = release(st, combined)
  }
  textParts[0].text = out
  for (let i = 1; i < textParts.length; i++) textParts[i].text = ""
  return ev
}

// --- responses (OpenAI Responses) ----------------------------------------
// Text is response.output_text.delta's `delta`; the full text is repeated in
// response.output_text.done's `text` and response.completed's output. Held
// text is flushed at done as a final delta (done has no delta field).

function responsesEvent(ev, st) {
  const t = ev.type
  if (t === "response.output_text.delta") {
    if (typeof ev.delta !== "string") return
    const out = release(st, ev.delta)
    if (out !== ev.delta) {
      ev.delta = out
      return ev
    }
    return
  }
  if (t === "response.output_text.done") {
    const out = stripEnd(st.buf, st.tails)
    st.buf = ""
    if (out) {
      // emit the held text as a final delta; done itself carries no delta
      return {
        type: "response.output_text.delta",
        item_id: ev.item_id,
        output_index: ev.output_index,
        content_index: ev.content_index,
        delta: out,
      }
    }
    if (typeof ev.text === "string") {
      const u = stripEnd(ev.text, st.tails)
      if (u !== ev.text) {
        ev.text = u
        return ev
      }
    }
    return
  }
  if (t === "response.completed") {
    let changed = false
    if (ev.response && Array.isArray(ev.response.output)) {
      for (const it of ev.response.output)
        if (it && Array.isArray(it.content))
          for (const p of it.content)
            if (p && typeof p.text === "string") {
              const u = stripEnd(p.text, st.tails)
              if (u !== p.text) {
                p.text = u
                changed = true
              }
            }
    }
    return changed ? ev : undefined
  }
}

// --- anthropic (Anthropic Messages) --------------------------------------
// Text is content_block_delta's delta.text (type "text_delta"); the text
// block closes with content_block_stop, the message with message_stop. Held
// text is flushed at content_block_stop as a final delta (it has no text).

function anthropicEvent(ev, st) {
  const t = ev.type
  if (t === "content_block_delta") {
    if (ev.delta && ev.delta.type === "text_delta" && typeof ev.delta.text === "string") {
      const out = release(st, ev.delta.text)
      if (out !== ev.delta.text) {
        ev.delta.text = out
        return ev
      }
    }
    return
  }
  if (t === "content_block_stop") {
    const out = stripEnd(st.buf, st.tails)
    st.buf = ""
    if (out) {
      // emit held text as a final delta; content_block_stop carries no text
      // shortcut: the text block's explicit close is replaced by this delta
      // when text was held; upgrade if a client needs content_block_stop.
      return { type: "content_block_delta", index: ev.index, delta: { type: "text_delta", text: out } }
    }
    return
  }
  if (t === "message_stop") {
    // fallback: flush if a text block never closed (rare)
    if (st.buf) {
      const out = stripEnd(st.buf, st.tails)
      st.buf = ""
      if (out) return { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: out } }
    }
    return
  }
}




