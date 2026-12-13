import type { CatalogItem, Item, Kind, Save } from "./types";

export const catalog: CatalogItem[] = [
  { kind: "table", name: "Oak dining table", price: 250, icon: "🟫", description: "Seats two guests", unlockLevel: 1 },
  { kind: "chair", name: "Dining chair", price: 90, icon: "🪑", description: "A comfortable seat", unlockLevel: 1 },
  { kind: "counter", name: "Service counter", price: 500, icon: "🍽️", description: "The heart of your restaurant", unlockLevel: 1 },
  { kind: "plant", name: "Potted plant", price: 120, icon: "🪴", description: "A little greenery", unlockLevel: 2 },
  { kind: "decor", name: "Wall decoration", price: 180, icon: "🖼️", description: "Make the room feel alive", unlockLevel: 3 },
];

export const initialItems: Item[] = [
  { id: 1, kind: "counter", x: 5, y: 1 },
  { id: 2, kind: "table", x: 2, y: 3 },
  { id: 3, kind: "chair", x: 1, y: 3 },
  { id: 4, kind: "chair", x: 3, y: 3 },
  { id: 5, kind: "table", x: 6, y: 4 },
  { id: 6, kind: "chair", x: 5, y: 4 },
  { id: 7, kind: "chair", x: 7, y: 4 },
  { id: 8, kind: "plant", x: 0, y: 0 },
];

export const itemEmoji: Record<Kind, string> = {
  table: "🟫", chair: "🪑", counter: "🍽️", plant: "🪴", decor: "🖼️",
};

export const guestNames = ["Mia", "Oliver", "Sofia", "Noah", "Liam", "Ava", "Lucas", "Isabella", "Ethan", "Amelia"];
export const dishes = ["Garden salad", "Tomato pasta", "Grilled sandwich", "Berry pancakes", "Cheese omelette", "Berry tart"];

// Restaurant coin earnings for each completed dish, before staff and service bonuses.
export const dishSalePrices: Record<string, number> = {
  "Garden salad": 100,
  "Tomato pasta": 140,
  "Grilled sandwich": 130,
  "Berry pancakes": 170,
  "Cheese omelette": 180,
  "Berry tart": 200,
};

export const dishUnlockLevels: Record<string, number> = {
  "Garden salad": 1,
  "Tomato pasta": 1,
  "Grilled sandwich": 2,
  "Berry pancakes": 3,
  "Cheese omelette": 4,
  "Berry tart": 5,
};

export const createInitialSave = (): Save => ({
  items: initialItems.map(item => ({ ...item })),
  coins: 2500,
  staff: { chefs: 1, waiters: 0 },
  kitchenLevel: 0,
  roomTier: 0,
  theme: "classic",
  ownedThemes: ["classic"],
  menu: [...dishes],
  ingredients: { lettuce: 10, tomato: 10, flour: 12, cheese: 8, berries: 8 },
  visitors: 0,
  served: 0,
  ratingPoints: 0,
  serviceStreak: 0,
  bestServiceStreak: 0,
  level: 1,
  nextId: 9,
  restaurantName: "The Cozy Corner",
  dailyRewardDate: "",
  dailyRewardStreak: 0,
  claimedMissionIds: [],
  claimedAchievementIds: [],
});

export const recipeIngredients: Record<string, Record<string, number>> = {
  "Garden salad": { lettuce: 1, tomato: 1 },
  "Tomato pasta": { tomato: 2, flour: 1 },
  "Grilled sandwich": { flour: 2, cheese: 1 },
  "Berry pancakes": { flour: 2, berries: 2 },
  "Cheese omelette": { cheese: 2, lettuce: 1 },
  "Berry tart": { flour: 2, berries: 2 },
};
export const ingredientCatalog = [
  { id: "lettuce", name: "Lettuce", icon: "🥬", price: 12 },
  { id: "tomato", name: "Tomato", icon: "🍅", price: 10 },
  { id: "flour", name: "Flour", icon: "🌾", price: 8 },
  { id: "cheese", name: "Cheese", icon: "🧀", price: 16 },
  { id: "berries", name: "Berries", icon: "🫐", price: 14 },
];
