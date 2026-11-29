import { Plugin } from "@opencode/plugin"

// Server part only exists so the package loads from opencode.json `plugins`.
// All behavior lives in the TUI part (src/tui.tsx).
export default Plugin.define({
  id: "oc-pmt-helper",
  setup() {},
})
