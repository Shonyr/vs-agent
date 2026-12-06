# Roadmap

Planned modular extensions to expand `vs-agent` into a complete human ↔ agent visual collaboration layer inside standard VS Code.

---

## Phase 2 — Semantic Eyes, Rich Walkthrough Cards & Shared Context (High Impact)

### `walkthrough` (UI Polish & Dual-Pane Comparative Mode)
- **Rich inline cards (`supportHtml = true`):** theme-safe typed badges/callouts (`info`, `warning`, `tip`, `breaking`, `new`), collapsible `<details>` blocks for large example payloads, and clickable `Flow / Calls` links that jump directly to symbols or steps.
- **Dual-pane comparative walkthroughs (side-by-side flows):** optional `panes: { leftLabel, rightLabel }` + per-step `secondary` target opening `ViewColumn.One` and `ViewColumn.Two` in sync (`Alt+]` / `Alt+[` advance both panes together). Designed for **Legacy ↔ Migration** (e.g. VB6 ↔ Java), **Frontend ↔ Backend**, or **v1 ↔ v2** refactors:
  - Distinct highlight colors per side (e.g. amber/purple left, blue/green right) and a single unified narrative card to avoid visual clutter.
  - Supports asymmetric steps (when logic was removed or newly introduced on one side) and cross-project/multi-root paths with per-file SHA-1 stale detection on both sides.

### `diagnostics` & `symbols`
Leverage VS Code's warm Language Server (LSP) instead of forcing agents to `grep` or re-run full builds:
- `diagnostics_get_problems`: read live errors/warnings from the Problems panel.
- `symbols_get_outline`, `symbols_find_references`, `symbols_get_definition`, `symbols_call_hierarchy`: compiler-accurate symbol navigation and call graphs.
- **Quick Fix in the editor (`CodeActionProvider` + `HoverProvider`):** *"Fix / Explain with VS Agent"* on hover and `Ctrl+.`. Pre-fills the prompt in a bound/detected integrated terminal (without pressing `Enter`), or focuses the chat panel + copies the structured prompt to clipboard and queues it in `diagnostics_get_pending_fixes`.

### `pins`
Avoid dictating file paths and line numbers in chat:
- Editor command (`Alt+P` / context menu) to pin selections or functions with an optional note.
- Sidebar **Pinned Context** view + `context_get_pins` MCP tool.

---

## Phase 3 — Visual Flows & Interactive Plans

### `flow`
- `flow_show_diagram`: interactive Webview graph (request flow, call tree, architecture) synchronized with the editor — clicking a node jumps to the function, and stepping through a walkthrough highlights the active node.

### `artifacts`
- `artifact_open`: dedicated Markdown preview/review tab for implementation plans and checklists before execution.

---

## Phase 4 — Bidirectional Code Review

### `review`
- **Human → Agent inline comments:** leave PR-style comments on lines in VS Code; the agent reads them via `review_get_comments` and resolves them via `review_resolve_comment`.
- **Proposed edits with confirmation (`editor_propose_edit`):** optional flow where the agent proposes a targeted edit without writing to disk yet, showing inline `CodeLens` (`✓ Accept | ✕ Reject | ⇄ Preview Diff`) or a virtual `current ↔ proposed` diff; accepting applies a native `WorkspaceEdit` (full `Ctrl+Z` undo support).
- **Inline hunk actions:** `TextEditorDecorationType` + `CodeLens` (`✓ Accept | ✕ Reject | ? Explain`) directly above modified blocks.
- **Topic-grouped changes:** group Git diffs by logical flow rather than alphabetical file order.

---

## Phase 5 — Runtime Debugging Bridge

### `debug`
Complement simulated walkthrough example traces with real runtime state:
- `debug_set_breakpoints` / `debug_clear_breakpoints`
- `debug_get_state`: inspect call stack and real variable values when paused at a breakpoint.
- `debug_start_session`: launch an existing `.vscode/launch.json` configuration.

---

## Explicitly Out of Scope for MCP

- **Low-latency `Tab` autocomplete / Supercomplete:** requires ~150 ms FIM models per keystroke, which does not fit a conversational MCP agent loop. Use any lightweight autocomplete extension alongside `vs-agent` if needed.
