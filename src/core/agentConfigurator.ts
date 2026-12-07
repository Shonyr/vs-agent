import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as jsonc from 'jsonc-parser';

const execFileAsync = promisify(execFile);

type AgentId = 'claude' | 'antigravity' | 'codex' | 'gemini-cli';

interface DetectedAgent {
  id: AgentId;
  label: string;
  detail: string;
  alreadyConfigured: boolean;
  hasDifferentConfig: boolean;
}

interface ConfigureOutcome {
  label: string;
  status: 'configured' | 'updated' | 'already-configured' | 'error';
  message: string;
}

async function runCli(
  command: string,
  args: string[],
  timeoutMs = 10000
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(command, args, {
    timeout: timeoutMs,
    windowsHide: true,
    shell: process.platform === 'win32',
  });
}

async function isCommandAvailable(command: string, versionArg = '--version'): Promise<boolean> {
  try {
    await runCli(command, [versionArg], 4000);
    return true;
  } catch {
    return false;
  }
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function inspectJsonMcpConfig(
  filePath: string,
  bridgePath: string
): { exists: boolean; matches: boolean } {
  if (!fs.existsSync(filePath)) {
    return { exists: false, matches: false };
  }
  try {
    const errors: jsonc.ParseError[] = [];
    const parsed = jsonc.parse(fs.readFileSync(filePath, 'utf8'), errors, {
      allowTrailingComma: true,
    }) as {
      mcpServers?: Record<string, { command?: string; args?: string[]; url?: string }>;
    } | undefined;
    const entry = parsed?.mcpServers?.['vs-agent'];
    if (!entry) {
      return { exists: false, matches: false };
    }
    const matches =
      entry.command === 'node' &&
      Array.isArray(entry.args) &&
      entry.args.length === 1 &&
      normalizeForCompare(entry.args[0]) === normalizeForCompare(bridgePath);
    return { exists: true, matches };
  } catch {
    return { exists: false, matches: false };
  }
}

function upsertJsonMcpConfig(
  filePath: string,
  bridgePath: string
): 'configured' | 'updated' | 'already-configured' {
  const status = inspectJsonMcpConfig(filePath, bridgePath);
  if (status.exists && status.matches) {
    return 'already-configured';
  }

  const raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const baseText = raw.trim() ? raw : '{}\n';

  // Validate parseability before modifying
  const parseErrors: jsonc.ParseError[] = [];
  const parsed = jsonc.parse(baseText, parseErrors, { allowTrailingComma: true });
  if (parseErrors.length > 0 || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON/JSONC in ${filePath}`);
  }

  const edits = jsonc.modify(
    baseText,
    ['mcpServers', 'vs-agent'],
    {
      command: 'node',
      args: [bridgePath],
    },
    {
      formattingOptions: {
        tabSize: 2,
        insertSpaces: true,
        eol: '\n',
      },
    }
  );

  let nextText = jsonc.applyEdits(baseText, edits);
  if (!nextText.endsWith('\n')) {
    nextText += '\n';
  }

  writeFileAtomic(filePath, nextText);

  return status.exists ? 'updated' : 'configured';
}

const CODEX_SECTION_REGEX =
  /(^|\r?\n)\[mcp_servers\.(?:"vs-agent"|vs-agent)\]\r?\n[\s\S]*?(?=\r?\n\[|$)/;

function inspectCodexConfig(
  filePath: string,
  bridgePath: string
): { exists: boolean; matches: boolean } {
  if (!fs.existsSync(filePath)) {
    return { exists: false, matches: false };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const match = raw.match(CODEX_SECTION_REGEX);
    if (!match) {
      return { exists: false, matches: false };
    }
    const section = match[0];
    const expectedArg = JSON.stringify(bridgePath);
    const matches =
      section.includes('command = "node"') &&
      section.toLowerCase().includes(expectedArg.toLowerCase());
    return { exists: true, matches };
  } catch {
    return { exists: false, matches: false };
  }
}

function upsertCodexConfig(
  filePath: string,
  bridgePath: string
): 'configured' | 'updated' | 'already-configured' {
  const status = inspectCodexConfig(filePath, bridgePath);
  if (status.exists && status.matches) {
    return 'already-configured';
  }

  const block = [
    '[mcp_servers.vs-agent]',
    'command = "node"',
    `args = [${JSON.stringify(bridgePath)}]`,
  ].join('\n');

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';

  let nextContent: string;
  if (status.exists) {
    nextContent = existing.replace(CODEX_SECTION_REGEX, (_full, leadingNl: string) => {
      return `${leadingNl}${block}`;
    });
    if (!nextContent.endsWith('\n')) {
      nextContent += '\n';
    }
  } else {
    const trimmed = existing.trimEnd();
    nextContent = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  }

  writeFileAtomic(filePath, nextContent);
  return status.exists ? 'updated' : 'configured';
}

async function inspectClaudeConfig(
  bridgePath: string
): Promise<{ exists: boolean; matches: boolean }> {
  try {
    const { stdout } = await runCli('claude', ['mcp', 'get', 'vs-agent'], 6000);
    const normBridge = normalizeForCompare(bridgePath);
    const matches = stdout.toLowerCase().includes(normBridge.toLowerCase());
    return { exists: true, matches };
  } catch {
    return { exists: false, matches: false };
  }
}

async function configureClaude(
  bridgePath: string
): Promise<'configured' | 'updated' | 'already-configured'> {
  const status = await inspectClaudeConfig(bridgePath);
  if (status.exists && status.matches) {
    return 'already-configured';
  }

  if (status.exists) {
    try {
      await runCli('claude', ['mcp', 'remove', '--scope', 'user', 'vs-agent']);
    } catch {
      // Fallback if it was registered in default/local scope
      try {
        await runCli('claude', ['mcp', 'remove', 'vs-agent']);
      } catch {
        // Proceed to add anyway
      }
    }
  }

  const escapedPath = process.platform === 'win32' ? `"${bridgePath}"` : bridgePath;
  await runCli('claude', ['mcp', 'add', '--scope', 'user', 'vs-agent', '--', 'node', escapedPath]);

  return status.exists ? 'updated' : 'configured';
}

export async function detectInstalledAgents(bridgePath: string): Promise<DetectedAgent[]> {
  const home = os.homedir();
  const detected: DetectedAgent[] = [];

  const [hasClaude, hasCodexCli, hasGeminiCli] = await Promise.all([
    isCommandAvailable('claude'),
    isCommandAvailable('codex'),
    isCommandAvailable('gemini'),
  ]);

  if (hasClaude) {
    const claudeStatus = await inspectClaudeConfig(bridgePath);
    detected.push({
      id: 'claude',
      label: 'Claude Code (CLI & VS Code Extension)',
      detail: claudeStatus.exists
        ? claudeStatus.matches
          ? 'Already configured with stable bridge'
          : 'Configured with a different path/URL (will update)'
        : 'Not registered yet',
      alreadyConfigured: claudeStatus.exists && claudeStatus.matches,
      hasDifferentConfig: claudeStatus.exists && !claudeStatus.matches,
    });
  }

  const antigravityConfigPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const hasAntigravity =
    fs.existsSync(path.join(home, '.gemini', 'antigravity')) ||
    fs.existsSync(path.join(home, '.gemini', 'config'));
  if (hasAntigravity) {
    const agStatus = inspectJsonMcpConfig(antigravityConfigPath, bridgePath);
    detected.push({
      id: 'antigravity',
      label: 'Antigravity (~/.gemini/config/mcp_config.json)',
      detail: agStatus.exists
        ? agStatus.matches
          ? 'Already configured with stable bridge'
          : 'Configured with a different path/URL (will update)'
        : 'Not registered yet',
      alreadyConfigured: agStatus.exists && agStatus.matches,
      hasDifferentConfig: agStatus.exists && !agStatus.matches,
    });
  }

  const codexDir = path.join(home, '.codex');
  const codexConfigPath = path.join(codexDir, 'config.toml');
  if (hasCodexCli || fs.existsSync(codexDir)) {
    const codexStatus = inspectCodexConfig(codexConfigPath, bridgePath);
    detected.push({
      id: 'codex',
      label: 'Codex (~/.codex/config.toml)',
      detail: codexStatus.exists
        ? codexStatus.matches
          ? 'Already configured with stable bridge'
          : 'Configured with a different path/URL (will update)'
        : 'Not registered yet',
      alreadyConfigured: codexStatus.exists && codexStatus.matches,
      hasDifferentConfig: codexStatus.exists && !codexStatus.matches,
    });
  }

  const geminiSettingsPath = path.join(home, '.gemini', 'settings.json');
  if (hasGeminiCli || fs.existsSync(geminiSettingsPath)) {
    const gStatus = inspectJsonMcpConfig(geminiSettingsPath, bridgePath);
    detected.push({
      id: 'gemini-cli',
      label: 'Gemini CLI (~/.gemini/settings.json)',
      detail: gStatus.exists
        ? gStatus.matches
          ? 'Already configured with stable bridge'
          : 'Configured with a different path/URL (will update)'
        : 'Not registered yet',
      alreadyConfigured: gStatus.exists && gStatus.matches,
      hasDifferentConfig: gStatus.exists && !gStatus.matches,
    });
  }

  return detected;
}

export async function runConfigureAgentsFlow(bridgePath: string): Promise<void> {
  const [hasNode, detected] = await Promise.all([
    isCommandAvailable('node', '-v'),
    detectInstalledAgents(bridgePath),
  ]);

  if (detected.length === 0) {
    void vscode.window.showInformationMessage(
      `VS Agent: No supported agents (Claude Code, Antigravity, Codex, Gemini CLI) were detected automatically. Use "VS Agent: Copy MCP Client Config" to register ${bridgePath} manually.`
    );
    return;
  }

  const items = detected.map((agent) => ({
    label: agent.label,
    description: agent.alreadyConfigured ? '$(check) Registered' : undefined,
    detail: agent.detail,
    picked: !agent.alreadyConfigured || agent.hasDifferentConfig,
    agent,
  }));

  const selected = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: 'VS Agent: Configure Agents',
    placeHolder: 'Select the AI agents where you want to register VS Agent (user scope)',
  });

  if (!selected || selected.length === 0) {
    return;
  }

  const home = os.homedir();
  const outcomes: ConfigureOutcome[] = [];

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'VS Agent: Configuring selected agents...',
    },
    async () => {
      for (const pick of selected) {
        const { agent } = pick;
        try {
          let result: 'configured' | 'updated' | 'already-configured';
          if (agent.id === 'claude') {
            result = await configureClaude(bridgePath);
          } else if (agent.id === 'antigravity') {
            result = upsertJsonMcpConfig(
              path.join(home, '.gemini', 'config', 'mcp_config.json'),
              bridgePath
            );
          } else if (agent.id === 'codex') {
            result = upsertCodexConfig(path.join(home, '.codex', 'config.toml'), bridgePath);
          } else {
            result = upsertJsonMcpConfig(
              path.join(home, '.gemini', 'settings.json'),
              bridgePath
            );
          }

          outcomes.push({
            label: agent.label,
            status: result,
            message:
              result === 'already-configured'
                ? 'already configured'
                : result === 'updated'
                ? 'updated'
                : 'registered',
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const manualHint =
            agent.id === 'claude'
              ? `Manual command: claude mcp add --scope user vs-agent -- node "${bridgePath}"`
              : `Bridge path: ${bridgePath}`;
          outcomes.push({
            label: agent.label,
            status: 'error',
            message: `${msg} (${manualHint})`,
          });
        }
      }
    }
  );

  const summaryParts = outcomes.map((o) => `${o.label.split(' ')[0]}: ${o.message}`);
  const nodeWarning = hasNode
    ? ''
    : ' Warning: "node" was not found on PATH — Node.js is required for the stdio bridge.';

  const hasErrors = outcomes.some((o) => o.status === 'error');
  if (hasErrors) {
    void vscode.window.showWarningMessage(
      `VS Agent configure finished with errors — ${summaryParts.join(' | ')}.${nodeWarning}`
    );
  } else {
    void vscode.window.showInformationMessage(
      `VS Agent configured — ${summaryParts.join(' | ')}.${nodeWarning}`
    );
  }
}
