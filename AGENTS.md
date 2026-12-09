# AGENTS.md — `vs-agent`

## What & Why
`vs-agent` is a modular, model-agnostic and harness-agnostic **VS Code extension + local MCP bridge** that lets any AI coding agent visually control **official Microsoft VS Code** to help developers understand, audit, and review code.

- **Core workflow ("inverse of Cursor"):** agent-first development — delegate large tasks to a capable agent, then audit and understand changes afterwards in logical execution/implementation order (walkthroughs, live example variable traces, focused diffs, dual-pane comparisons) rather than line-by-line pair editing.
- **Primary real-world driver:** auditing complex monolith migrations (e.g. VB6 → Java in multi-root VS Code workspaces), Frontend ↔ Backend flows, and large refactors.

## Settled Scope Boundaries (Do Not Re-Introduce)
- **Standard VS Code extension only** — never a VS Code fork (keep official Microsoft Marketplace).
- **Visual IDE bridge only** — do not duplicate harness concerns (rules, memory, subagents, browser automation, shell sandbox).
- **No `Tab` autocomplete / Supercomplete** — out of scope for conversational MCP agents (high latency, invisible quota burn).
- **No embeddings indexing** — handled by the harness and VS Code's warm LSP (`code_symbols`).

## Engineering Principles & Agent Context Budget
- **Plug-and-play first:** installing the extension should require near-zero manual setup. Automate agent registration, server lifecycle, window discovery, and safe defaults inside VS Code so new features work out of the box without manual config editing.
- **Pragmatic, zero overengineering:** solve real pain points cleanly; avoid boilerplate/enterprise ceremony unless explicitly requested.
- **Keep MCP context overhead low** (target ceiling: ≤ 16–18 active tools across all phases; `DISABLED` mode outside VS Code stays ~120 tokens):
  - Consolidate related operations with shared inputs using an `action` parameter (never create confusing "god tools" that trigger retries).
  - Gate occasional modules via Settings toggles (`vsAgent.modules.<name>`); keep `tools/list` stable during a session to preserve provider **prompt caching**.
  - Return compact, zero-echo JSON summaries with hard caps (`maxItems`, `maxChars`, capped `openTabs`) — never echo back inputs the agent just sent.
  - Keep purely local/UI features inside the extension with **0 MCP tools**.

## VS Code UX Consistency
- **Follow official VS Code UX conventions** so every feature feels native rather than bolted-on:
  - **In-editor first, never steal the sidebar:** developers usually keep Explorer or Source Control open; keep primary reading/review controls inside the editor and let users open the VS Agent Activity Bar on demand.
  - **Status Bar = ambient state + focus target:** show only subtle indicators for active editor-affecting state (hidden when inactive) whose click focuses the corresponding VS Agent view (`*.focus`); never put orphan toolbar action buttons (like a standalone `✕`) in the Status Bar.
  - **Conditional transient views (`when` clauses):** hide temporary sidebar views (e.g. `Highlights`) when empty so the VS Agent sidebar never feels cramped; avoid duplicating the same management UI in both a QuickPick and a TreeView.
  - **Prefer inline banners over passive toasts:** reserve `showWarningMessage` / `showInformationMessage` popups for errors or actionable prompts — never show passive warning toasts when the state is already visible inline (cards, icons, tooltips).

## Architecture & Build Invariants
- **Structure:** `src/core/` (HTTP MCP server, registry, sessions, bridge installer, agent configurator, `HighlightManager`, `DiffService`, workspace/git/text utils), `src/bridge/stdioBridge.ts` (multi-window auto-discovery + `DISABLED` mode), `src/modules/<name>/` (`VsAgentModule`), `test/` (`node --test`).
- **Build check (`esbuild.mjs`):** `npm run build` runs `verifySelfContainedBundle('dist/extension.js', ['vscode'])` using a minimal `vscodeStub`. Update `vscodeStub` if a top-level class inherits from a new `vscode` base class. `npm run package` runs `typecheck` + `build` via `vscode:prepublish`.
- **Security & reliability invariants:**
  - Localhost HTTP server: no CORS, strict `Host`/`Origin` 403 checks, `closeAllConnections()` on stop.
  - Git & paths: reject `-` refs, use `--end-of-options`, `LC_ALL=C`, `git rev-parse --show-toplevel`, and workspace path containment by default (`vsAgent.allowOutsideWorkspace`).
  - Never set `isTrusted = true` on agent-authored Markdown (or restrict strictly with `enabledCommands` for safe internal navigation only).
  - Atomic writes (`tmp` + `rename`) for user configs, bridge binary (`~/.vs-agent/bin/stdio-bridge.js`), and session files.
  - Windows-safe `fs.watch` (`fs.realpathSync.native`) and clean bridge exit (`process.exitCode = 0`, never `process.exit(0)`).

## Repo Conventions
- **Language:** English for code, extension UI, public docs, and commit messages.
- **Commits:** short, direct messages (e.g. `"Add dual-pane walkthroughs and rich cards"`).
- **Docs:** read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for current internals and [docs/ROADMAP.md](docs/ROADMAP.md) for planned phases. Keep local working notes (`docs/handoff*.md`, `docs/review-notes-*.md`) gitignored.
