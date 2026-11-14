/** Independent of database migrations and native API versions. */
export const BUSINESS_CONTRACT_VERSION = '1.2.0';
export const LIGHTING_SCHEMA_VERSION = 2;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
/** Opaque identifiers, never a filesystem path, URL or embedded credential. */
export type BusinessId = string;
/** Canonical UTC, YYYY-MM-DDTHH:mm:ss[.SSS]Z; validated at service boundaries. */
export type UTCDateTime = string;
export interface PageDTO<T> { items: readonly T[]; nextCursor?: string }
