import {existsSync, lstatSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export const LOCK_FILE = '.relight-data.lock';
export const INCOMPLETE_FILE = '.relight-incomplete';

/** Cooperating API/maintenance processes share one exclusive lock. Never steals a stale lock. */
export function acquireDataDirectory(root: string): () => void {
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) {
    throw new Error('Data root must be a regular directory.');
  }
  if (existsSync(join(root, INCOMPLETE_FILE))) {
    throw new Error('Data directory is incomplete. Verify or restore to a new directory.');
  }
  const path = join(root, LOCK_FILE);
  const owner = JSON.stringify({pid: process.pid, owner: randomUUID(), startedAt: new Date().toISOString()});
  let fd: number;
  try { fd = openSync(path, 'wx', 0o600); }
  catch { throw new Error('Data directory is locked. Stop the API/maintenance process first; do not remove a live lock.'); }
  try { writeFileSync(fd, owner); }
  finally { closeSync(fd); }
  let released = false;
  return () => {
    if (released) return;
    if (!existsSync(path) || lstatSync(path).isSymbolicLink() || readFileSync(path, 'utf8') !== owner) {
      throw new Error('Data lock ownership changed; manual inspection required.');
    }
    unlinkSync(path);
    released = true;
  };
}
