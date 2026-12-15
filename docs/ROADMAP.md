# Roadmap

Planned modular extensions to expand `vs-agent` into a complete human ↔ agent visual collaboration layer inside standard VS Code.

---

## Phase 2 — Semantic Eyes, Rich Walkthrough Cards & Shared Context (High Impact)

### `walkthrough` & `editor` (v0.1 Polish, Dual-Pane & Persistence)
- **v0.1 usability & context-budget polish (0 new MCP tools):**
  - Validate file paths and line bounds on `walkthrough_create` (returning warnings instead of failing silently) and allow updating `filePath` / `startLine` / `endLine` in `walkthrough_update_step`.
  - Return compact summaries from `walkthrough_navigate` and `walkthrough_update_step` instead of echoing the full step payload, cap `openTabs` in `editor_get_active_context`, and tighten verbose tool descriptions.
  - Show a subtle status bar indicator when standalone `editor_highlight_range` highlights are active (click to clear).
- **Rich inline cards & movable Walkthrough Reader (`0 new MCP tools`):**
  - **Inline cards (`supportHtml = true`):** anchored below the highlighted block (native VS Code Comments convention), theme-safe typed badges (`info`, `warning`, `tip`, `breaking`, `new`), clickable `Flow / Calls` links, virtual viewer/diff for large example payloads, and optional step-scoped `callouts[]` with clickable links.
  - **Movable Walkthrough Reader (`WebviewView`):** optional fixed reader panel (draggable anywhere across Bottom Panel, Secondary Side Bar, or Activity Bar) with 1-click mode switching (`vsAgent.walkthrough.cardDisplay`: `'inline' | 'panel' | 'both' | 'editor'`). Adapts across 3 geometries (single-column sidebar, 2-column bottom panel with independent column scroll, and full-width editor/floating window with `Auto / Stacked / 2 Cols` toggle), with GFM tables/nested lists, accordion Key Spots, `Step X/Y` quick jump menu, reading footer, scroll preservation, and persisted `Aa` text scaling.
  - **Reader as editor tab (`WebviewPanel`, `cardDisplay: 'editor'`):** the same Reader hosted as an editor tab (with native editor background), so it can be moved into a floating window ("Move into New Window") on a secondary monitor. Restored after reload (panel serializer); walkthrough code, diffs, calls, and multi-pane slots skip the Reader's editor group so code never opens on top of it.
  - **Step granularity guidance:** instruct agents to prefer multiple short, focused steps (~5–30 lines / one responsibility per step) and split long functions sequentially instead of binding a single step to a whole class or multi-function span.
- **Narrated stages & single-flow Multi-Pane comparative walkthroughs (`0 new MCP tools`):**
  - **Stages:** optional top-level `stages?: [{ id, title, summary }]` + `stageId?: string` per step (avoids repeating stage summaries across steps), rendering a subtle stage header on the first step of each stage and collapsible stage groups in the **Walkthrough Steps** view.
  - **Single-flow Multi-Pane (`N:M`, 2–3+ projects):** optional `panes: [{ id, label }]` + per-step `pane: string` driving parallel editor columns as one sequential flow (`Alt+Shift+Right` / `Alt+Shift+Left`). Supports arbitrary `1:1`, `N:1`, and `N:M` asymmetries (e.g. legacy VB6 ↔ Java/SQL, Frontend ↔ Backend, or 3-project flows like Auth ↔ Core ↔ Scheduler) without rigid step pairing:
    - **Configurable visible columns (`vsAgent.walkthrough.maxVisiblePanes`, default `2`) with sticky hub-aware home slots:** each project keeps a fixed column for the lifetime of the walkthrough (zero tab duplication, zero side-swapping; deterministic across Next, Previous, and random jumps). When a tour has more projects than visible columns, the hub project with the most transitions gets a dedicated column and the least-coupled projects share a slot, with project pills in the Reader header showing active/visible/hidden panes and allowing 1-click manual focus.
    - Distinct highlight colors per project (active strong vs. passive muted reference highlight on companion columns), and a single active narrative card (inline on the active pane or fixed in the Reader) to avoid visual clutter.
    - Works across multi-root folders or files in the same folder, with per-step SHA-1 stale detection on all panes and a lightweight regex symbol fallback for legacy languages without an LSP (`Sub`/`Function` in VB6, `CREATE PROCEDURE`/`FUNCTION` in SQL).
  - **Narrative guidance & trust cues:** concise narrative instructions in `VS_AGENT_INSTRUCTIONS` + `explanation` schema (purpose → why → input/output → hand-off, flagging non-obvious inferences and unfamiliar APIs/idioms, and explaining behavioral/structural differences when comparing two sides), optional `concept` badge, and clear illustrative labeling on simulated example variables until `debug` provides runtime values.
- **Pinned, shareable & updatable walkthroughs (0 new MCP tools):**
  - **Pin (`pinned: true`):** pinned local walkthroughs stay at the top of the **Walkthroughs** view and are protected from the 20-entry limit and *Clear History*.
  - **Save to Repo & auto-discovery:** saves a portable `schemaVersion: 1` JSON (relative paths, no `beforeContent`) into a user-configurable folder (`vsAgent.walkthroughsDir`, default `.vs-agent/walkthroughs`, created only on demand; prompts for target folder in multi-root). Repo walkthroughs load automatically in the **Walkthroughs** view while keeping personal `lastStepIndex` in `workspaceState` so browsing never dirties Git.
  - **Export / Import anywhere:** *Export to File...* (`.json` or `.md` for PRs/docs) and *Import from File...* via native VS Code file dialogs.
  - **Ask Agent to Update (stale recovery):** action on stale warnings and history items that pre-fills the integrated terminal or copies a compact prompt (`id` + `staleFiles`) so the agent refreshes lines/explanations in place (and syncs back to the repo `.json` if file-backed).

### `diagnostics` & `symbols` (2 consolidated MCP tools)
Leverage VS Code's warm Language Server (LSP) instead of forcing agents to `grep` or re-run full builds:
- `code_diagnostics({ action: 'problems' | 'pending_fixes', ... })`: read live errors/warnings from the Problems panel (capped summary by default) or fetch queued Quick Fix items.
- `code_symbols({ action: 'outline' | 'references' | 'definition' | 'call_hierarchy', ... })`: compiler-accurate symbol navigation and call graphs.
- **Quick Fix in the editor (`CodeActionProvider` + `HoverProvider`):** *"Fix / Explain with VS Agent"* on hover and `Ctrl+.`. Pre-fills the prompt in a bound/detected integrated terminal (without pressing `Enter`), or focuses the chat panel + copies the structured prompt to clipboard and queues it for `code_diagnostics(action: 'pending_fixes')`.
- **Failed terminal command capture (Terminal Shell Integration):** command *"Send Last Failed Command to Agent"* that captures the command, exit code, and trailing error output from your integrated terminal and hands it off using the same pre-fill / clipboard flow (0 new MCP tools required for v1).

### `pins`
Avoid dictating file paths and line numbers in chat:
- Editor command (`Alt+P` / context menu) to pin selections, functions, or whole files with an optional note.
- Sidebar **Pinned Context** view with per-pin enable/disable checkboxes, *Clear All*, and `context_get_pins` MCP tool.

---

## Phase 3 — Visual Flows & Interactive Plans

### `flow`
- `flow_show_diagram`: interactive Webview graph (request flow, call tree, architecture) synchronized with the editor — clicking a node jumps to the function, and stepping through a walkthrough highlights the active node.
- **Lightweight execution-sequence / Codemap mode (standalone, no full prose):** an optional fast call-flow mode (inspired by Windsurf Codemaps) for codebases the developer already knows, showing only the function execution sequence / call graph with clickable nodes that jump straight to code — without needing full narrated walkthrough prose.
- **Walkthrough-linked persistence:** diagrams can be linked to a walkthrough so they can be reopened from history instead of being lost when the Webview closes.

### `artifacts`
- `artifact_open`: dedicated Markdown preview/review tab for implementation plans and checklists before execution.

---

## Phase 4 — Bidirectional Code Review

### `review`
- **Human → Agent inline comments (`review_comments({ action: 'list' | 'resolve', ... })`):** leave PR-style comments on lines in VS Code with a **"Send N Pending Comments"** batch action (like GitHub *Submit Review*); the agent reads and resolves them through a single consolidated tool.
- **Proposed edits with confirmation (`editor_propose_edit`):** optional flow where the agent proposes a targeted edit without writing to disk yet, showing inline `CodeLens` (`✓ Accept | ✕ Reject | ⇄ Preview Diff`) or a virtual `current ↔ proposed` diff; accepting applies a native `WorkspaceEdit` (full `Ctrl+Z` undo support).
- **Inline hunk actions:** `TextEditorDecorationType` + `CodeLens` (`✓ Accept | ✕ Reject | ? Explain`) directly above modified blocks.
- **Audit mode (step/stage verification, 0 new MCP tools):** mark walkthrough steps or stages as *pending*, *verified*, *flagged (with note)*, or *rejected* after inspecting the code, summarizing audit progress and feeding flagged/rejected notes back via `walkthrough_get_state` / `review_comments`. Complements on-the-spot `editor_propose_edit` / per-hunk Accept/Reject for large multi-file reviews.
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

### `debug` (1 consolidated MCP tool, optional module)
Complement simulated walkthrough example traces with real runtime state via `debug_control({ action: 'set_breakpoints' | 'clear_breakpoints' | 'get_state' | 'start', ... })`:
- Batch `set_breakpoints` / `clear_breakpoints` (tracks agent-created breakpoints separately so clearing never removes the user's own breakpoints).
- `get_state`: inspect call stack and real variable values when paused at a breakpoint (capped depth/items).
- `start`: launch an existing `.vscode/launch.json` configuration.

---

## Future / Nice-to-Have

Ideas worth keeping on the radar once the core phases are solid:
- **Multi-scenario & branching walkthroughs:** support switching between example scenarios or execution branches within a single walkthrough (e.g. shared entry point that forks by file type or flag) without duplicating common steps.
- **Opt-in "Check my understanding" & Presentation mode:** optional learning checks at the end of a stage (strictly opt-in so it never interrupts normal auditing) and a zen/presentation layout for live code walkthroughs with teammates.
- **CodeTour (`.tour`) import/export:** interoperability with existing `.tour` files without compromising `vs-agent`'s richer schema (`symbol`, `variables`, `callouts`, `stages`, dual-pane).
- **`flow` export & large-graph navigation:** export diagrams to Mermaid/SVG for PRs or docs, plus smooth zoom/pan for large monolith graphs.
- **`artifacts` feedback loop:** interactive checkboxes/section comments with a *"Send Feedback / Approve to Agent"* action (only if harness-native plan modes are not enough).

---

## Agent Context Budget (Design Rules)

MCP tool definitions are sent on every turn (cached as static prefix by modern providers), while tool **responses** accumulate in conversation history and are re-read on every subsequent turn. Every module must follow these rules to stay lightweight (~16–18 active tools max across all phases, ~120 tokens in `DISABLED` mode):

- **Consolidate by shared-shape domain (`action` parameter), never into "god tools":** group related operations that share inputs (e.g. `code_symbols`, `code_diagnostics`, `review_comments`, `debug_control`), keeping schemas simple so models don't waste tokens on parameter retries.
- **Per-module Settings toggles (`vsAgent.modules.<name>`):** optional/occasional modules (e.g. `debug`, `review`) can be disabled in VS Code Settings so they register **0 tools**. Never toggle `tools/list` dynamically mid-session — keep it stable to preserve provider **prompt caching**.
- **Zero-echo, capped responses:** return compact JSON summaries (never echo back full inputs like `explanation`/`variables` the agent just sent) and enforce hard caps (`maxItems`, `maxChars`, capped `openTabs`) with detail fetched on demand.
- **Short descriptions & batch inputs:** keep tool/parameter descriptions to 1–2 crisp sentences and support batch operations (`steps[]`, `breakpoints[]`) to avoid extra round-trips.
- **Extension-side first:** anything purely local/UI (`changes` checkpoints/restore, walkthrough pin/export, Quick Fix, failed terminal capture) runs inside the extension with **0 MCP tools**.
- **v0.1 audit (scheduled in Phase 2):** tighten `walkthrough_navigate`/`walkthrough_update_step` payloads, cap `editor_get_active_context.openTabs`, and trim verbose schema descriptions.

---

## Explicitly Out of Scope for MCP

- **Low-latency `Tab` autocomplete / Supercomplete:** requires ~150 ms FIM models per keystroke, which does not fit a conversational MCP agent loop. Use any lightweight autocomplete extension alongside `vs-agent` if needed.
