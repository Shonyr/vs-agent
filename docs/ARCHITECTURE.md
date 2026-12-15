# Architecture

`vs-agent` is a modular VS Code extension that exposes a local **MCP (Model Context Protocol)** server so any AI agent can control the editor visually without coupling to a specific model, harness, or VS Code fork.

---

## High-Level Design

```
AI Agent (Claude Code, Antigravity, Codex, OpenCode, Cline, ...)
        │  MCP over stdio (JSON-RPC)
        ▼
~/.vs-agent/bin/stdio-bridge.js
        │  Multi-window discovery (PID -> ancestors -> cwd -> DISABLED)
        │  Streamable HTTP (POST /mcp, localhost only)
        ▼
VS Code Extension Host (vs-agent)
 ├── core/        Embedded HTTP MCP server, ToolRegistry, SessionRegistry, Configure Agents
 ├── modules/editor/      Open files, highlights, focused diffs, active editor context
 └── modules/walkthrough/ Step-by-step tours, stages, multi-pane, inline cards, adaptive Reader, history
```

---

## 1. Embedded MCP Server & Security (`src/core/mcpServer.ts`)

- Runs a **stateless Streamable HTTP** server on `127.0.0.1` (default port `49321`, automatic ephemeral fallback if busy).
- Injects MCP server `instructions` during `initialize` so compatible agents automatically know when to use walkthroughs, diffs, and live example traces.
- **Localhost hardening (DNS rebinding & browser CSRF protection):**
  - No CORS headers and no `OPTIONS` handler.
  - Rejects any request containing an `Origin` header with `403`.
  - Enforces strict `Host` validation (`127.0.0.1:<port>` or `localhost:<port>`) on both `/mcp` and `/health`.

---

## 2. Multi-Window Discovery & Silent Mode (`src/bridge/stdioBridge.ts`)

### Stable Bridge Path
On activation, the extension atomically copies `dist/stdio-bridge.js` to `~/.vs-agent/bin/stdio-bridge.js` only when contents change. Agent configs always point to this stable path, surviving extension version updates.

### Session Registration
Each VS Code window:
1. Sets `VS_AGENT_HOST_PID` in the extension host process (`process.env`) and in integrated terminals (`environmentVariableCollection`, `persistent = false`).
2. Atomically writes `~/.vs-agent/sessions/<pid>-<port>.json` with `{ pid, port, url, workspaces, startedAt }`, updating it on workspace folder changes and removing it on shutdown.

### Target Resolution Order
When an agent starts a session, the bridge picks the target VS Code window using the first match:

1. **Explicit override:** `--url` or `VS_AGENT_URL` → `FIXED` mode.
2. **Environment PID:** `VS_AGENT_HOST_PID` matches an active session → `CONNECTED`.
3. **Process ancestry:** cached parent PID walk matches an active session (covers agent panels launched before `vs-agent` activated) → `CONNECTED`.
4. **Workspace folder:** `cwd` (or `--workspace`) equals or is inside a session's workspace root (longest match wins; ties break by newest `startedAt`) → `CONNECTED`.
5. **No safe match:** enters `DISABLED` mode (never routes to another project's window).

### `DISABLED` Mode & Automatic Reconnection
- In `DISABLED` mode, the bridge answers `initialize` locally (`capabilities.tools.listChanged: true`) and exposes only a single tool: `vs_agent_connect`.
- It watches `~/.vs-agent/sessions` via `fs.watch` (resolved with `fs.realpathSync.native` on Windows, 300 ms debounce, zero polling). When a matching VS Code window opens, it transitions to `CONNECTED` and emits `notifications/tools/list_changed`.
- Calling `vs_agent_connect` manually also transitions to `CONNECTED` and returns `VS_AGENT_INSTRUCTIONS`.
- If a connected window closes and reopens on a new port/PID, the bridge re-resolves once and retries transparently.

---

## 3. Modular Tool System (`src/core/module.ts`, `src/core/registry.ts`)

Capabilities are grouped into independent modules implementing `VsAgentModule`:

- **`editor`** (`src/modules/editor/`): `editor_open_file`, `editor_highlight_range`, `editor_clear_highlights`, `editor_show_diff`, `editor_get_active_context`.
- **`walkthrough`** (`src/modules/walkthrough/`):
  - Tools: `walkthrough_create`, `walkthrough_list`, `walkthrough_open`, `walkthrough_navigate`, `walkthrough_update_step`, `walkthrough_get_state`, `walkthrough_close`.
  - **Display Modes (`vsAgent.walkthrough.cardDisplay`):**
    - `inline` (default): `CommentController` cards anchored below code (with typed badges, `[[callout]]` links, and automatic collapse when opening a step diff).
    - `panel` / `both`: movable **Walkthrough Reader** `WebviewView` (`walkthroughReaderView.ts`) draggable across Bottom Panel, Secondary Side Bar, or Activity Bar.
    - `editor`: the same Reader hosted as a `WebviewPanel` editor tab (`walkthroughReaderPanel.ts`) that can be moved into a floating window on a secondary monitor and restored across reloads (`WebviewPanelSerializer`). Multi-pane slot mapping (`mapSlotColumns`) and `codeColumn()` skip the Reader's editor group so code, callouts, and diffs never open on top of it.
  - **Adaptive Reader UI (`walkthroughReaderHtml.ts`):** strict-CSP, zero-inline-style HTML renderer with host-aware backgrounds (`view` vs. `editor`), 3 responsive geometries (1-column sidebar, 2-column bottom panel with independent column scrolling, and full-width stacked or 2-column editor/floating windows with airier reading rhythm), safe GFM Markdown (tables, nested lists, grouped blockquotes, language-tagged code blocks), accordion Key Spots, `Step X/Y` jump dropdown, reading footer, scroll preservation on callout clicks, webview `Alt+Shift+←/→` handling, and persisted per-user `Aa` text scaling and `Auto / Stacked / 2 Cols` layout controls (`globalState`).
  - **Stages, Multi-Pane & Symbols:** optional `stages[]`, single-flow `panes[]` with hub-aware sticky column slots (`vsAgent.walkthrough.maxVisiblePanes`), regex fallback symbol extraction for legacy VB6/SQL files without an LSP, `HoverProvider` + toggleable ghost inline variable values, and sidebar TreeViews (**Walkthroughs**, **Walkthrough Steps**, **Live Example Variables**).
  - **Typed Git Diffs:** `readFileAtGitRef` distinguishes `found`, `new-file` (`(new file ↔ current)`), and `error` (non-git folder, missing git, invalid ref) so diffs never silently show misleading output.
  - **Workspace History:** persisted per workspace in `context.workspaceState` (max 20 entries, remembering `lastStepIndex`). Stores per-file SHA-1 hashes to detect local/uncommitted edits and flag stale steps with `$(warning)` without blocking.

---

## 4. Zero-Touch Agent Setup (`src/core/agentConfigurator.ts`)

The `VS Agent: Configure Agents` command (and first-run prompt) detects installed agents and idempotently registers `~/.vs-agent/bin/stdio-bridge.js`:
- **Claude Code:** via `claude mcp add --scope user`.
- **Antigravity (`~/.gemini/config/mcp_config.json`) & Gemini CLI (`~/.gemini/settings.json`):** JSONC-safe merge via `jsonc-parser` (preserves comments and formatting).
- **Codex (`~/.codex/config.toml`):** targeted `[mcp_servers.vs-agent]` TOML section upsert.
