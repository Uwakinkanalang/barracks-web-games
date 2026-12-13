export type Kind = "table" | "chair" | "counter" | "plant" | "decor";

export type Item = { id: number; kind: Kind; x: number; y: number };
export type CustomerType = "regular" | "family" | "foodie" | "vip";
export type Guest = { id: number; name: string; patience: number; order: string; seatX: number; seatY: number; cookingSeconds: number; cookDuration: number; vip: boolean; customerType: CustomerType };
export type Staff = { chefs: number; waiters: number };
export type Save = {
  staff: Staff;
  kitchenLevel: number;
  roomTier: number;
  theme: string;
  ownedThemes: string[];
  menu: string[];
  ingredients: Record<string, number>;
  items: Item[];
  coins: number;
  visitors: number;
  served: number;
  ratingPoints: number;
  serviceStreak: number;
  bestServiceStreak: number;
  level: number;
  nextId: number;
  restaurantName: string;
  dailyRewardDate: string;
  dailyRewardStreak: number;
  claimedMissionIds: string[];
  claimedAchievementIds: string[];
};
export type CatalogItem = {
  kind: Kind;
  name: string;
  price: number;
  icon: string;
  description: string;
  unlockLevel: number;
};
