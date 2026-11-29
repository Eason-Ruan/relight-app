import {validateLibrarySnapshot} from '../src/features/cloud/library';
import {DatabaseSync, backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {acquireDataDirectory, INCOMPLETE_FILE} from './DataDirectoryLock';

interface FileEntry {path: string; byteSize: number; sha256: string}
interface Manifest {
  format: 'relight-cloud-backup'; version: 1; databaseSchemaVersion: number;
  createdAt: string; files: FileEntry[];
}
export interface DataReport {databaseSchemaVersion: number; readyAssets: number; objectFiles: number}

function requireValue(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function regularFile(path: string): void {
  requireValue(existsSync(path) && lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), 'Missing or unsafe data file.');
}
function regularDirectory(path: string): void {
  requireValue(existsSync(path) && lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink(), 'Missing or unsafe data directory.');
}
function hashFile(path: string): Omit<FileEntry, 'path'> {
  regularFile(path);
  const fd = openSync(path, 'r'), buffer = Buffer.alloc(65536), hash = createHash('sha256');
  let byteSize = 0;
  try {
    for (;;) { const count = readSync(fd, buffer, 0, buffer.length, null); if (!count) break;
      byteSize += count; hash.update(buffer.subarray(0, count)); }
  } finally { closeSync(fd); }
  return {byteSize, sha256: hash.digest('hex')};
}
const safeObjectKey = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
function objectFiles(root: string): string[] {
  const folder = join(root, 'objects'); regularDirectory(folder);
  return readdirSync(folder).sort().map(name => {
    // Pending uploads are excluded from backups; verification still refuses links/directories.
    regularFile(join(folder, name));
    requireValue(safeObjectKey(name) || /^[a-zA-Z0-9_-]+\.pending$/.test(name), 'Unexpected object filename.');
    return name;
  });
}
function schemaVersion(db: DatabaseSync): number {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  requireValue((version >= 1 && version <= 7), 'Unsupported cloud schema; use the matching application version.');
  return version;
}

/** Called only under an offline data lock, or on a new, verified backup/restore directory. */
function inspectData(root: string): DataReport {
  regularFile(join(root, 'cloud.sqlite'));
  const files = objectFiles(root), db = new DatabaseSync(join(root, 'cloud.sqlite'), {readOnly: true});
  try {
    const version = schemaVersion(db);
    const integrity = db.prepare('PRAGMA integrity_check').all();
    requireValue(integrity.length === 1 && integrity[0].integrity_check === 'ok', 'SQLite integrity check failed.');
    requireValue(db.prepare('PRAGMA foreign_key_check').all().length === 0, 'SQLite foreign key check failed.');
    if(version>=2)for(const row of db.prepare('SELECT user_id,fingerprint,document_json FROM library_backups').all()){
      const document=JSON.parse(String(row.document_json));validateLibrarySnapshot(document);
      requireValue(document.workspaceId==='account-'+row.user_id,'Library backup workspace mismatch.');
      requireValue(createHash('sha256').update(String(row.document_json)).digest('hex')===row.fingerprint,'Library backup integrity failure.');
    }
    const assets = db.prepare('SELECT metadata_json, object_key FROM assets WHERE ready=1').all();
    for (const asset of assets) {
      requireValue(safeObjectKey(asset.object_key), 'Unsafe object key in database.');
      const metadata = JSON.parse(String(asset.metadata_json)) as {byteSize?: number; sha256?: string};
      requireValue(Number.isSafeInteger(metadata.byteSize) && metadata.byteSize! >= 0 &&
        typeof metadata.sha256 === 'string' && /^[a-f0-9]{64}$/.test(metadata.sha256), 'Invalid asset integrity metadata.');
      const actual = hashFile(join(root, 'objects', asset.object_key));
      requireValue(actual.byteSize === metadata.byteSize && actual.sha256 === metadata.sha256, 'Ready asset is missing or corrupt.');
    }
    return {databaseSchemaVersion: version, readyAssets: assets.length, objectFiles: files.filter(f => !f.endsWith('.pending')).length};
  } finally { db.close(); }
}

function canonical(path: string): string {
  const absolute = resolve(path);
  const resolved = existsSync(absolute) ? realpathSync(absolute) : join(realpathSync(dirname(absolute)), absolute.slice(dirname(absolute).length + 1));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function outsideEachOther(source: string, destination: string): void {
  const from = canonical(source), to = canonical(destination);
  const contains = (a: string, b: string) => a === b || b.startsWith(a.endsWith(sep) ? a : a + sep);
  requireValue(!contains(from, to) && !contains(to, from), 'Source and destination must be separate, non-nested directories.');
}
function createDestination(source: string, destination: string): string {
  outsideEachOther(source, destination);
  const path = resolve(destination);
  regularDirectory(dirname(path));
  // Exclusive creation refuses existing files, directories and links. No overwrite/force option.
  mkdirSync(path, {mode: 0o700});
  writeFileSync(join(path, INCOMPLETE_FILE), 'Do not start API here until maintenance finishes.\n', {flag: 'wx', mode: 0o600});
  mkdirSync(join(path, 'objects'), {mode: 0o700});
  return path;
}
function offlineConfirmed(value: boolean): void {
  requireValue(value, 'Pass --offline only after stopping every writer, including older API versions.');
}

export function checkCloudData(data: string, offline = false): DataReport {
  offlineConfirmed(offline);
  const root = resolve(data); regularDirectory(root);
  const release = acquireDataDirectory(root);
  try { return inspectData(root); } finally { release(); }
}

export async function backupCloudData(data: string, destination: string, offline = false): Promise<DataReport> {
  offlineConfirmed(offline);
  const source = resolve(data); regularDirectory(source);
  // Check overlap before acquiring or creating anything in the target.
  outsideEachOther(source, destination);
  const release = acquireDataDirectory(source);
  try {
    inspectData(source);
    const target = createDestination(source, destination);
    const db = new DatabaseSync(join(source, 'cloud.sqlite'), {readOnly: true});
    try { await backup(db, join(target, 'cloud.sqlite')); } finally { db.close(); }
    // Snapshot is self-contained. Never copy a live database's main file without its WAL.
    const snapshot = new DatabaseSync(join(target, 'cloud.sqlite'));
    try { snapshot.exec('PRAGMA journal_mode=DELETE'); } finally { snapshot.close(); }
    for (const name of objectFiles(source).filter(name => !name.endsWith('.pending'))) {
      copyFileSync(join(source, 'objects', name), join(target, 'objects', name));
    }
    const report = inspectData(target);
    const paths = ['cloud.sqlite', ...objectFiles(target).map(name => 'objects/' + name)];
    const manifest: Manifest = {format: 'relight-cloud-backup', version: 1, databaseSchemaVersion: report.databaseSchemaVersion,
      createdAt: new Date().toISOString(), files: paths.map(path => ({path, ...hashFile(join(target, path))}))};
    writeFileSync(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx', mode: 0o600});
    unlinkSync(join(target, INCOMPLETE_FILE));
    verifyCloudBackup(target);
    return report;
  } finally { release(); }
}

export function verifyCloudBackup(directory: string): DataReport {
  const root = resolve(directory); regularDirectory(root);
  requireValue(!existsSync(join(root, INCOMPLETE_FILE)), 'Backup is incomplete.');
  regularFile(join(root, 'manifest.json'));
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as Manifest;
  requireValue(manifest.format === 'relight-cloud-backup' && manifest.version === 1 &&
    [1,2,3,4,5,6,7].includes(manifest.databaseSchemaVersion) && Array.isArray(manifest.files), 'Unsupported backup manifest.');
  const seen = new Set<string>();
  for (const entry of manifest.files) {
    requireValue(entry && typeof entry.path === 'string' &&
      (entry.path === 'cloud.sqlite' || /^objects\/[a-zA-Z0-9_-]{1,128}$/.test(entry.path)), 'Unsafe manifest path.');
    requireValue(!seen.has(entry.path), 'Duplicate manifest path.'); seen.add(entry.path);
    const actual = hashFile(join(root, entry.path));
    requireValue(actual.byteSize === entry.byteSize && actual.sha256 === entry.sha256, 'Backup checksum mismatch.');
  }
  const actualPaths = ['cloud.sqlite', ...objectFiles(root).map(name => 'objects/' + name)];
  requireValue(actualPaths.length === seen.size && actualPaths.every(path => seen.has(path)), 'Backup inventory mismatch.');
  const topLevel = readdirSync(root).sort();
  requireValue(topLevel.join(',') === ['cloud.sqlite', 'manifest.json', 'objects'].join(','), 'Unexpected file in backup root.');
  return inspectData(root);
}

export function restoreCloudBackup(snapshot: string, destination: string, offline = false): DataReport {
  offlineConfirmed(offline);
  const source = resolve(snapshot);
  verifyCloudBackup(source);
  const target = createDestination(source, destination);
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8')) as Manifest;
  for (const entry of manifest.files) copyFileSync(join(source, entry.path), join(target, entry.path));
  // Check copied bytes again; do not start a partially copied database after interruption.
  for (const entry of manifest.files) {
    const actual = hashFile(join(target, entry.path));
    requireValue(actual.byteSize === entry.byteSize && actual.sha256 === entry.sha256, 'Restore checksum mismatch.');
  }
  const report = inspectData(target);
  unlinkSync(join(target, INCOMPLETE_FILE));
  return report;
}

export const MAINTENANCE_USAGE = `Relight offline cloud maintenance (build first)
  pnpm server:maintenance check-data --data <existing-root> --offline
  pnpm server:maintenance backup --data <existing-root> --destination <new-folder> --offline
  pnpm server:maintenance verify --snapshot <backup-folder>
  pnpm server:maintenance restore --snapshot <backup-folder> --destination <new-folder> --offline
Stop all writers first. Destination parent must exist. Existing destinations are never overwritten.
Backups contain private data and session hashes: protect them like the source. No secrets are printed.`;

export async function runMaintenance(args: string[]): Promise<DataReport | null> {
  if (args.length === 0 || args[0] === '--help') { console.info(MAINTENANCE_USAGE); return null; }
  const command = args[0], options = new Map<string, string | boolean>();
  const allowed: Record<string, string[]> = {
    'check-data': ['--data', '--offline'], backup: ['--data', '--destination', '--offline'],
    verify: ['--snapshot'], restore: ['--snapshot', '--destination', '--offline'],
  };
  requireValue(Object.hasOwn(allowed, command), 'Unknown maintenance command; use --help.');
  for (let i = 1; i < args.length; i++) {
    const key = args[i]; requireValue(allowed[command].includes(key) && !options.has(key), 'Unknown or duplicate option.');
    if (key === '--offline') options.set(key, true);
    else { const value = args[++i]; requireValue(value && !value.startsWith('--'), 'Missing option value.'); options.set(key, value); }
  }
  const value = (key: string) => { const v = options.get(key); requireValue(typeof v === 'string', 'Missing required option.'); return v; };
  const offline = options.get('--offline') === true;
  if (command === 'check-data') return checkCloudData(value('--data'), offline);
  if (command === 'backup') return backupCloudData(value('--data'), value('--destination'), offline);
  if (command === 'verify') return verifyCloudBackup(value('--snapshot'));
  return restoreCloudBackup(value('--snapshot'), value('--destination'), offline);
}
