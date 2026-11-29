export interface Item {
  id: string
  title: string
  body: string
}

export interface PrepareData {
  projects: Record<string, Item[]>
}

export function emptyData(): PrepareData {
  return { projects: {} }
}

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/** First non-empty line of the body, flattened and truncated — used as list preview and fallback title. */
export function preview(body: string, max = 60): string {
  const line = body
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0)
    ?? ""
  const flat = line.replace(/\s+/g, " ")
  return flat.length > max ? flat.slice(0, max) + "…" : flat
}

export function titleOf(body: string): string {
  return preview(body, 30) || "未命名"
}

export function upsert(items: Item[], item: Item): Item[] {
  const index = items.findIndex((x) => x.id === item.id)
  if (index < 0) return [...items, item]
  const next = items.slice()
  next[index] = item
  return next
}

export function removeItem(items: Item[], id: string): Item[] {
  return items.filter((x) => x.id !== id)
}
