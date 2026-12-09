import * as vscode from 'vscode';
import { runConfigureAgentsFlow } from './core/agentConfigurator.js';
import { ensureStableBridgeInstalled, getStableBridgePath } from './core/bridgeInstaller.js';
import { DiffService } from './core/diffService.js';
import { HighlightManager } from './core/highlightManager.js';
import { EmbeddedMcpServer } from './core/mcpServer.js';
import { ToolRegistry } from './core/registry.js';
import { SessionRegistry } from './core/sessionRegistry.js';
import { VirtualContentProvider } from './core/virtualContent.js';
import type { VsAgentModule } from './core/module.js';
import { EditorModule } from './modules/editor/editorModule.js';
import { WalkthroughModule } from './modules/walkthrough/walkthroughModule.js';

let mcpServer: EmbeddedMcpServer | undefined;
let sessionRegistry: SessionRegistry | undefined;
let modules: VsAgentModule[] = [];

function getWorkspacePaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // 1. Identify this VS Code extension host window for child agents & integrated terminals
  const hostPid = String(process.pid);
  process.env.VS_AGENT_HOST_PID = hostPid;
  context.environmentVariableCollection.persistent = false;
  context.environmentVariableCollection.description =
    'VS Agent: identifies this VS Code window for MCP agents';
  context.environmentVariableCollection.replace('VS_AGENT_HOST_PID', hostPid);

  // 2. Keep a version-independent bridge copy at ~/.vs-agent/bin/stdio-bridge.js
  let stableBridgePath = getStableBridgePath();
  try {
    stableBridgePath = ensureStableBridgeInstalled(context.extensionPath);
  } catch (err) {
    void vscode.window.showWarningMessage(
      `VS Agent: Could not update stable bridge at ${stableBridgePath}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const version = (context.extension.packageJSON as { version?: string }).version ?? '0.1.0';

  const registry = new ToolRegistry();
  const virtualContent = new VirtualContentProvider();
  virtualContent.register(context);

  const diffService = new DiffService(virtualContent);
  const highlights = new HighlightManager();
  context.subscriptions.push(highlights);

  modules = [
    new EditorModule(highlights, diffService),
    new WalkthroughModule(highlights, diffService),
  ];

  for (const mod of modules) {
    mod.register(context, registry);
  }

  mcpServer = new EmbeddedMcpServer(registry, version);
  sessionRegistry = new SessionRegistry();

  const serverStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  serverStatusItem.command = 'vsAgent.copyMcpConfig';
  context.subscriptions.push(serverStatusItem);

  const updateServerStatus = (): void => {
    if (mcpServer?.isRunning && mcpServer.port) {
      serverStatusItem.text = `$(radio-tower) VS Agent :${mcpServer.port}`;
      serverStatusItem.tooltip = `VS Agent MCP server running at ${mcpServer.url}\nSession registered for automatic multi-window discovery.\nClick to copy MCP client config.`;
    } else {
      serverStatusItem.text = '$(circle-slash) VS Agent (stopped)';
      serverStatusItem.tooltip =
        'VS Agent MCP server is stopped. Run "VS Agent: Start MCP Server".';
    }
    serverStatusItem.show();
  };

  const startServer = async (): Promise<void> => {
    const preferredPort = vscode.workspace
      .getConfiguration('vsAgent')
      .get<number>('port', 49321);
    const boundPort = await mcpServer!.start(preferredPort);
    sessionRegistry!.register(boundPort, getWorkspacePaths());
    updateServerStatus();
  };

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (mcpServer?.isRunning && mcpServer.port) {
        sessionRegistry?.updateWorkspaces(mcpServer.port, getWorkspacePaths());
      }
    }),
    vscode.commands.registerCommand('vsAgent.configureAgents', async () => {
      await runConfigureAgentsFlow(stableBridgePath);
    }),
    vscode.commands.registerCommand('vsAgent.startServer', async () => {
      await startServer();
      void vscode.window.showInformationMessage(
        `VS Agent MCP server listening on ${mcpServer?.url}`
      );
    }),
    vscode.commands.registerCommand('vsAgent.stopServer', async () => {
      sessionRegistry?.unregister();
      await mcpServer?.stop();
      updateServerStatus();
      void vscode.window.showInformationMessage('VS Agent MCP server stopped.');
    }),
    vscode.commands.registerCommand('vsAgent.copyMcpConfig', async () => {
      const url = mcpServer?.url ?? 'http://127.0.0.1:49321/mcp';
      const choice = await vscode.window.showQuickPick(
        [
          {
            label: 'Stdio Bridge · Auto-Discovery (Recommended · Multi-Window)',
            detail: `node "${stableBridgePath}"`,
            mode: 'stdio' as const,
          },
          {
            label: 'Claude Code CLI command (Recommended · Multi-Window)',
            detail: `claude mcp add --scope user vs-agent -- node "${stableBridgePath}"`,
            mode: 'claude-cli' as const,
          },
          {
            label: 'Streamable HTTP URL (Advanced · No window discovery)',
            detail: url,
            mode: 'http' as const,
          },
        ],
        { placeHolder: 'Select MCP client configuration to copy' }
      );

      if (!choice) {
        return;
      }

      let snippet: string;
      if (choice.mode === 'stdio') {
        snippet = JSON.stringify(
          {
            mcpServers: {
              'vs-agent': {
                command: 'node',
                args: [stableBridgePath],
              },
            },
          },
          null,
          2
        );
      } else if (choice.mode === 'claude-cli') {
        snippet = `claude mcp add --scope user vs-agent -- node "${stableBridgePath}"`;
      } else {
        snippet = JSON.stringify(
          {
            mcpServers: {
              'vs-agent': {
                url,
              },
            },
          },
          null,
          2
        );
      }

      await vscode.env.clipboard.writeText(snippet);
      void vscode.window.showInformationMessage('VS Agent: MCP config copied to clipboard.');
    })
  );

  const autoStart = vscode.workspace
    .getConfiguration('vsAgent')
    .get<boolean>('autoStart', true);

  if (autoStart) {
    try {
      await startServer();
    } catch (err) {
      void vscode.window.showErrorMessage(
        `VS Agent: Failed to start MCP server: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  } else {
    updateServerStatus();
  }

  // First-run onboarding prompt (non-blocking)
  if (!context.globalState.get<boolean>('vsAgent.configuredOnce', false)) {
    void vscode.window
      .showInformationMessage(
        'VS Agent: Register automatically in your AI agents (Claude Code, Antigravity, Codex)?',
        'Configure',
        'Later'
      )
      .then(async (selection) => {
        await context.globalState.update('vsAgent.configuredOnce', true);
        if (selection === 'Configure') {
          await runConfigureAgentsFlow(stableBridgePath);
        }
      });
  }
}

export async function deactivate(): Promise<void> {
  sessionRegistry?.unregister();
  await mcpServer?.stop();
  for (const mod of modules) {
    mod.dispose?.();
  }
  modules = [];
}
