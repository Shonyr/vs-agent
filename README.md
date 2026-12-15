# VS Agent

Modular VS Code extension that lets any MCP-compatible AI agent (Claude Code, Antigravity, Codex, Gemini CLI, etc.) directly control VS Code to guide code reviews, walkthroughs, focused diffs, highlights, and live example variable traces — plug-and-play, multi-window safe, and silent when VS Code is closed.

## Quick Start (Plug-and-Play)

1. Install the extension in VS Code:
   ```powershell
   npm install
   npm run package
   code --install-extension vs-agent.vsix --force
   ```
   *(Or via VS Code: **Extensions (`Ctrl+Shift+X`) → `...` → Install from VSIX...**)*
2. When VS Code opens, accept the first-run prompt **Configure** — or run **`VS Agent: Configure Agents`** from the Command Palette (`Ctrl+Shift+P`).
3. Select the agents you use (Claude Code, Antigravity, Codex, Gemini CLI). That's it!

## How It Works

- On startup, VS Agent copies a version-independent bridge script to `~/.vs-agent/bin/stdio-bridge.js` so updating the extension never breaks your agent configs.
- Each VS Code window registers its active port and workspace folder(s) in `~/.vs-agent/sessions/<pid>-<port>.json` and exposes `VS_AGENT_HOST_PID` to child agents and integrated terminals.
- When an agent session starts, the bridge automatically picks the right VS Code window in order:
  1. `VS_AGENT_HOST_PID` (panel or integrated terminal inside that VS Code window)
  2. Parent process ancestry (e.g. a panel started before `vs-agent` activated)
  3. Working directory match (`cwd` inside the window's workspace folder)
- **Outside VS Code (silent mode):** If no matching VS Code window is open, the bridge never routes to another project's window. Your agent works normally with only a single `vs_agent_connect` tool, and automatically enables VS Code tools via `notifications/tools/list_changed` the moment you open VS Code in that folder.
- **Built-in Agent Instructions:** VS Agent sends MCP server `instructions` during `initialize`, so compatible agents automatically know when to use walkthroughs, diffs, and live example variables.

## Architecture & Roadmap

- **`src/core/`** — Hardened local Streamable HTTP MCP server (no CORS, strict `Host`/`Origin` checks), `ToolRegistry`, `VsAgentModule`, atomic `SessionRegistry`, stable bridge installer, and `VS Agent: Configure Agents`.
- **`src/bridge/stdioBridge.ts`** — Smart `stdio ↔ HTTP` bridge with multi-window discovery, event-driven `fs.watch`, `DISABLED` mode, and automatic reconnection.
- **`src/modules/editor/`** — `editor_open_file`, `editor_highlight_range`, `editor_clear_highlights`, `editor_show_diff`, `editor_get_active_context`.
- **`src/modules/walkthrough/`** — `walkthrough_create`, `walkthrough_list`, `walkthrough_open`, `walkthrough_navigate`, `walkthrough_update_step`, `walkthrough_get_state`, `walkthrough_close`, stages & single-flow multi-pane tours, inline review cards, adaptive Walkthrough Reader (sidebar, bottom panel, or detachable editor tab), focused diffs, workspace history with SHA-1 stale detection, and Hover + ghost inline example variable values.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for technical details and [docs/ROADMAP.md](docs/ROADMAP.md) for upcoming modules.

## Updating After Code Changes

```powershell
npm run reinstall
```
Then in VS Code run **`Ctrl+Shift+P` → `Developer: Reload Window`**. Your `~/.vs-agent/bin/stdio-bridge.js` updates automatically without touching any agent config.

*(For fast dev iteration without packaging, press **F5** in VS Code.)*

## Manual Agent Configuration (Any MCP Client & Any Model)

`vs-agent` is **model-agnostic and harness-agnostic**: it works with any LLM (Claude, Gemini, GPT, DeepSeek, Kimi, local Ollama models, etc.) running inside any MCP-compatible client — including **OpenCode**, **Cline**, **Roo Code**, **Continue**, **OpenClaw**, or any custom agent.

All clients point to the same stable bridge path `~/.vs-agent/bin/stdio-bridge.js` (on Windows: `C:\Users\<you>\.vs-agent\bin\stdio-bridge.js`). You can also click **`VS Agent :<port>`** in the status bar to copy ready-to-paste snippets.

- **Claude Code (CLI & VS Code Extension):**
  ```bash
  claude mcp add --scope user vs-agent -- node "C:\Users\<you>\.vs-agent\bin\stdio-bridge.js"
  ```
- **Antigravity (`~/.gemini/config/mcp_config.json`), Gemini CLI (`~/.gemini/settings.json`), Cline / Roo Code / generic MCP JSON:**
  ```json
  {
    "mcpServers": {
      "vs-agent": {
        "command": "node",
        "args": ["C:\\Users\\<you>\\.vs-agent\\bin\\stdio-bridge.js"]
      }
    }
  }
  ```
- **OpenCode (`opencode.json`):**
  ```json
  {
    "mcp": {
      "vs-agent": {
        "type": "local",
        "command": ["node", "C:\\Users\\<you>\\.vs-agent\\bin\\stdio-bridge.js"]
      }
    }
  }
  ```
- **Codex (`~/.codex/config.toml`):**
  ```toml
  [mcp_servers.vs-agent]
  command = "node"
  args = ["C:\\Users\\<you>\\.vs-agent\\bin\\stdio-bridge.js"]
  ```

### Fallback Agent Instructions (for clients that ignore MCP `instructions`)

```markdown
## VS Code Visual Guidance (`vs-agent` MCP)
- When asked to explain a flow, review recent changes, or trace an example scenario, prefer `walkthrough_create` to guide the user step by step in execution/implementation order instead of listing file paths in chat.
- Prefer multiple short, focused steps (~5–30 lines / one logical block per step) over a few large steps; split long functions into sequential steps instead of binding a whole class or multiple functions.
- Prefer setting `symbol` (e.g. `"ClassName.method"` or `"fnName"`) on compact functions/methods so VS Code resolves exact lines via LSP without re-reading files.
- Group multi-phase tours with top-level `stages` + per-step `stageId`, and use 2–3 top-level `panes` + per-step `pane` for parallel cross-project flows (e.g. legacy ↔ migration, Frontend ↔ Backend).
- For dense steps with critical sub-blocks, attach `callouts` (referenced in `explanation` via `[[id]]`) and optional `badge` (`info`, `warning`, `tip`, `breaking`, `new`, `concept`) so the reader can jump directly to key spots.
- Include `variables` (with `previousValue` and `note` when data transforms) whenever tracing an example scenario.
- When explaining changes you made, add `diff` ONLY to steps whose lines changed; context-only steps get no `diff`.
- Choose `gitRef` by state: `HEAD` if uncommitted; the base branch (e.g. `main`) or prior commit if already committed. New files are detected automatically.
- Never send `beforeContent` in a git repository; use it only outside git for small files.
- Before creating a walkthrough the user refers to as previous ("the one from yesterday", "reopen..."), call `walkthrough_list` and reopen it with `walkthrough_open` instead of regenerating it.
- When the user asks about the code they are currently viewing, call `walkthrough_get_state` and/or `editor_get_active_context` first.
- Use `walkthrough_update_step` to enrich the active step live when the user asks follow-up questions or requests concrete example data.
```

### Advanced: Direct Streamable HTTP (No Window Discovery)

If you prefer connecting directly to a single fixed window without `stdio-bridge.js`, point your MCP client to `http://127.0.0.1:49321/mcp` (or the port shown in the status bar).

## Shortcuts (when a walkthrough is active)

- `Alt + Shift + Right` — Next step
- `Alt + Shift + Left` — Previous step
- `Alt + Shift + Escape` — Close walkthrough
