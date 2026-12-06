import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface SessionRecord {
  pid: number;
  port: number;
  url: string;
  workspaces: string[];
  startedAt: number;
}

export function getSessionsDir(): string {
  return path.join(os.homedir(), '.vs-agent', 'sessions');
}

function writeFileAtomic(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export class SessionRegistry {
  private sessionFilePath: string | undefined;

  public register(port: number, workspaces: string[]): void {
    this.unregister();

    const dir = getSessionsDir();
    fs.mkdirSync(dir, { recursive: true });

    const record: SessionRecord = {
      pid: process.pid,
      port,
      url: `http://127.0.0.1:${port}/mcp`,
      workspaces,
      startedAt: Date.now(),
    };

    const filePath = path.join(dir, `${process.pid}-${port}.json`);
    writeFileAtomic(filePath, JSON.stringify(record, null, 2));
    this.sessionFilePath = filePath;
  }

  public updateWorkspaces(port: number, workspaces: string[]): void {
    if (!this.sessionFilePath) {
      this.register(port, workspaces);
      return;
    }
    const record: SessionRecord = {
      pid: process.pid,
      port,
      url: `http://127.0.0.1:${port}/mcp`,
      workspaces,
      startedAt: Date.now(),
    };
    try {
      writeFileAtomic(this.sessionFilePath, JSON.stringify(record, null, 2));
    } catch {
      this.register(port, workspaces);
    }
  }

  public unregister(): void {
    if (!this.sessionFilePath) {
      return;
    }
    try {
      if (fs.existsSync(this.sessionFilePath)) {
        fs.unlinkSync(this.sessionFilePath);
      }
    } catch {
      // Ignore cleanup errors on shutdown
    } finally {
      this.sessionFilePath = undefined;
    }
  }
}
