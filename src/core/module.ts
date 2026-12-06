import * as vscode from 'vscode';
import type { z } from 'zod';

export interface ToolTextResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface AgentToolDefinition<TSchema extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: TSchema;
  handler: (args: z.infer<z.ZodObject<TSchema>>) => Promise<ToolTextResult> | ToolTextResult;
}

export interface VsAgentModule {
  readonly id: string;
  readonly name: string;
  register(context: vscode.ExtensionContext, registry: ToolRegistrar): void;
  dispose?(): void;
}

export interface ToolRegistrar {
  registerTool<TSchema extends z.ZodRawShape>(tool: AgentToolDefinition<TSchema>): void;
}

export function okResult(payload: unknown): ToolTextResult {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
  };
}

export function errorResult(message: string): ToolTextResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  };
}
