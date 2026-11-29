import { Plugin } from "@opencode/plugin/tui"
import type { KeyEvent, TextareaRenderable } from "@opentui/core"
import { For, Show } from "solid-js"
import type { Store } from "solid-js/store"
import { writeClipboard } from "./clipboard.js"
import { emptyData, removeItem, titleOf, uid, upsert, type Item, type PrepareData } from "./store.js"

type Ctx = Plugin.Context
type Mutate = (mutation: (draft: PrepareData) => void) => Promise<void>

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function projectKey(ctx: Ctx): string {
  return ctx.location?.directory ?? ctx.data.location.default().directory
}

/** dispatch() only reaches commands whose layer is active — after a dialog closes the composer may need a tick to refocus. */
async function dispatchWhenReady(ctx: Ctx, id: string, tries = 20): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      if (ctx.keymap.commands().some((c) => c.id === id)) {
        ctx.keymap.dispatch(id)
        return true
      }
    } catch {
      return false
    }
    await sleep(50)
  }
  return false
}

async function cutAndFill(ctx: Ctx, item: Item, key: string, mutate: Mutate): Promise<void> {
  try {
    await writeClipboard(item.body)
  } catch (err) {
    ctx.ui.toast.show({ message: `剪贴板写入失败: ${(err as Error).message}`, variant: "error" })
    return
  }
  await mutate((d) => {
    d.projects[key] = removeItem(d.projects[key] ?? [], item.id)
  })
  const pasted = await dispatchWhenReady(ctx, "prompt.paste")
  ctx.ui.toast.show({
    message: pasted
      ? `已剪切「${item.title}」并填入输入框`
      : `已剪切「${item.title}」到剪贴板，按 Ctrl+V 粘贴`,
    variant: pasted ? "success" : "warning",
  })
}

function Editor(props: { ctx: Ctx; existing: Item | null; done: (value: Item | null) => void }) {
  const ctx = props.ctx
  let bodyRef: TextareaRenderable | undefined

  const save = () => {
    const body = bodyRef?.plainText ?? ""
    if (!body.trim()) {
      ctx.ui.toast.show({ message: "内容不能为空", variant: "warning" })
      return
    }
    props.done({ id: props.existing?.id ?? uid(), title: titleOf(body), body })
    ctx.ui.dialog.clear()
  }
  const cancel = () => {
    props.done(null)
    ctx.ui.dialog.clear()
  }
  const onBodyKey = (e: KeyEvent) => {
    if (e.name === "escape") cancel()
    else if (e.name === "s" && e.ctrl) save()
  }
  // The host's managed textarea layer binds return to submit; a higher-priority layer
  // scoped to this textarea wins, so Enter inserts a newline instead.
  ctx.keymap.layer(() => ({
    mode: "global",
    priority: 100,
    target: () => bodyRef ?? null,
    commands: [{ bind: "return", run: () => void bodyRef?.insertText("\n") }],
  }))

  return (
    <box flexDirection="column" padding={1}>
      <text>{props.existing ? "编辑提示词" : "新增提示词"}</text>
      <textarea
        ref={bodyRef}
        initialValue={props.existing?.body ?? ""}
        focused
        height={12}
        placeholder="提示词正文，可多行…"
        onKeyDown={onBodyKey}
      />
      <text>Ctrl+S 保存 · Esc 取消</text>
    </box>
  )
}

function editItem(ctx: Ctx, existing: Item | null): Promise<Item | null> {
  return new Promise((resolve) => {
    let settled = false
    const done = (value: Item | null) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    ctx.ui.dialog.show(() => <Editor ctx={ctx} existing={existing} done={done} />, () => done(null))
    ctx.ui.dialog.set({ size: "large", centered: true })
  })
}

async function openList(ctx: Ctx, data: Store<PrepareData>, mutate: Mutate): Promise<void> {
  for (;;) {
    const key = projectKey(ctx)
    const items: Item[] = data.projects[key] ?? []
    let pending: { kind: "edit" | "delete"; value: string } | undefined

    const chosen = await ctx.ui.dialog.select<string>({
      title: `准备提示词 · ${ctx.ui.format.path(key)}`,
      placeholder: "Enter 剪切填入输入框 · Ctrl+E 编辑 · Ctrl+D 删除",
      options: [
        ...items.map((it) => ({ title: it.title, value: `item:${it.id}` })),
        { title: "➕ 新增提示词", description: "在本项目中新建", value: "new" },
      ],
      actions: [
        {
          bind: "ctrl+e",
          title: "编辑",
          onTrigger: (value) => {
            pending = { kind: "edit", value }
            ctx.ui.dialog.clear()
          },
        },
        {
          bind: "ctrl+d",
          title: "删除",
          onTrigger: (value) => {
            pending = { kind: "delete", value }
            ctx.ui.dialog.clear()
          },
        },
      ],
    })

    const action = pending
    if (action) {
      const target = action.value === "new" ? null : items.find((it) => `item:${it.id}` === action.value) ?? null
      if (action.kind === "delete" && target) {
        await mutate((d) => {
          d.projects[key] = removeItem(d.projects[key] ?? [], target.id)
        })
        ctx.ui.toast.show({ message: `已删除「${target.title}」`, variant: "info" })
      } else {
        const saved = await editItem(ctx, target)
        if (saved) {
          await mutate((d) => {
            d.projects[key] = upsert(d.projects[key] ?? [], saved)
          })
        }
      }
      continue
    }

    if (chosen === "new") {
      const saved = await editItem(ctx, null)
      if (saved) {
        await mutate((d) => {
          d.projects[key] = upsert(d.projects[key] ?? [], saved)
        })
      }
      continue
    }

    if (chosen?.startsWith("item:")) {
      const target = items.find((it) => `item:${it.id}` === chosen)
      if (target) await cutAndFill(ctx, target, key, mutate)
    }
    break
  }
}

/** Clickable sidebar list: opens the prompt dialog. */
function Sidebar(props: { ctx: Ctx; data: Store<PrepareData>; mutate: Mutate }) {
  const items = () => props.data.projects[projectKey(props.ctx)] ?? []
  const open = () => void openList(props.ctx, props.data, props.mutate)
  return (
    <box flexDirection="column" onMouseUp={open}>
      <text>准备提示词</text>
      <Show when={items().length > 0} fallback={<text>（空 · 点击新增）</text>}>
        <For each={items()}>{(item) => <text>{item.title}</text>}</For>
      </Show>
    </box>
  )
}

export default Plugin.define({
  id: "oc-pmt-helper",
  setup(ctx) {
    const [data, mutate] = ctx.storage.store<PrepareData>("prepare", { initial: emptyData() })
    // Register on a later tick: during setup Solid may hand us a nested owner whose keymap
    // is not the app's, which silently swallows the layer (works headless, not in a live TUI).
    const register = () =>
      ctx.keymap.layer(() => ({
        // global = active in every input mode; the default "base" layer goes unreachable
        // as soon as another plugin pushes a mode (observed: command missing in a live TUI).
        mode: "global",
        priority: 10,
        commands: [
          {
            id: "prepare.open",
            title: "准备提示词",
            description: "管理本项目预设提示词，一键剪切填入输入框",
            group: "Plugins",
            palette: true,
            suggested: true,
            slash: { name: "prepare" },
            run: () => openList(ctx, data, mutate),
          },
        ],
      }))
    setTimeout(register, 0)
    // A no-op registration (disposed context, wrong owner) is silent; retry once.
    setTimeout(() => {
      if (!ctx.keymap.commands().some((command) => command.id === "prepare.open")) register()
    }, 1000)
    ctx.ui.slot({ append: "sidebar.content", render: () => <Sidebar ctx={ctx} data={data} mutate={mutate} /> })
  },
})
