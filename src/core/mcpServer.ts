import * as http from 'http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { VS_AGENT_INSTRUCTIONS } from './instructions.js';
import { ToolRegistry } from './registry.js';
import { getPrimaryWorkspaceRoot } from './workspaceUtils.js';

export class EmbeddedMcpServer {
  private server: http.Server | undefined;
  private activePort: number | undefined;
  private startPromise: Promise<number> | undefined;

  constructor(
    private readonly registry: ToolRegistry,
    private readonly version: string
  ) {}

  public get port(): number | undefined {
    return this.activePort;
  }

  public get url(): string | undefined {
    return this.activePort ? `http://127.0.0.1:${this.activePort}/mcp` : undefined;
  }

  public get isRunning(): boolean {
    return this.server !== undefined && this.activePort !== undefined;
  }

  public async start(preferredPort: number): Promise<number> {
    if (this.server && this.activePort) {
      return this.activePort;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this.doStart(preferredPort).finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async doStart(preferredPort: number): Promise<number> {
    const httpServer = http.createServer(async (req, res) => {
      await this.handleHttpRequest(req, res);
    });

    const boundPort = await new Promise<number>((resolve, reject) => {
      let triedFallback = false;

      const onStartupError = (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && !triedFallback) {
          triedFallback = true;
          httpServer.listen(0, '127.0.0.1');
        } else {
          httpServer.off('error', onStartupError);
          reject(err);
        }
      };

      httpServer.on('error', onStartupError);
      httpServer.once('listening', () => {
        httpServer.off('error', onStartupError);
        httpServer.on('error', (err) => {
          console.error('[vs-agent] HTTP server error:', err);
        });
        const addr = httpServer.address();
        if (addr && typeof addr === 'object') {
          resolve(addr.port);
        } else {
          resolve(preferredPort);
        }
      });

      httpServer.listen(preferredPort, '127.0.0.1');
    });

    this.server = httpServer;
    this.activePort = boundPort;
    return boundPort;
  }

  public async stop(): Promise<void> {
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = undefined;
    this.activePort = undefined;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private isAllowedRequest(req: http.IncomingMessage): boolean {
    // Reject any browser cross-origin request (MCP native clients & bridge never send Origin)
    if (req.headers.origin !== undefined) {
      return false;
    }

    // Strict Host header validation to prevent DNS rebinding
    const host = req.headers.host?.toLowerCase();
    if (!host || !this.activePort) {
      return false;
    }

    const allowedHosts = new Set([
      `127.0.0.1:${this.activePort}`,
      `localhost:${this.activePort}`,
    ]);
    return allowedHosts.has(host);
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (!this.isAllowedRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Forbidden: invalid Origin or Host header.' },
          id: null,
        })
      );
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          name: 'vs-agent',
          version: this.version,
          port: this.activePort,
          workspace: getPrimaryWorkspaceRoot() ?? null,
          tools: this.registry.listToolNames(),
        })
      );
      return;
    }

    if (reqUrl.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found. Use /mcp or /health.' }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method not allowed. Use POST /mcp.' },
          id: null,
        })
      );
      return;
    }

    try {
      const body = await this.readJsonBody(req);
      const mcpServer = new McpServer(
        {
          name: 'vs-agent',
          version: this.version,
        },
        {
          instructions: VS_AGENT_INSTRUCTIONS,
        }
      );
      this.registry.bindToMcpServer(mcpServer);

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void mcpServer.close();
      });

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message },
            id: null,
          })
        );
      }
    }
  }

  private readJsonBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve(undefined);
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(new Error(`Invalid JSON body: ${String(err)}`));
        }
      });
      req.on('error', reject);
    });
  }
}
