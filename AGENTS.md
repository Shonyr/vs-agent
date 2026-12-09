# AGENTS.md — `vs-agent`

## What & Why
`vs-agent` is a modular, model-agnostic and harness-agnostic **VS Code extension + local MCP bridge** that lets any AI coding agent visually control **official Microsoft VS Code** to help developers understand, audit, and review code.

- **Product identity:** a general **agent ↔ editor integration interface** — a toolbox for agents to show, interact with, and act on the editor. Code understanding and auditing is the main focus and differentiator, not the only scope. Editor features other tools also offer (e.g. propose-edit with Accept/Reject) are welcome when useful, so the extension stays complete without extra installs; overlap with other tools affects priority, never inclusion (harness concerns below stay out of scope).

- **Core workflow ("inverse of Cursor"):** agent-first development — delegate large tasks to a capable agent, then audit and understand changes afterwards in logical execution/implementation order (walkthroughs, live example variable traces, focused diffs, dual-pane comparisons) rather than line-by-line pair editing.
- **Primary real-world driver:** auditing complex monolith migrations (e.g. VB6 → Java in multi-root VS Code workspaces), Frontend ↔ Backend flows, and large refactors.

## Settled Scope Boundaries (Do Not Re-Introduce)
- **Standard VS Code extension only** — never a VS Code fork (keep official Microsoft Marketplace).
- **Visual IDE bridge only** — do not duplicate harness concerns (rules, memory, subagents, browser automation, shell sandbox).
  - **Direction of control:** the agent drives the editor, never the other way around. The editor may *offer* context to the agent (pins, review comments, prompts pre-filled in the terminal but not sent), which the agent pulls or the user sends. The extension never manages agent internals: context window, memory files, rules, skills or sessions (the agent manages those itself).
  - **Harness integrations extend, never replace.** Their only purpose is to make vs-agent's features known to and usable by the agent (correct setup, discoverability). Keep them few and minimal. A proposal must pass all of these:
    1. **Fits the direction of control:** it makes editor capabilities available to the agent. It never makes the editor steer how the agent behaves, writes or decides (no output styles, no blocking or gating agent actions).
    2. **Fills a real gap:** it gives the harness something it cannot know or do alone. Never take over what the harness already handles (memory, rules, skills, context, model, effort, sessions).
    3. **Uses an existing extension point,** preferring harness-agnostic MCP (server registration, `instructions`, prompts) over harness-specific ones (hooks). Use a harness-specific point only when MCP cannot do the job.
    4. **Has a concrete justification** tied to a vs-agent feature. "The extension point exists" is not a reason.
    5. **Is safe to have:** opt-in, additive and cleanly reversible (never overwrite user settings, especially single-slot ones like status line or output style), no per-turn context cost, and fail-safe (skipped silently if unsupported or broken).
    - Passes: registering the bridge (`Configure Agents`); MCP `instructions` and prompts. Under evaluation (nice-to-have): an optional hook that offers a walkthrough after large tasks. Fails: output styles, status lines, per-prompt context injection, hooks that block edits.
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
- **Docs:** read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for current internals, [docs/ROADMAP.md](docs/ROADMAP.md) for planned phases, and [docs/MARKET-ANALYSIS.md](docs/MARKET-ANALYSIS.md) for competitor positioning and the narrated-walkthrough product vision. Keep local working notes (`docs/handoff*.md`, `docs/review-notes-*.md`) gitignored.
