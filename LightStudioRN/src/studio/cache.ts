import { Directory, Paths } from 'expo-file-system';

/** 只统计并清理缓存目录；项目素材在 document/RelightAssets，不会被这里影响。 */
export function readCacheBytes(): number {
  try {
    return new Directory(Paths.cache).size ?? 0;
  } catch {
    return 0;
  }
}

export function clearCache(): number {
  const before = readCacheBytes();
  try {
    const cache = new Directory(Paths.cache);
    for (const item of cache.list()) {
      try {
        item.delete();
      } catch {
        // 单个条目被占用时跳过，不影响其他缓存清理。
      }
    }
  } catch {
    return 0;
  }
  return Math.max(0, before - readCacheBytes());
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
