import { z } from 'zod';

export const stepBadgeSchema = z.enum(['info', 'warning', 'tip', 'breaking', 'new']);

export const stepCalloutSchema = z.object({
  id: z
    .string()
    .optional()
    .describe('Optional id to link inline from explanation via [[id]].'),
  symbol: z
    .string()
    .optional()
    .describe('Optional symbol name to resolve exact lines via LSP.'),
  startLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('1-based start line (optional when symbol is set).'),
  endLine: z.number().int().min(1).optional().describe('1-based end line.'),
  style: z
    .enum(['info', 'added', 'warning', 'focus'])
    .optional()
    .describe('Sub-highlight style (default: warning).'),
  label: z.string().describe('Short label for the highlighted spot and clickable link.'),
  note: z
    .string()
    .optional()
    .describe('Deeper Markdown explanation shown when clicking this callout.'),
});

export const variableTraceSchema = z.object({
  name: z.string().describe('Variable or symbol name (e.g. "payload").'),
  value: z.string().describe('Example value at this step.'),
  previousValue: z.string().optional().describe('Previous value before transformation.'),
  line: z.number().int().min(1).optional().describe('1-based line for ghost inline display.'),
  note: z.string().optional().describe('Short note explaining this value or change.'),
});

export const stepDiffSchema = z.object({
  gitRef: z.string().optional().describe('Git ref to diff against (e.g. "HEAD", "main").'),
  beforeContent: z
    .string()
    .optional()
    .describe('Only outside a git repo (small files only). Never send in git.'),
  summary: z.string().optional().describe('Brief summary of the change.'),
});

export const walkthroughStepSchema = z.object({
  id: z.string().optional().describe('Optional stable step id.'),
  title: z.string().describe('Short step title in execution order.'),
  badge: stepBadgeSchema
    .optional()
    .describe('Optional typed badge on the card (info, warning, tip, breaking, new).'),
  filePath: z.string().describe('Absolute or workspace-relative file path.'),
  symbol: z
    .string()
    .optional()
    .describe(
      'Compact function/method symbol (e.g. "Class.method" or "fn") to resolve lines via LSP; avoid whole classes or huge functions.'
    ),
  startLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('1-based start line (optional when symbol is set).'),
  endLine: z.number().int().min(1).optional().describe('1-based end line.'),
  explanation: z
    .string()
    .describe('Markdown explanation (use [[callout-id]] to link to step callouts).'),
  callouts: z
    .array(stepCalloutSchema)
    .optional()
    .describe('Optional critical sub-highlights inside this step with deeper notes.'),
  calls: z.array(z.string()).optional().describe('Functions/components called or handed off to.'),
  variables: z
    .array(variableTraceSchema)
    .optional()
    .describe('Live example variable values for hover, inline, and sidebar display.'),
  diff: stepDiffSchema
    .optional()
    .describe('Diff spec for steps whose lines changed.'),
});

export type StepBadge = z.infer<typeof stepBadgeSchema>;
export type StepCalloutInput = z.infer<typeof stepCalloutSchema>;
export type StepCallout = Omit<StepCalloutInput, 'startLine'> & {
  startLine: number;
};
export type VariableTrace = z.infer<typeof variableTraceSchema>;
export type StepDiffSpec = z.infer<typeof stepDiffSchema>;
export type WalkthroughStepInput = z.infer<typeof walkthroughStepSchema>;
export type WalkthroughStep = Omit<WalkthroughStepInput, 'startLine' | 'callouts'> & {
  startLine: number;
  callouts?: StepCallout[];
};

export interface Walkthrough {
  id: string;
  title: string;
  description?: string;
  scenario?: string;
  steps: WalkthroughStep[];
  createdAt: number;
}

export interface WalkthroughHistoryEntry {
  walkthrough: Walkthrough;
  createdAt: number;
  lastOpenedAt: number;
  lastStepIndex: number;
  fileHashes: Record<string, string>;
  stepHashes?: (string | undefined)[];
}
