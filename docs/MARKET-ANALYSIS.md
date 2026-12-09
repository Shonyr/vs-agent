# Market Analysis & Positioning

> As of 2026-12-09. Validates `vs-agent` against current tools, records the product vision behind walkthroughs, and lists roadmap adjustments. Read alongside [ROADMAP.md](ROADMAP.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## Verdict

- **Worth it:** yes. The problem is now widely called **comprehension debt**: the gap between how much AI-written code ships and how much of it people actually understand. One randomized trial cited by O'Reilly found developers using AI on a new library finished in about the same time but scored 17% lower on a follow-up comprehension quiz.
- **Makes sense:** yes. The market optimizes for *accepting* agent changes faster (diffs, Keep/Undo, review bots), not for *understanding* them as a narrated flow.
- **Already solved elsewhere:** only partially. Several small extensions generate code tours from an agent, and Windsurf Codemaps maps code around a question. None combines narrated stages, example data, dual-pane comparison, and harness-agnostic MCP inside official VS Code.
- **Switch to a fork instead:** no. Keep building, and invest first in the differentiators below.
- **Overlap is not a reason to cut.** `vs-agent` aims to be a complete, general agent ↔ editor integration interface, not only a code-explanation tool. Features other tools also have (e.g. propose-edit with Accept/Reject) stay in scope when useful, so users don't need extra tools for what the extension can handle. Overlap only affects priority, never inclusion.

## Product Vision: Narrated Walkthroughs

The goal is **not** a call-trace map, and **not** only a call-trace map. The goal is a **narration**: as if the agent sat next to the developer and explained what it implemented, in execution order:

> "To support X, requests enter through this endpoint. It can receive A, B and C. It calls `parseUpload` because the raw payload has to be extracted, normalized and validated first. Note this line: the date arrives as text and is expanded here into this structure. The result is handed to `persistBatch`, which…"

Both layers are wanted:

1. **Trace layer (what calls what):** useful for large, disorganized files where you must jump up and down to follow calls. This is what Codemaps does well.
2. **Narrative layer (what each part does and why):** the main goal. For every part of the flow the reader should learn:
   - **Purpose:** what this function or section is responsible for, and which stage of the flow it belongs to.
   - **Why this way:** the design decision behind it.
   - **Input → output:** what it receives, what it produces, with a concrete example.
   - **How it hands off:** what exactly it passes to the next part.
   - **Gotchas:** tricks, edge cases, or details that matter more than the rest, highlighted on the exact lines.
   - **Unfamiliar techniques:** APIs, SQL functions or idioms an agent used that the reader may not know (valid but uncommon), explained briefly.

It is an expanded, in-editor version of asking "what does this function do?" in chat, but answered **in the context of the whole implementation** rather than in isolation.

### How the current schema maps to this vision

| Narrative need | Existing field (`src/modules/walkthrough/types.ts`) | Status |
|---|---|---|
| Sequence in execution order | ordered `steps[]` + `symbol` | Done |
| What it calls / hands off to | `calls[]` | Done (clickable links) |
| Purpose and why | `explanation` | Done |
| Highlight what matters inside a step | `callouts[]` (`label`, `note`, `[[id]]` links) + `badge` | Done |
| Input → output with example data | `variables[]` (`value`, `previousValue`, `note`) | Done |
| Stages grouping several steps | — | **Missing** |
| Explain unfamiliar APIs / idioms | — (only possible ad hoc in `explanation`) | **Missing guidance** |
| Narrative structure per step | — (MCP `instructions` don't ask for it) | **Missing guidance** |

The schema already covers most of the vision. The largest gap is in **how agents are told to write steps**, not in the data model.

### Proposed changes (0 new MCP tools)

- **Stages:** optional top-level `stages?: [{ id, title, summary }]` on the walkthrough plus `stageId?: string` per step (avoids repeating stage summaries across steps and keeps output tokens low). Render a subtle stage header at the top of the first step in each stage and group collapsible steps by stage in the **Walkthrough Steps** view.
- **Narrative instructions:** keep `VS_AGENT_INSTRUCTIONS` concise (1–2 lines asking for purpose → why → input/output → hand-off, flagging non-obvious inferences/unfamiliar APIs, and explaining behavioral/structural differences when comparing two sides) plus a crisp `explanation` field description; offer deeper authoring guidance via an optional MCP `prompt` (0 per-turn cost until invoked).
- **Optional `concept` callouts:** a callout style or badge for "unfamiliar technique" notes, so they stand out from regular highlights.
- **Single-flow dual-pane (`pane: 'left' | 'right'`):** one sequential walkthrough across two columns supporting arbitrary `N:M` asymmetries (e.g. scattered legacy steps vs. consolidated migration steps) instead of rigid 1:1 paired `secondary` targets, with deterministic companion-pane tracking on random jumps.

## Market Landscape

### Agent-first IDEs (VS Code forks)

| Product | What it does for code understanding | Relation to `vs-agent` |
|---|---|---|
| [Windsurf Codemaps](https://cognition.com/blog/codemaps) | AI-annotated maps of code for a question/task: nested sections linking to exact lines, a node-diagram view, and a "trace guide". Built on DeepWiki; shareable links. | Closest conceptual competitor ("understand code before you vibe it"). Covers the trace layer well; it is a map to consult, not a narration with example data. Not diff-based. Windsurf-only; an open `.codemap` protocol was only floated. |
| [Google Antigravity](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/) | Artifacts: implementation plan, diffs, diagrams, browser recordings, and a final walkthrough. Comments on artifacts feed back to the agent. | Its walkthrough is a summary document of what was done and verified, not an in-editor tour. Strong on feedback loop and browser verification. |
| [Cursor](https://cursor.com/changelog/2-1) | Review Changes pane, AI code review, Bugbot (`/review`). | Helps approve changes and catch bugs, not understand the flow. |
| [Kiro (AWS)](https://kiro.dev/blog/introducing-kiro/) | Spec-driven: requirements → design → tasks approved before code generation. | Control before code, not comprehension after. Complementary. |

### Native VS Code / Copilot

- [Keep/Undo per hunk, file or all](https://code.visualstudio.com/docs/agents/run/review-code-edits), checkpoints, and an [Agents window](https://code.visualstudio.com/docs/agents/agents-window) for parallel sessions.
- Already covers much of planned `review` (inline Accept/Reject) and `changes`, at least when Copilot is the agent.
- No walkthrough or guided explanation features found.

### Harness level (Claude Code)

- [Explanatory and Learning output styles](https://code.claude.com/docs/en/output-styles): insights while working; Learning also asks the user to write parts of the code. Explanations live in chat, not in the editor.
- [Open feature request (Aug 2026)](https://claudeissues.com/issue/85769-feature-hover-on-a-changed-line-in-vs-codes-native-git-diff-shows-claudes-ration): show per-hunk rationale on hover in VS Code's git diff. Not shipped; confirms the need.

### Code-tour extensions (direct competitors)

| Extension | Agent connection | Relevant features | Maturity |
|---|---|---|---|
| [Intraview](https://marketplace.visualstudio.com/items?itemName=Intraview.intraview) | Own CLI (not MCP); works with Claude Code, Cursor, Copilot, Cline, Antigravity | Git-stored tours, drift detection + regeneration, call-graph/dataflow analysis, structured reader → agent feedback, inline step editing | ~3,300 installs, v1.0.1, free |
| [CodeTour IA](https://github.com/maurice30120/codetour) (Microsoft CodeTour fork) | ACP, read-only | Project Tour and Changes Tour from a git range, Mermaid, per-step chat, `.tours/` format | 2 stars, not on Marketplace, MIT |
| [Nautilus](https://github.com/gooplancton/nautilus-vscode) | HTTP MCP, ~24 tools | Side-by-side diffs, TTS narration, quizzes/exercises, guided tasks with checkpoints, drift warnings | Experimental, 0 stars |
| [CodeWalk](https://marketplace.visualstudio.com/items?itemName=AbdulRehmanMemon.codewalk-tours) | Claude Code CLI only | Tours from diffs (uncommitted, last commit, branch vs main), JSON in `.codewalk/`, Markdown export, anchor repair | 3 installs |
| [MCP Walkthrough](https://glama.ai/mcp/servers/Stefan-Nitu/mcp-walkthrough) | MCP stdio, 5 tools | Inline bubbles, TTS narration | Small, little maintenance |

Unverified: Cline appeared to have an "Explain Changes" feature, but its docs page returned 404.

## Gains and Losses

### Real differentiators

1. **Live Example Variables:** concrete example values (`previousValue → value`) in hover, ghost text and sidebar. Not found in any competitor.
2. **Dual-pane comparison:** nobody offers it. The most valuable roadmap item for legacy migrations (e.g. VB6 → Java).
3. **Narrated stages with in-step callouts:** competitors offer flat steps or call maps.
4. **LSP anchoring (`symbol`):** competitors anchor by line or text anchors, which break easily.
5. **Harness-agnostic MCP** with multi-window discovery and silent `DISABLED` mode.
6. **Low context budget** (≤ 16–18 tools, zero echo, hard caps). Nautilus exposes ~24 tools.
7. **Official VS Code + any harness + own subscription:** no dependency on a fork's pace or credit system.

### No longer differentiating

Tours, drift detection, storing tours in the repo, and reader → agent feedback already exist (Intraview has all four). They are table stakes, not the pitch.

### What is lost by not using a fork

| Loss | Real weight |
|---|---|
| Tab autocomplete / Supercomplete | Low: Copilot (incl. Next Edit Suggestions) runs alongside in VS Code. Only floating render is fork-exclusive. |
| In-buffer diff overlays tied to the agent | Medium: `CommentController`, decorations and CodeLens cover most of it. |
| Browser verification and recordings (Antigravity) | Intentionally out of scope (harness concern). |
| Semantic indexing, cloud/parallel agents | Covered by the harness. |
| Separating agent edits from user edits | Real; already noted as a `changes` limitation. Forks solve it by owning both sides. |
| Maintenance time | The most real cost. |

## Roadmap Adjustments

**Overlapping features (kept, priority by value):** overlap with VS Code or a harness does not remove a feature. It only means the differentiators come first.

- `editor_propose_edit` + per-hunk Accept/Reject: overlaps with Claude Code's diff approval and Copilot's per-hunk Keep/Undo. Covers small, scoped changes reviewed on the spot, where a walkthrough (even a single-step one) is too heavy, and gives the same flow to harnesses without their own IDE diff integration. Walkthroughs and audit mode remain the tools for large, multi-file changes and long execution sequences.
- Checkpoint **restore** in `changes`: overlaps with Claude Code's rewind and VS Code checkpoints, but stays harness-agnostic.
- `artifacts`: overlaps with harness plan modes.

**Raise priority:**

1. **Stages + narrative instructions** (see Product Vision).
2. **Dual-pane walkthroughs.**
3. **Markdown export and Save to Repo:** answer "how was this built?" by sharing the walkthrough or pasting it into a PR.
4. **`code_symbols` with call hierarchy:** more precise and cheaper walkthroughs.
5. **`review_comments` (human → agent):** Intraview shows anchored feedback is valuable.

## New Ideas

- **"Check my understanding" mode (opt-in / future):** optional learning mode at the end of a stage or walkthrough where the agent asks 2–3 questions or corrects the user's summary. Strictly opt-in so it never interrupts day-to-day auditing.
- **Audit mode / review coverage:** mark walkthrough steps/stages as verified, flagged (with note), or rejected (0 new MCP tools; read via `walkthrough_get_state`), plus flagging unexplained hunks in `changes`.
- ~~**Per-hunk rationale (rejected):**~~ pre-writing rationale for every git hunk or calling the agent on hover creates uncontrolled token burn (similar to Tab autocomplete). On-demand explanation is already covered cleanly by walkthroughs plus user-initiated `? Explain`, Quick Fix, and `pins`.
- **Offer a walkthrough after a task, without hooks:** hooks exist in several harnesses (Claude Code, [Codex](https://developers.openai.com/codex/hooks), [Gemini CLI](https://developers.googleblog.com/tailor-gemini-cli-to-your-workflow-with-hooks/) v0.26+, Cursor), but each has its own config location, event names (PascalCase vs camelCase), I/O format and trust flow, and they change often. Installing them needs one adapter per harness and can break silently on format changes. That is acceptable for a **peripheral integration** (AGENTS.md "Direction of control"): opt-in from `Configure Agents`, idempotent install/uninstall, only for harnesses with known support (Claude Code first), skipped silently elsewhere, and guarded against stop-hook loops. Since breakage loses nothing core, it can sit alongside agnostic options:
    - **MCP `instructions`:** one line, e.g. "after a large multi-file task, offer the user a walkthrough of the changes". Works in every MCP client; soft (the model may skip it).
    - **Editor-side nudge:** VS Code detects many changed files since the agent connected (git) and shows a subtle status-bar indicator that pre-fills or copies a "walkthrough of these changes" prompt, reusing the existing pre-fill/clipboard flow. Fully harness-agnostic; the user decides.
    - **Optional hook** (the peripheral integration above) for users who want the offer to happen automatically. **Priority: nice-to-have.** First check feasibility in Claude Code: the hook must also fire when Claude Code runs from the VS Code panel, install and uninstall must be idempotent, and it must not loop. If any check fails, drop it with no loss. Plug-and-play setup remains the integration that matters most.
- **Presentation mode:** full-screen/zen walkthrough with larger cards for explaining code to someone else.
- **CodeTour (`.tour`) interoperability:** export/import to avoid isolation from an existing ecosystem.
- **Mark example values as illustrative** until the `debug` module provides real runtime values.

## Risks

- **Platform risk:** Microsoft or Anthropic may ship something similar natively. Keep differentiation in what is hard to copy: narrated stages, dual-pane, example data, LSP anchoring, review coverage.
- **Hallucination risk:** a walkthrough is only as good as the agent writing it. LSP anchoring and real git diffs mitigate it; simulated example values must look illustrative.

## Conceptual References

General knowledge, not looked up online for this document:

- **Program model vs. situation model** (Pennington, 1987): readers build a control-flow model (what calls what) and a domain model (what each part is for). Codemaps mostly delivers the first; narrated walkthroughs target both.
- **Top-down comprehension with hypotheses and beacons** (Brooks, 1983): experts start from a high-level hypothesis and confirm it with code signals. A stage summary followed by detailed steps mirrors this.
- **Literate programming** (Knuth): order code for a human reader rather than the compiler.
- **Stepdown rule** (*Clean Code*): read top-down, one level of abstraction at a time.
- **C4 model** (Simon Brown): zoom levels, a model for stage → step → line.
- **Diátaxis:** separates *explanation* from *reference*. Codemaps is closer to reference; `vs-agent` aims at explanation.

## Sources

- [Windsurf Codemaps – Cognition](https://cognition.com/blog/codemaps) · [Codemaps docs](https://docs.windsurf.com/windsurf/codemaps.md)
- [Google Antigravity – Developers Blog](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/) · [Antigravity Artifacts](https://www.antigravity.google/docs/artifacts) · [Antigravity codelab](https://codelabs.developers.google.com/getting-started-agy-ide)
- [Cursor changelog 2.1](https://cursor.com/changelog/2-1) · [Cursor release notes](https://cursor.com/docs/release-notes/ide)
- [VS Code – Review and revert agent changes](https://code.visualstudio.com/docs/agents/run/review-code-edits) · [VS Code – Agents window](https://code.visualstudio.com/docs/agents/agents-window)
- [Claude Code – Output styles](https://code.claude.com/docs/en/output-styles) · [Feature request: per-hunk rationale](https://claudeissues.com/issue/85769-feature-hover-on-a-changed-line-in-vs-codes-native-git-diff-shows-claudes-ration)
- [Kiro – Introducing Kiro](https://kiro.dev/blog/introducing-kiro/) · [One year of Kiro](https://kiro.dev/blog/one-year/)
- [Intraview](https://marketplace.visualstudio.com/items?itemName=Intraview.intraview) · [CodeTour IA](https://github.com/maurice30120/codetour) · [Nautilus](https://github.com/gooplancton/nautilus-vscode) · [CodeWalk](https://marketplace.visualstudio.com/items?itemName=AbdulRehmanMemon.codewalk-tours) · [MCP Walkthrough](https://glama.ai/mcp/servers/Stefan-Nitu/mcp-walkthrough)
- [Comprehension debt – O'Reilly](https://www.oreilly.com/radar/comprehension-debt-the-hidden-cost-of-ai-generated-code/) · [Addy Osmani](https://addyosmani.com/blog/comprehension-debt/) · [arXiv 2604.13277](https://arxiv.org/pdf/2604.13277)
