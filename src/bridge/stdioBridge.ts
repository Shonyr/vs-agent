import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import {
  VS_AGENT_DISABLED_INSTRUCTIONS,
  VS_AGENT_INSTRUCTIONS,
} from '../core/instructions.js';

declare const __VS_AGENT_VERSION__: string;
const BRIDGE_VERSION =
  typeof __VS_AGENT_VERSION__ !== 'undefined' ? __VS_AGENT_VERSION__ : '0.0.0';
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

interface SessionRecord {
  pid: number;
  port: number;
  url: string;
  workspaces: string[];
  startedAt: number;
}

interface BridgeOptions {
  explicitUrl?: string;
  workspaceDir: string;
  sessionsDir: string;
}

type BridgeState =
  | { kind: 'FIXED'; url: string }
  | { kind: 'CONNECTED'; hostPid?: number; url: string; workspaceLabel: string }
  | { kind: 'DISABLED' };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const VS_AGENT_CONNECT_TOOL = {
  name: 'vs_agent_connect',
  description:
    'VS Code with the VS Agent extension was not detected for this project when the session started. Call this if the user says they opened VS Code, to connect and enable VS Code tools (walkthroughs, diffs, highlights).',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
};

function parseOptions(): BridgeOptions {
  const args = process.argv.slice(2);
  const urlIdx = args.indexOf('--url');
  const wsIdx = args.indexOf('--workspace');

  const explicitUrl =
    (urlIdx !== -1 && args[urlIdx + 1] ? args[urlIdx + 1] : undefined) ??
    process.env.VS_AGENT_URL;

  const workspaceDir =
    (wsIdx !== -1 && args[wsIdx + 1] ? args[wsIdx + 1] : undefined) ??
    process.env.VS_AGENT_WORKSPACE ??
    process.cwd();

  const sessionsDir =
    process.env.VS_AGENT_SESSIONS_DIR ??
    path.join(os.homedir(), '.vs-agent', 'sessions');

  return { explicitUrl, workspaceDir, sessionsDir };
}

function normalizePath(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function loadActiveSessions(sessionsDir: string): SessionRecord[] {
  if (!fs.existsSync(sessionsDir)) {
    return [];
  }

  const sessions: SessionRecord[] = [];
  let files: string[];
  try {
    files = fs.readdirSync(sessionsDir);
  } catch {
    return [];
  }

  for (const file of files) {
    if (!file.endsWith('.json')) {
      continue;
    }
    const fullPath = path.join(sessionsDir, file);
    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(raw) as SessionRecord;
      if (typeof parsed.pid !== 'number' || typeof parsed.url !== 'string') {
        continue;
      }
      if (!isProcessAlive(parsed.pid)) {
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // Ignore stale cleanup error
        }
        continue;
      }
      sessions.push(parsed);
    } catch {
      // Ignore partial or malformed session files
    }
  }
  return sessions;
}

let cachedAncestors: Set<number> | undefined;

function getAncestorPids(): Set<number> {
  if (cachedAncestors !== undefined) {
    return cachedAncestors;
  }

  const ancestors = new Set<number>();
  const parentMap = new Map<number, number>();

  try {
    if (process.platform === 'win32') {
      const output = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress',
        ],
        { timeout: 3000, encoding: 'utf8', windowsHide: true }
      ).trim();

      if (output) {
        const parsed = JSON.parse(output) as
          | Array<{ ProcessId: number; ParentProcessId: number }>
          | { ProcessId: number; ParentProcessId: number };
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (typeof item.ProcessId === 'number' && typeof item.ParentProcessId === 'number') {
            parentMap.set(item.ProcessId, item.ParentProcessId);
          }
        }
      }
    } else {
      const output = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], {
        timeout: 3000,
        encoding: 'utf8',
      });
      for (const line of output.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          const pid = Number(parts[0]);
          const ppid = Number(parts[1]);
          if (Number.isInteger(pid) && Number.isInteger(ppid)) {
            parentMap.set(pid, ppid);
          }
        }
      }
    }

    let current = process.pid;
    const visited = new Set<number>([current]);
    while (parentMap.has(current)) {
      const parent = parentMap.get(current)!;
      if (parent <= 0 || visited.has(parent)) {
        break;
      }
      ancestors.add(parent);
      visited.add(parent);
      current = parent;
    }
  } catch (err) {
    process.stderr.write(
      `[vs-agent-bridge] Could not inspect ancestor PIDs: ${
        err instanceof Error ? err.message : String(err)
      }\n`
    );
  }

  cachedAncestors = ancestors;
  return ancestors;
}

function formatWorkspaceLabel(session: SessionRecord): string {
  if (session.workspaces && session.workspaces.length > 0) {
    return session.workspaces.join(', ');
  }
  return `(no folder, pid ${session.pid})`;
}

function resolveTarget(options: BridgeOptions): BridgeState {
  // 1. Explicit override
  if (options.explicitUrl) {
    return { kind: 'FIXED', url: options.explicitUrl };
  }

  const sessions = loadActiveSessions(options.sessionsDir);
  if (sessions.length === 0) { 
    return { kind: 'DISABLED' };
  }

  // 2. VS_AGENT_HOST_PID environment variable
  const envHostPidRaw = process.env.VS_AGENT_HOST_PID;
  if (envHostPidRaw) {
    const envHostPid = Number(envHostPidRaw);
    if (Number.isInteger(envHostPid) && envHostPid > 0) {
      const match = sessions
        .filter((s) => s.pid === envHostPid)
        .sort((a, b) => b.startedAt - a.startedAt)[0];
      if (match) {
        return {
          kind: 'CONNECTED',
          hostPid: match.pid,
          url: match.url,
          workspaceLabel: formatWorkspaceLabel(match),
        };
      }
    }
  }

  // 3. Process ancestor match (computed once and cached)
  const ancestors = getAncestorPids();
  if (ancestors.size > 0) {
    const ancestorMatch = sessions
      .filter((s) => ancestors.has(s.pid))
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (ancestorMatch) {
      return {
        kind: 'CONNECTED',
        hostPid: ancestorMatch.pid,
        url: ancestorMatch.url,
        workspaceLabel: formatWorkspaceLabel(ancestorMatch),
      };
    }
  }

  // 4. Working directory match (exact or subdirectory inside workspace)
  const cwdNorm = normalizePath(options.workspaceDir);
  const sep = path.sep;
  let best: { session: SessionRecord; score: number } | undefined;

  for (const session of sessions) {
    for (const ws of session.workspaces ?? []) {
      const wsNorm = normalizePath(ws);
      if (cwdNorm === wsNorm || cwdNorm.startsWith(`${wsNorm}${sep}`)) {
        const score = wsNorm.length;
        if (
          !best ||
          score > best.score ||
          (score === best.score && session.startedAt > best.session.startedAt)
        ) {
          best = { session, score };
        }
      }
    }
  }

  if (best) {
    return {
      kind: 'CONNECTED',
      hostPid: best.session.pid,
      url: best.session.url,
      workspaceLabel: formatWorkspaceLabel(best.session),
    };
  }

  // 5. No safe match -> DISABLED
  return { kind: 'DISABLED' };
}

function resolveCurrentUrlForState(state: BridgeState, sessionsDir: string): string {
  if (state.kind === 'FIXED') {
    return state.url;
  }
  if (state.kind === 'CONNECTED') {
    if (state.hostPid !== undefined) {
      const sessions = loadActiveSessions(sessionsDir);
      const refreshed = sessions
        .filter((s) => s.pid === state.hostPid)
        .sort((a, b) => b.startedAt - a.startedAt)[0];
      if (refreshed) {
        state.url = refreshed.url;
        state.workspaceLabel = formatWorkspaceLabel(refreshed);
      }
    }
    return state.url;
  }
  throw new Error('Cannot resolve URL in DISABLED state');
}

function writeJsonRpc(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function emitToolsListChanged(): void {
  writeJsonRpc({
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
  });
}

const options = parseOptions();
let state: BridgeState = resolveTarget(options);
let watcher: fs.FSWatcher | undefined;
let debounceTimer: NodeJS.Timeout | undefined;

function stopWatcher(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  }
  if (watcher) {
    try {
      watcher.close();
    } catch {
      // Ignore close errors
    }
    watcher = undefined;
  }
}

function startWatcherIfDisabled(): void {
  if (state.kind !== 'DISABLED' || watcher) {
    return;
  }

  try {
    fs.mkdirSync(options.sessionsDir, { recursive: true });
    // Resolve native realpath on Windows to avoid libuv fs-event assertion on 8.3 short paths (e.g. JONATH~1)
    const watchDir = fs.realpathSync.native(options.sessionsDir);
    watcher = fs.watch(watchDir, () => {
      if (state.kind !== 'DISABLED') {
        stopWatcher();
        return;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        if (state.kind !== 'DISABLED') {
          return;
        }
        const next = resolveTarget(options);
        if (next.kind === 'CONNECTED') {
          state = next;
          stopWatcher();
          emitToolsListChanged();
        }
      }, 300);
    });
    watcher.on('error', (err) => {
      process.stderr.write(`[vs-agent-bridge] Session watcher error: ${err.message}\n`);
      stopWatcher();
    });
  } catch (err) {
    process.stderr.write(
      `[vs-agent-bridge] Could not watch sessions directory: ${
        err instanceof Error ? err.message : String(err)
      }\n`
    );
  }
}

startWatcherIfDisabled();

const FETCH_TIMEOUT_MS = 15_000;

async function postToServer(url: string, body: string, msg: JsonRpcMessage): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  const text = await response.text();

  if (!response.ok) {
    if (msg.id !== undefined) {
      let detail = text.trim();
      try {
        const parsedErr = JSON.parse(detail) as { error?: { message?: string } | string };
        if (typeof parsedErr.error === 'string') {
          detail = parsedErr.error;
        } else if (parsedErr.error?.message) {
          detail = parsedErr.error.message;
        }
      } catch {
        // Keep raw body text
      }
      writeJsonRpc({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32000,
          message: `VS Agent server returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        },
      });
    } else {
      process.stderr.write(
        `[vs-agent-bridge] Server returned HTTP ${response.status} for notification.\n`
      );
    }
    return;
  }

  if (!text.trim()) {
    return;
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    for (const evtLine of text.split(/\r?\n/)) {
      if (evtLine.startsWith('data:')) {
        const payload = evtLine.slice(5).trim();
        if (payload) {
          process.stdout.write(`${payload}\n`);
        }
      }
    }
  } else {
    process.stdout.write(`${text.trim()}\n`);
  }
}

function handleDisabledMessage(msg: JsonRpcMessage): void {
  const method = msg.method ?? '';

  // Notifications (no id or notifications/*) are ignored silently
  if (msg.id === undefined || method.startsWith('notifications/')) {
    return;
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof msg.params?.protocolVersion === 'string'
        ? msg.params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
    writeJsonRpc({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {
            listChanged: true,
          },
        },
        serverInfo: {
          name: 'vs-agent',
          version: BRIDGE_VERSION,
        },
        instructions: VS_AGENT_DISABLED_INSTRUCTIONS,
      },
    });
    return;
  }

  if (method === 'ping') {
    writeJsonRpc({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    writeJsonRpc({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [VS_AGENT_CONNECT_TOOL],
      },
    });
    return;
  }

  if (method === 'tools/call') {
    const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
    if (toolName === 'vs_agent_connect') {
      const next = resolveTarget(options);
      if (next.kind === 'CONNECTED') {
        state = next;
        stopWatcher();
        emitToolsListChanged();
        writeJsonRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [
              {
                type: 'text',
                text: [
                  `Connected to VS Code window for ${next.workspaceLabel}. VS Agent tools are now available (they may appear on your next turn; if not, ask the user to reconnect the MCP server).`,
                  '',
                  VS_AGENT_INSTRUCTIONS,
                ].join('\n'),
              },
            ],
          },
        });
      } else {
        const openSessions = loadActiveSessions(options.sessionsDir);
        const openWorkspaces = openSessions
          .flatMap((s) => (s.workspaces.length > 0 ? s.workspaces : [`(no folder, pid ${s.pid})`]));
        const openList = openWorkspaces.length > 0 ? openWorkspaces.join(', ') : 'none';
        writeJsonRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [
              {
                type: 'text',
                text: `No VS Code window with VS Agent is open for ${options.workspaceDir}. Open windows: ${openList}.`,
              },
            ],
          },
        });
      }
      return;
    }
  }

  writeJsonRpc({
    jsonrpc: '2.0',
    id: msg.id,
    error: {
      code: -32601,
      message: `Method not available while VS Agent is disconnected: ${method}`,
    },
  });
}

async function handleConnectedMessage(rawLine: string, msg: JsonRpcMessage): Promise<void> {
  const targetUrl = resolveCurrentUrlForState(state, options.sessionsDir);

  try {
    await postToServer(targetUrl, rawLine, msg);
    return;
  } catch (firstErr) {
    // Retry once by re-discovering target if VS Code was reopened on a new PID/port
    if (state.kind === 'CONNECTED') {
      const rediscovered = resolveTarget(options);
      if (rediscovered.kind === 'CONNECTED' && rediscovered.url !== targetUrl) {
        state = rediscovered;
        try {
          await postToServer(rediscovered.url, rawLine, msg);
          return;
        } catch {
          // Fall through to structured error
        }
      }
    }

    const message = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (msg.id !== undefined) {
      const label = state.kind === 'CONNECTED' ? state.workspaceLabel : options.workspaceDir;
      writeJsonRpc({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32000,
          message: `VS Code with VS Agent is not reachable for ${label} (${message}). Ask the user to open it or start the VS Agent server from the status bar.`,
        },
      });
    } else {
      process.stderr.write(`[vs-agent-bridge] Error forwarding notification: ${message}\n`);
    }
  }
}

async function handleLine(line: string): Promise<void> {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }

  let parsed: JsonRpcMessage;
  try {
    parsed = JSON.parse(trimmed) as JsonRpcMessage;
  } catch (err) {
    process.stderr.write(`[vs-agent-bridge] Invalid JSON from stdin: ${String(err)}\n`);
    return;
  }

  if (state.kind === 'DISABLED') {
    handleDisabledMessage(parsed);
  } else {
    await handleConnectedMessage(trimmed, parsed);
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

let queue = Promise.resolve();
rl.on('line', (line) => {
  queue = queue
    .then(() => handleLine(line))
    .catch((err) => {
      process.stderr.write(
        `[vs-agent-bridge] Unhandled error processing message: ${
          err instanceof Error ? err.message : String(err)
        }\n`
      );
    });
});

rl.on('close', () => {
  stopWatcher();
  void queue.finally(() => {
    process.exitCode = 0;
  });
});
