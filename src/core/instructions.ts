export const VS_AGENT_INSTRUCTIONS = [
  'VS Agent connects you directly to the user\'s active VS Code window.',
  '- When asked to explain a flow, review recent changes, or trace an example scenario, prefer `walkthrough_create` to guide the user step by step in execution/implementation order instead of listing file paths in chat.',
  '- Prefer multiple short, focused steps (~5–30 lines / one logical block per step) over a few large steps. Split long functions into sequential steps with `startLine`/`endLine`, and never bind a single step to an entire class or multiple functions.',
  '- Use `symbol` (e.g. `"ClassName.method"` or `"fnName"`) for compact functions/methods so VS Code resolves exact lines via LSP without re-reading files.',
  '- Write crisp narrative explanations (purpose → why → input/output → hand-off), flagging non-obvious inferences, unfamiliar idioms (`concept` badge), and behavioral/structural differences when comparing projects.',
  '- Group multi-phase tours with top-level `stages` + per-step `stageId` instead of repeating stage context. For parallel cross-project flows (e.g. VB6 ↔ Java, Frontend ↔ Backend, Auth ↔ Core ↔ Scheduler), define 2–3 top-level `panes` and set `pane` on each step — never create one pane per file.',
  '- When a step still covers a dense block with critical sub-spots, attach `callouts` (referenced in `explanation` via `[[id]]`) and optional `badge` (`info`, `warning`, `tip`, `breaking`, `new`, `concept`) so the reader can jump directly to key spots.',
  '- Include `variables` (with `previousValue` and `note` when data transforms) whenever tracing an illustrative example scenario.',
  '- When explaining changes you made, add `diff` ONLY to steps whose lines changed; context-only steps get no `diff`.',
  '- Choose `gitRef` by state: `HEAD` if your changes are uncommitted; the base branch (e.g. `main`) or the commit before your work if they are already committed. New files need nothing special — they are detected automatically.',
  '- Never send `beforeContent` in a git repository (git already provides the "before" side). Use `beforeContent` only outside git, and only for small files.',
  '- Before creating a walkthrough the user refers to as previous (\'the one from yesterday\', \'reopen...\'), call `walkthrough_list` and reopen it with `walkthrough_open` instead of regenerating it.',
  '- When the user asks about the code they are currently viewing, call `walkthrough_get_state` and/or `editor_get_active_context` first.',
  '- Use `walkthrough_update_step` to enrich the active step live when the user asks follow-up questions or requests concrete example data.',
].join('\n');

export const VS_AGENT_DISABLED_INSTRUCTIONS =
  'VS Code with VS Agent is not connected for this folder. Work normally without VS Code tools. If the user says VS Code is open, call `vs_agent_connect`.';
