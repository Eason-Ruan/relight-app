export type BusinessErrorCode =
  | 'INVALID_INPUT' | 'UNSUPPORTED_SCHEMA_VERSION' | 'NOT_FOUND'
  | 'WORKSPACE_MISMATCH' | 'HEAD_CONFLICT' | 'ASSET_UNAVAILABLE'
  | 'MAP_NOT_READY' | 'STALE_SNAPSHOT' | 'NATIVE_CAPTURE_FAILED'
  | 'UNSUPPORTED_CAPABILITY' | 'NOT_IMPLEMENTED' | 'STORAGE_FAILURE'
  | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NETWORK_FAILURE' | 'SESSION_CHANGED' | 'PROTOCOL_ERROR' | 'REMOTE_CONFLICT' | 'RATE_LIMITED';
export interface BusinessErrorDTO {
  code: BusinessErrorCode;
  message: string;
  /** Safe diagnostics only: IDs/field names; never credentials or local paths. */
  details?: Readonly<Record<string, unknown>>;
}
export class BusinessError extends Error {
  readonly name = 'BusinessError';
  constructor(readonly code: BusinessErrorCode, message: string, readonly details?: Readonly<Record<string, unknown>>) {
    super(message);
  }
  toDTO(): BusinessErrorDTO {
    return { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}
export function isBusinessError(error: unknown, code?: BusinessErrorCode): error is BusinessError {
  return error instanceof BusinessError && (code === undefined || error.code === code);
}
