import { Errors } from './errors';

/** Validates a BIGINT identifier coming from a route parameter or query string. */
export function parseIdParam(value: string | undefined, field: string): string {
  if (!value || !/^\d{1,19}$/.test(value)) {
    throw Errors.validation([{ path: field, message: `Invalid ${field}` }]);
  }
  return value;
}

/** Optional keyset-pagination cursor (an id); returns null when absent. */
export function parseOptionalCursor(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  return parseIdParam(value, 'cursor');
}

/** Optional forward-catchup anchor (strictly newer id > sinceId); returns null when absent. */
export function parseOptionalSinceId(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  return parseIdParam(value, 'sinceId');
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Builds a keyset page from rows fetched with LIMIT (limit + 1). */
export function buildPage<R, T>(rows: R[], limit: number, cursorOf: (row: R) => string, map: (row: R) => T): Page<T> {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  return {
    items: slice.map(map),
    nextCursor: hasMore && slice.length > 0 ? cursorOf(slice[slice.length - 1]) : null,
    hasMore,
  };
}
