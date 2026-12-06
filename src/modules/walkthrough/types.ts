import { z } from 'zod';

export const variableTraceSchema = z.object({
  name: z.string().describe('Variable or symbol name to inspect in this step (e.g. "payload").'),
  value: z.string().describe('Example value of the variable at this point in the flow.'),
  previousValue: z
    .string()
    .optional()
    .describe('Optional previous value to show how the variable transformed.'),
  line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Optional 1-based line number where to display the ghost inline value.'),
  note: z
    .string()
    .optional()
    .describe('Short explanation of why the variable has this value or how it changed.'),
});

export const stepDiffSchema = z.object({
  gitRef: z
    .string()
    .optional()
    .describe('Git ref to compare against (e.g. "HEAD", "main").'),
  beforeContent: z
    .string()
    .optional()
    .describe('Only when the file is not in a git repository (small files only). Never send in a git repo.'),
  summary: z
    .string()
    .optional()
    .describe('Brief summary of what changed in this step.'),
});

export const walkthroughStepSchema = z.object({
  id: z.string().optional().describe('Optional stable step id.'),
  title: z.string().describe('Short title of this step in the execution/implementation flow.'),
  filePath: z.string().describe('Absolute or workspace-relative file path.'),
  startLine: z.number().int().min(1).describe('1-based start line for this step.'),
  endLine: z.number().int().min(1).optional().describe('1-based end line for this step.'),
  explanation: z
    .string()
    .describe('Markdown explanation of what happens here and why it is designed this way.'),
  calls: z
    .array(z.string())
    .optional()
    .describe('Optional list of functions/components this step calls or hands off to.'),
  variables: z
    .array(variableTraceSchema)
    .optional()
    .describe('Live example variable values for this step (shown on hover, inline, and sidebar).'),
  diff: stepDiffSchema
    .optional()
    .describe('Optional diff specification so the user can inspect before/after for this step.'),
});

export type VariableTrace = z.infer<typeof variableTraceSchema>;
export type StepDiffSpec = z.infer<typeof stepDiffSchema>;
export type WalkthroughStep = z.infer<typeof walkthroughStepSchema>;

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
}

