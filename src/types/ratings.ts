export interface DishRatingInput {
  menuItemId: string;
  rating: number;
  comment?: string;
}

export interface DishRatingSummary {
  average: number;
  count: number;
}

export type DishRatingsMap = Record<string, DishRatingSummary>;

/**
 * Owner-facing per-dish aggregate. Average and count only: raw comments,
 * trends, and star distributions are intentionally not exposed.
 */
export interface DishRatingBreakdownRow {
  menuItemId: string;
  menuItemName: string | null;
  average: number;
  count: number;
}
