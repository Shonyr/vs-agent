# Roadmap

Planned modular extensions to expand `vs-agent` into a complete human ↔ agent visual collaboration layer inside standard VS Code.

---

## Phase 2 — Semantic Eyes, Rich Walkthrough Cards & Shared Context (High Impact)

### `walkthrough` & `editor` (v0.1 Polish, Dual-Pane & Persistence)
- **v0.1 usability & context-budget polish (0 new MCP tools):**
  - Validate file paths and line bounds on `walkthrough_create` (returning warnings instead of failing silently) and allow updating `filePath` / `startLine` / `endLine` in `walkthrough_update_step`.
  - Return compact summaries from `walkthrough_navigate` and `walkthrough_update_step` instead of echoing the full step payload.
  - Show a subtle status bar indicator when standalone `editor_highlight_range` highlights are active (click to clear).
- **Rich inline cards (`supportHtml = true`):** theme-safe typed badges/callouts (`info`, `warning`, `tip`, `breaking`, `new`), collapsible `<details>` blocks for large example payloads, and clickable `Flow / Calls` links that jump directly to symbols or steps.
- **Dual-pane comparative walkthroughs (side-by-side flows):** optional `panes: { leftLabel, rightLabel }` + per-step `secondary` target opening `ViewColumn.One` and `ViewColumn.Two` in sync (`Alt+Shift+Right` / `Alt+Shift+Left` advance both panes together). Designed for **Legacy ↔ Migration** (e.g. VB6 ↔ Java), **Frontend ↔ Backend**, or **v1 ↔ v2** refactors:
  - Distinct highlight colors per side (e.g. amber/purple left, blue/green right) and a single unified narrative card to avoid visual clutter.
  - Supports asymmetric steps (when logic was removed or newly introduced on one side) and cross-project/multi-root paths with per-file SHA-1 stale detection on both sides.
- **Pinned, shareable & updatable walkthroughs (0 new MCP tools):**
  - **Pin (`pinned: true`):** pinned local walkthroughs stay at the top of the **Walkthroughs** view and are protected from the 20-entry limit and *Clear History*.
  - **Save to Repo & auto-discovery:** saves a portable `schemaVersion: 1` JSON (relative paths, no `beforeContent`) into a user-configurable folder (`vsAgent.walkthroughsDir`, default `.vs-agent/walkthroughs`, created only on demand; prompts for target folder in multi-root). Repo walkthroughs load automatically in the **Walkthroughs** view while keeping personal `lastStepIndex` in `workspaceState` so browsing never dirties Git.
  - **Export / Import anywhere:** *Export to File...* (`.json` or `.md` for PRs/docs) and *Import from File...* via native VS Code file dialogs.
  - **Ask Agent to Update (stale recovery):** action on stale warnings and history items that pre-fills the integrated terminal or copies a compact prompt (`id` + `staleFiles`) so the agent refreshes lines/explanations in place (and syncs back to the repo `.json` if file-backed).

### `diagnostics` & `symbols`
Leverage VS Code's warm Language Server (LSP) instead of forcing agents to `grep` or re-run full builds:
- `diagnostics_get_problems`: read live errors/warnings from the Problems panel.
- `symbols_get_outline`, `symbols_find_references`, `symbols_get_definition`, `symbols_call_hierarchy`: compiler-accurate symbol navigation and call graphs.
- **Quick Fix in the editor (`CodeActionProvider` + `HoverProvider`):** *"Fix / Explain with VS Agent"* on hover and `Ctrl+.`. Pre-fills the prompt in a bound/detected integrated terminal (without pressing `Enter`), or focuses the chat panel + copies the structured prompt to clipboard and queues it in `diagnostics_get_pending_fixes`.
- **Failed terminal command capture (Terminal Shell Integration):** command *"Send Last Failed Command to Agent"* that captures the command, exit code, and trailing error output from your integrated terminal and hands it off using the same pre-fill / clipboard flow (0 new MCP tools required for v1).

### `pins`
Avoid dictating file paths and line numbers in chat:
- Editor command (`Alt+P` / context menu) to pin selections, functions, or whole files with an optional note.
- Sidebar **Pinned Context** view with per-pin enable/disable checkboxes, *Clear All*, and `context_get_pins` MCP tool.

---

## Phase 3 — Visual Flows & Interactive Plans

### `flow`
- `flow_show_diagram`: interactive Webview graph (request flow, call tree, architecture) synchronized with the editor — clicking a node jumps to the function, and stepping through a walkthrough highlights the active node.
- **Walkthrough-linked persistence:** diagrams can be linked to a walkthrough so they can be reopened from history instead of being lost when the Webview closes.

### `artifacts`
- `artifact_open`: dedicated Markdown preview/review tab for implementation plans and checklists before execution.

---

## Phase 4 — Bidirectional Code Review

### `review`
- **Human → Agent inline comments:** leave PR-style comments on lines in VS Code with a **"Send N Pending Comments"** batch action (like GitHub *Submit Review*); the agent reads them via `review_get_comments` and resolves them via `review_resolve_comment`.
- **Proposed edits with confirmation (`editor_propose_edit`):** optional flow where the agent proposes a targeted edit without writing to disk yet, showing inline `CodeLens` (`✓ Accept | ✕ Reject | ⇄ Preview Diff`) or a virtual `current ↔ proposed` diff; accepting applies a native `WorkspaceEdit` (full `Ctrl+Z` undo support).
- **Inline hunk actions:** `TextEditorDecorationType` + `CodeLens` (`✓ Accept | ✕ Reject | ? Explain`) directly above modified blocks.
- **Topic-grouped changes:** group Git diffs by logical flow rather than alphabetical file order.

### `changes` (Session Changes Panel)
A persistent, manually opened **"Changes since checkpoint"** view (file list with `+N / −M` and a **Review** button that opens the native diff), similar to the review summary in agent-first IDEs, but for any MCP agent.
- **What it adds over the native Source Control view:** supports multiple labeled session checkpoints (taken automatically when a session connects or manually via command), not just `HEAD`, so you can inspect what changed *during a specific agent task* instead of everything since the last commit.
- **Snapshot mechanism (extension-side, zero agent cost):** `git add -A` into a temporary index (`GIT_INDEX_FILE`) + `git write-tree` stores the full working tree as a tree object without touching the user's index, refs or history; the view diffs the working tree against that tree. Respects `.gitignore`; typically milliseconds.
- **Restore to checkpoint:** revert a single file or the full workspace back to a saved checkpoint tree (with explicit confirmation, including detecting and asking whether to remove untracked files created after the checkpoint), giving Cline-like rollback safety for any MCP agent.
- **Requires Git:** the feature is disabled (view hidden, command unavailable) when the workspace is not a Git repository. No manual file-copy fallback.
- **Agent tools optional:** v1 is UI-only (no new MCP tools). If agent access is added later (e.g. to generate a walkthrough of the changes), use a single tool that returns only a summary (`path`, `+N`, `−M`) and let the agent fetch individual diffs on demand.
- **Known limitation:** cannot reliably separate the user's own edits from the agent's when both edit during the same session; acceptable for v1.

---

## Phase 5 — Runtime Debugging Bridge

### `debug`
Complement simulated walkthrough example traces with real runtime state:
- `debug_set_breakpoints` / `debug_clear_breakpoints` (tracks agent-created breakpoints separately so clearing never removes the user's own breakpoints).
- `debug_get_state`: inspect call stack and real variable values when paused at a breakpoint.
- `debug_start_session`: launch an existing `.vscode/launch.json` configuration.

---

## Future / Nice-to-Have

Ideas worth keeping on the radar once the core phases are solid:
- **Multi-scenario & branching walkthroughs:** support switching between example scenarios or execution branches within a single walkthrough (e.g. shared entry point that forks by file type or flag) without duplicating common steps.
- **`flow` export & large-graph navigation:** export diagrams to Mermaid/SVG for PRs or docs, plus smooth zoom/pan for large monolith graphs.
- **`artifacts` feedback loop:** interactive checkboxes/section comments with a *"Send Feedback / Approve to Agent"* action (only if harness-native plan modes are not enough).

---

## To Review: Agent Context Budget

Not a hard rule, but worth checking whenever a module adds MCP tools, since tool definitions are loaded into the agent's context on every turn whether used or not:
- [ ] **Tool count:** prefer extending an existing tool with a parameter over adding a new tool.
- [ ] **Descriptions:** keep tool descriptions and schemas short.
- [ ] **Result size:** return summaries by default (counts, paths, ranges); let the agent request full content (e.g. a full diff) on demand.
- [ ] **Extension-side work:** anything that can run inside the extension (Git snapshots, diffs, UI views) should not go through the agent at all.
- [ ] **Audit existing tools** (`editor_*`, `walkthrough_*`) against the points above.

---

## Explicitly Out of Scope for MCP

- **Low-latency `Tab` autocomplete / Supercomplete:** requires ~150 ms FIM models per keystroke, which does not fit a conversational MCP agent loop. Use any lightweight autocomplete extension alongside `vs-agent` if needed.
