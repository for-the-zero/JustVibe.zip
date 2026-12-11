// Self-check for tail-trim.middleware.js. Run: bun test
import { test, expect } from "bun:test"
import { onProvider, onEvent, onResponse } from "./tail-trim.middleware.js"

const TAIL = "\n\nvia relay.example"
const OPTS = { providerTails: { "relay-a": [TAIL] } }
const PROV = { id: "relay-a", name: "Relay A" }

const mkctx = (protocol, options = OPTS, provider = PROV) => ({
  protocol,
  options,
  provider,
  state: {},
  status: 200,
})

// feed events through onEvent, return the events that were emitted
function stream(protocol, events, options = OPTS, provider = PROV) {
  const ctx = mkctx(protocol, options, provider)
  onProvider({}, ctx) // what the gateway does before the first provider attempt
  const out = []
  for (const e of events) {
    const r = onEvent(e, ctx)
    if (r === null) continue // dropped by the middleware
    out.push(r === undefined ? e : r) // undefined = gateway sends the original
  }
  return { out, ctx }
}

// concatenate the reply text the client would see, per protocol
function aggChat(out) {
  let s = ""
  for (const e of out) for (const c of e.choices || []) if (c.delta && typeof c.delta.content === "string") s += c.delta.content
  return s
}
function aggAnthropic(out) {
  let s = ""
  for (const e of out) if (e.type === "content_block_delta" && e.delta && e.delta.type === "text_delta") s += e.delta.text
  return s
}
function aggResponses(out) {
  let s = ""
  for (const e of out) if (e.type === "response.output_text.delta") s += e.delta
  return s
}
function aggGemini(out) {
  let s = ""
  for (const e of out) {
    const p = e.candidates && e.candidates[0] && e.candidates[0].content && e.candidates[0].content.parts
    if (p) for (const x of p) if (x && typeof x.text === "string") s += x.text
  }
  return s
}

// split a string into chunks of the given sizes
function chunk(text, sizes) {
  const out = []
  let i = 0
  for (const n of sizes) {
    out.push(text.slice(i, i + n))
    i += n
  }
  if (i < text.length) out.push(text.slice(i))
  return out.filter((s) => s.length)
}

// ---- non-streaming -------------------------------------------------------

test("chat non-stream: tail stripped", () => {
  const body = { choices: [{ message: { role: "assistant", content: "Hello world" + TAIL } }] }
  const ctx = mkctx("chat")
  onProvider({}, ctx)
  const r = onResponse(body, ctx)
  expect(r.choices[0].message.content).toBe("Hello world")
})

test("anthropic non-stream: tail stripped from last text block", () => {
  const body = { content: [{ type: "text", text: "Hi" + TAIL }, { type: "tool_use", input: {} }] }
  const ctx = mkctx("anthropic")
  onProvider({}, ctx)
  const r = onResponse(body, ctx)
  expect(r.content[0].text).toBe("Hi")
  expect(r.content[1]).toEqual({ type: "tool_use", input: {} })
})

test("responses non-stream: tail stripped", () => {
  const body = { output: [{ type: "message", content: [{ type: "output_text", text: "Yo" + TAIL }] }] }
  const ctx = mkctx("responses")
  onProvider({}, ctx)
  const r = onResponse(body, ctx)
  expect(r.output[0].content[0].text).toBe("Yo")
})

test("gemini non-stream: tail stripped", () => {
  const body = { candidates: [{ content: { role: "model", parts: [{ text: "Hey" + TAIL }] } }] }
  const ctx = mkctx("gemini")
  onProvider({}, ctx)
  const r = onResponse(body, ctx)
  expect(r.candidates[0].content.parts[0].text).toBe("Hey")
})

test("non-stream: no tail leaves body unchanged (undefined)", () => {
  const body = { choices: [{ message: { content: "plain" } }] }
  const ctx = mkctx("chat")
  onProvider({}, ctx)
  expect(onResponse(body, ctx)).toBeUndefined()
})

// ---- streaming: tail in one chunk ---------------------------------------

test("chat stream: tail in the final chunk is stripped", () => {
  const full = "Hello world" + TAIL
  const parts = chunk(full, [5, 5])
  const events = parts.map((p, i) => ({
    choices: [{ index: 0, delta: { content: p }, ...(i === parts.length - 1 ? { finish_reason: "stop" } : {}) }],
  }))
  const { out } = stream("chat", events)
  expect(aggChat(out)).toBe("Hello world")
})

// ---- streaming: tail split across chunks (the core case) ----------------

test("chat stream: tail split across two chunks is stripped", () => {
  const full = "Hello world" + TAIL
  const cut = "Hello world".length + 5 // split inside the tail
  const events = [
    { choices: [{ index: 0, delta: { content: full.slice(0, cut) } }] },
    { choices: [{ index: 0, delta: { content: full.slice(cut) }, finish_reason: "stop" }] },
  ]
  const { out } = stream("chat", events)
  expect(aggChat(out)).toBe("Hello world")
})

test("anthropic stream: tail split across chunks is stripped", () => {
  const full = "Hello world" + TAIL
  const cut = "Hello world".length + 5
  const events = [
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: full.slice(0, cut) } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: full.slice(cut) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_stop" },
  ]
  const { out } = stream("anthropic", events)
  expect(aggAnthropic(out)).toBe("Hello world")
})

test("responses stream: tail split across chunks is stripped", () => {
  const full = "Hello world" + TAIL
  const cut = "Hello world".length + 5
  const events = [
    { type: "response.output_text.delta", item_id: "x", output_index: 0, content_index: 0, delta: full.slice(0, cut) },
    { type: "response.output_text.delta", item_id: "x", output_index: 0, content_index: 0, delta: full.slice(cut) },
    { type: "response.output_text.done", item_id: "x", output_index: 0, content_index: 0, text: full },
    { type: "response.completed", response: { output: [{ type: "message", content: [{ type: "output_text", text: full }] }] } },
  ]
  const { out } = stream("responses", events)
  expect(aggResponses(out)).toBe("Hello world")
})

test("gemini stream: tail split across chunks is stripped", () => {
  const full = "Hello world" + TAIL
  const cut = "Hello world".length + 5
  const events = [
    { candidates: [{ content: { role: "model", parts: [{ text: full.slice(0, cut) }] } }] },
    { candidates: [{ content: { role: "model", parts: [{ text: full.slice(cut) }] }, finishReason: "STOP" }] },
  ]
  const { out } = stream("gemini", events)
  expect(aggGemini(out)).toBe("Hello world")
})

// ---- streaming: no tail -> aggregation must equal the original ----------

test("chat stream: no tail aggregates to the original", () => {
  const full = "The quick brown fox jumps over the lazy dog"
  const parts = chunk(full, [3, 7, 10])
  const events = parts.map((p, i) => ({
    choices: [{ index: 0, delta: { content: p }, ...(i === parts.length - 1 ? { finish_reason: "stop" } : {}) }],
  }))
  const { out } = stream("chat", events)
  expect(aggChat(out)).toBe(full)
})

test("anthropic stream: no tail aggregates to the original", () => {
  const full = "The quick brown fox jumps over the lazy dog"
  const parts = chunk(full, [4, 9, 6])
  const events = parts.map((p) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } }))
  events.push({ type: "content_block_stop", index: 0 }, { type: "message_stop" })
  const { out } = stream("anthropic", events)
  expect(aggAnthropic(out)).toBe(full)
})

// ---- long reply: buffer already flushed, tail still stripped ------------

test("chat stream: long reply with trailing tail is stripped", () => {
  const body = "x".repeat(200)
  const full = body + TAIL
  const parts = chunk(full, [50, 50, 50, 50])
  const events = parts.map((p, i) => ({
    choices: [{ index: 0, delta: { content: p }, ...(i === parts.length - 1 ? { finish_reason: "stop" } : {}) }],
  }))
  const { out } = stream("chat", events)
  expect(aggChat(out)).toBe(body)
})

// ---- tail-like text in the middle is kept (only the end is matched) -----

test("chat stream: tail words in the middle are kept", () => {
  const full = "see " + TAIL + " then more text here"
  const events = [{ choices: [{ index: 0, delta: { content: full }, finish_reason: "stop" }] }]
  const { out } = stream("chat", events)
  expect(aggChat(out)).toBe(full)
})

// ---- passthrough: unmatched provider is byte-for-byte -------------------

test("unmatched provider: trim off, events and body pass through", () => {
  const ctx = mkctx("chat", OPTS, { id: "other", name: "Other" })
  onProvider({}, ctx)
  expect(ctx.state.trim).toBe(false)
  const ev = { choices: [{ index: 0, delta: { content: "hi" + TAIL } }] }
  expect(onEvent(ev, ctx)).toBeUndefined()
  const body = { choices: [{ message: { content: "hi" + TAIL } }] }
  expect(onResponse(body, ctx)).toBeUndefined()
  expect(body.choices[0].message.content).toBe("hi" + TAIL)
})

// ---- match by display name (not id) -------------------------------------

test("provider matched by name", () => {
  const ctx = mkctx("chat", OPTS, { id: "zzz", name: "relay-a" })
  onProvider({}, ctx)
  expect(ctx.state.trim).toBe(true)
  const events = [{ choices: [{ index: 0, delta: { content: "Hi" + TAIL }, finish_reason: "stop" }] }]
  const { out } = stream("chat", events, OPTS, { id: "zzz", name: "relay-a" })
  expect(aggChat(out)).toBe("Hi")
})

// ---- tool calls / reasoning untouched -----------------------------------

test("chat stream: tool_calls delta is preserved", () => {
  const ctx = mkctx("chat")
  onProvider({}, ctx)
  const ev = {
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "t", function: { name: "f", arguments: "{}" } }] } }],
  }
  const r = onEvent(ev, ctx)
  // no content field -> untouched (undefined), tool_calls intact
  expect(r).toBeUndefined()
  expect(ev.choices[0].delta.tool_calls[0].id).toBe("t")
})

// ---- regex tails ---------------------------------------------------------

test("chat non-stream: regex tail stripped", () => {
  const opts = { providerTails: { "relay-a": [{ regex: "\\s+——\\S+$" }] } }
  const body = { choices: [{ message: { role: "assistant", content: "Hello world ——BYE" } }] }
  const ctx = mkctx("chat", opts)
  onProvider({}, ctx)
  onResponse(body, ctx)
  expect(body.choices[0].message.content).toBe("Hello world")
})

test("chat stream: regex tail split across chunks is stripped", () => {
  const opts = { providerTails: { "relay-a": [{ regex: "\\s+\\[mock-tail\\]$" }] } }
  const full = "Hello world [mock-tail]"
  const parts = chunk(full, [11, 6, 5]) // "Hello world", " [mock", "-tail]"
  const events = parts.map((p, i) => ({
    choices: [{ index: 0, delta: { content: p }, ...(i === parts.length - 1 ? { finish_reason: "stop" } : {}) }],
  }))
  const { out } = stream("chat", events, opts)
  expect(aggChat(out)).toBe("Hello world")
})

test("regex tail only matches at the end", () => {
  const opts = { providerTails: { "relay-a": [{ regex: "\\s+BYE$" }] } }
  const body = { choices: [{ message: { content: "say BYE then stay" } }] }
  const ctx = mkctx("chat", opts)
  onProvider({}, ctx)
  onResponse(body, ctx)
  expect(body.choices[0].message.content).toBe("say BYE then stay")
})

test("single regex object (not array) is accepted", () => {
  const opts = { providerTails: { "relay-a": { regex: "\\s+BYE$" } } }
  const body = { choices: [{ message: { content: "Hi BYE" } }] }
  const ctx = mkctx("chat", opts)
  onProvider({}, ctx)
  expect(ctx.state.trim).toBe(true)
  onResponse(body, ctx)
  expect(body.choices[0].message.content).toBe("Hi")
})

test("bad regex is skipped, valid literal still applies", () => {
  const opts = { providerTails: { "relay-a": [{ regex: "(" }, TAIL] } }
  const body = { choices: [{ message: { content: "Hi" + TAIL } }] }
  const ctx = mkctx("chat", opts)
  onProvider({}, ctx)
  expect(ctx.state.trim).toBe(true) // literal survived
  onResponse(body, ctx)
  expect(body.choices[0].message.content).toBe("Hi")
})