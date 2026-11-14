import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../core/models/common';
import { BusinessError } from '../../core/models/errors';
import { requireInput, validateId, validateUTC } from '../../core/models/validation';
export function pageInput(scope: string, cursor?: string, size = DEFAULT_PAGE_SIZE) {
  requireInput(Number.isInteger(size) && size > 0 && size <= MAX_PAGE_SIZE, 'pageSize');
  let after: readonly [string, string] | undefined;
  if (cursor !== undefined) {
    let value: unknown;
    try { value = JSON.parse(decodeURIComponent(cursor)); } catch { throw new BusinessError('INVALID_INPUT', 'Invalid cursor.'); }
    requireInput(value !== null && typeof value === 'object' && 'scope' in value && value.scope === scope &&
      'v' in value && value.v === 1 && 'after' in value && Array.isArray(value.after) && value.after.length === 2, 'cursor');
    validateUTC(value.after[0]); validateId(value.after[1]);
    after = [new Date(value.after[0]).toISOString(), value.after[1]];
  }
  return { size, after };
}
export function pageOutput<T>(rows: T[], size: number, scope: string, key: (value: T) => readonly [string, string]) {
  const items = rows.slice(0, size);
  return { items, ...(rows.length > size ? {
    nextCursor: encodeURIComponent(JSON.stringify({ v: 1, scope, after: key(items[items.length - 1]) })),
  } : {}) };
}
