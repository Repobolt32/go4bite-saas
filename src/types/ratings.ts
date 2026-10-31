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

export interface DishRatingRecent {
  rating: number;
  comment: string | null;
  created_at: string;
}

export interface DishRatingBreakdownRow {
  menuItemId: string;
  menuItemName: string | null;
  average: number;
  count: number;
  recent: DishRatingRecent[];
}
