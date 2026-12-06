# Roadmap

Planned modular extensions to expand `vs-agent` into a complete human ↔ agent visual collaboration layer inside standard VS Code.

---

## Phase 2 — Semantic Eyes & Shared Context (High Impact)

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

## Phase 3 — Bidirectional Code Review

### `review`
- **Human → Agent inline comments:** leave PR-style comments on lines in VS Code; the agent reads them via `review_get_comments` and resolves them via `review_resolve_comment`.
- **Inline hunk actions:** `TextEditorDecorationType` + `CodeLens` (`✓ Accept | ✕ Reject | ? Explain`) directly above modified blocks.
- **Topic-grouped changes:** group Git diffs by logical flow rather than alphabetical file order.

---

## Phase 4 — Visual Flows & Interactive Plans

### `flow`
- `flow_show_diagram`: interactive Webview graph (request flow, call tree, architecture) synchronized with the editor — clicking a node jumps to the function, and stepping through a walkthrough highlights the active node.

### `artifacts`
- `artifact_open`: dedicated Markdown preview/review tab for implementation plans and checklists before execution.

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
