/**
 * Consistent server-side pagination parser & slice helper.
 */

export interface PaginationParams {
  readonly limit: number;
  readonly offset: number;
}

export interface PaginationMetadata {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
  readonly has_more: boolean;
  readonly next_offset: number | null;
}

export function parsePaginationParams(
  urlObj: URL,
  defaults?: { defaultLimit?: number; maxLimit?: number },
): PaginationParams {
  const defaultLimit = defaults?.defaultLimit ?? 50;
  const maxLimit = defaults?.maxLimit ?? 200;

  const rawLimit = urlObj.searchParams.get("limit");
  const rawOffset = urlObj.searchParams.get("offset");

  const parsedLimit = rawLimit !== null ? Number.parseInt(rawLimit, 10) : defaultLimit;
  const parsedOffset = rawOffset !== null ? Number.parseInt(rawOffset, 10) : 0;

  const limit = Number.isFinite(parsedLimit)
    ? Math.min(maxLimit, Math.max(1, parsedLimit))
    : defaultLimit;
  const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

  return { limit, offset };
}

export function paginateArray<T>(
  items: readonly T[],
  params: PaginationParams,
): { items: T[]; pagination: PaginationMetadata } {
  const total = items.length;
  const sliced = items.slice(params.offset, params.offset + params.limit);
  const nextPos = params.offset + sliced.length;
  const hasMore = nextPos < total;
  return {
    items: sliced,
    pagination: {
      limit: params.limit,
      offset: params.offset,
      total,
      has_more: hasMore,
      next_offset: hasMore ? nextPos : null,
    },
  };
}
