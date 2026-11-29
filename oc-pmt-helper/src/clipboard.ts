import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

function pipe(cmd: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"] })
    const err: Buffer[] = []
    child.stderr?.on("data", (d: Buffer) => err.push(d))
    child.on("error", reject)
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().trim()}`)),
    )
    child.stdin?.end(input, "utf8")
  })
}

/** Writes text to the OS clipboard; no clipboard API exists in the plugin context. */
export async function writeClipboard(text: string): Promise<void> {
  if (process.platform === "win32") {
    // Via a UTF-8 file: piping into powershell mangles CJK under the OEM codepage.
    const file = join(tmpdir(), `oc-pmt-${randomBytes(6).toString("hex")}.txt`)
    await writeFile(file, text, "utf8")
    try {
      await pipe("powershell", ["-NoProfile", "-Command", `Get-Content -Raw -Encoding UTF8 '${file}' | Set-Clipboard`], "")
    } finally {
      await unlink(file).catch(() => {})
    }
    return
  }
  if (process.platform === "darwin") {
    await pipe("pbcopy", [], text)
    return
  }
  const candidates: ReadonlyArray<readonly [string, string[]]> = [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]],
  ]
  for (const [cmd, args] of candidates) {
    try {
      await pipe(cmd, args, text)
      return
    } catch {
      // try next helper
    }
  }
  throw new Error("no clipboard helper found (tried wl-copy, xclip, xsel)")
}
