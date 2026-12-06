import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export function getStableBridgePath(): string {
  return path.join(os.homedir(), '.vs-agent', 'bin', 'stdio-bridge.js');
}

/**
 * Copies the bundled dist/stdio-bridge.js to ~/.vs-agent/bin/stdio-bridge.js
 * atomically if missing or changed, so agent configs never break across extension updates.
 */
export function ensureStableBridgeInstalled(extensionPath: string): string {
  const sourcePath = path.join(extensionPath, 'dist', 'stdio-bridge.js');
  const targetPath = getStableBridgePath();

  if (!fs.existsSync(sourcePath)) {
    return targetPath;
  }

  const sourceBytes = fs.readFileSync(sourcePath);

  if (fs.existsSync(targetPath)) {
    try {
      const existingBytes = fs.readFileSync(targetPath);
      if (existingBytes.length === sourceBytes.length && existingBytes.equals(sourceBytes)) {
        return targetPath;
      }
    } catch {
      // Proceed to overwrite if unreadable
    }
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, sourceBytes);
  fs.renameSync(tmpPath, targetPath);

  return targetPath;
}
