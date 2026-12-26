import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

// The text shown to users and stored for an error: never the "Error: " prefix String() would add.
export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function isEnoent(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}

// Rethrows anything but a missing file.
export function ignoreEnoent(cause: unknown): void {
  if (!isEnoent(cause)) throw cause;
}

export function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    ignoreEnoent(error);
  }
}

export function writeAtomic(filePath: string, content: string, mode: number): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, content, { mode });
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Temp file never created or already moved.
    }
    throw error;
  }
}

export function readExistingText(filePath: string): { text: string | null; mode: number } {
  try {
    const text = readFileSync(filePath, 'utf8');
    const mode = statSync(filePath).mode & 0o777;
    return { text, mode: mode === 0 ? 0o600 : mode };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, mode: 0o600 };
    throw error;
  }
}
