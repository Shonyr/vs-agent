import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';
import type { AgentToolDefinition, ToolRegistrar } from './module.js';

export class ToolRegistry implements ToolRegistrar {
  private readonly tools = new Map<string, AgentToolDefinition<any>>();

  public registerTool<TSchema extends z.ZodRawShape>(tool: AgentToolDefinition<TSchema>): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    this.tools.set(tool.name, tool);
  }

  public listToolNames(): string[] {
    return Array.from(this.tools.keys());
  }

  public bindToMcpServer(server: McpServer): void {
    for (const tool of this.tools.values()) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.inputSchema,
        },
        async (args: any) => {
          return await tool.handler(args);
        }
      );
    }
  }
}
