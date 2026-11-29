# oc-pmt-helper

OpenCode V2 TUI 插件：把下一步要发的提示词提前写好，`/prepare` 打开列表，一键剪切并填入输入框。数据按项目隔离。

## 功能

- `/prepare`（或命令面板中的「准备提示词」）打开列表弹窗
- 列表内多条提示词，支持多行正文、随时编辑
- **Enter**：剪切该条目 → 写入系统剪贴板 → 自动填入输入框（等价 Ctrl+V 粘贴）
- **Ctrl+E**：编辑选中条目（标题 + 多行正文，Enter 换行/跳到正文，Ctrl+S 保存，Esc 取消）
- **Ctrl+D**：删除选中条目
- **➕ 新增提示词**：新建条目
- Esc 关闭列表
- 存储按项目目录隔离（`storage.store` 由 OpenCode 落盘并跨 TUI 实例同步）

## 安装

项目 `opencode.json`：

```jsonc
{
  "plugins": ["D:/Projects/2026/===VIBE===/oc-pmt-helper"]
}
```

或把整个目录复制到项目 `.opencode/plugins/oc-pmt-helper/`（含 `package.json`，自动按 exports 加载）。配置保存后热加载，不必重启。

全局可用（所有项目都能 `/prepare`）：把同一路径写进 `~/.config/opencode/opencode.jsonc` 的 `plugins` 数组——当前机器已这样装好。项目级配置负责项目隔离的存储键，插件本体在哪都能加载。

> 纯 TUI 的插件放项目 `opencode.json` 的 `plugins`；本包同时提供最小 server 入口以兼容该加载方式。

## 用法速查

| 按键 | 位置 | 作用 |
| --- | --- | --- |
| `/prepare` | 输入框 | 打开提示词列表 |
| Enter | 列表 | 剪切并填入输入框 |
| Ctrl+E | 列表 | 编辑 |
| Ctrl+D | 列表 | 删除 |
| Enter | 编辑器（标题行） | 跳到正文 |
| Ctrl+S | 编辑器 | 保存 |
| Esc | 列表/编辑器 | 关闭/取消 |

## 注意

- 「填入输入框」通过系统剪贴板 + 内置 `prompt.paste` 命令实现；若环境不允许自动粘贴，剪贴板里已有内容，手动按 Ctrl+V 即可。
- OpenCode 默认把 ≥3 行 / >150 字符的粘贴折叠成 `[Pasted ~N lines]`，需要全文粘贴时在配置里设 `"prompt": { "paste": "full" }`。
- 剪贴板写入使用 OS 命令（Windows: `powershell Set-Clipboard`，macOS: `pbcopy`，Linux: `wl-copy`/`xclip`/`xsel`）。

## 开发

```sh
npm install
npm run typecheck   # tsc --noEmit
npm test             # bun test
```

- `src/tui.tsx` — 全部 UI（列表、编辑器、剪切填入）
- `src/store.ts` — 纯函数（条目增删、预览、标题回退）
- `src/clipboard.ts` — 跨平台剪贴板写入
- `src/index.ts` — 最小 server 入口
