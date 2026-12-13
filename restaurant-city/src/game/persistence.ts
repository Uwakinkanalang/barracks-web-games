import { createInitialSave } from "./catalog";
import { getRoomSize } from "./logic";
import type { Item, Save } from "./types";

const SAVE_KEY = "restaurant-city-save-v1";
const BACKUP_FORMAT = "barracks-restaurant-city-save";
const BACKUP_VERSION = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number, minimum = 0) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(minimum, value)
    : fallback;
}

function validItem(value: unknown): value is Item {
  if (!isRecord(value)) return false;
  return Number.isInteger(value.id) && Number(value.id) > 0 &&
    ["table", "chair", "counter", "plant", "decor"].includes(String(value.kind)) &&
    Number.isInteger(value.x) && Number.isInteger(value.y) &&
    Number(value.x) >= 0 && Number(value.y) >= 0;
}

function normalizeItems(values: unknown, roomTier: number, fallback: Item[]): Item[] {
  if (!Array.isArray(values)) return fallback;
  const { width, height } = getRoomSize(roomTier);
  const usedIds = new Set<number>();
  const usedTiles = new Set<string>();
  const safe: Item[] = [];

  for (const value of values) {
    if (!validItem(value)) continue;
    const tile = value.x + "," + value.y;
    if (value.x >= width || value.y >= height || usedIds.has(value.id) || usedTiles.has(tile)) continue;
    usedIds.add(value.id);
    usedTiles.add(tile);
    safe.push({ id: value.id, kind: value.kind, x: value.x, y: value.y });
  }
  return safe;
}

function normalizeSave(parsed: Partial<Save>): Save {
  const base = createInitialSave();
  const staff: Record<string, unknown> = isRecord(parsed.staff) ? parsed.staff : {};
  const ingredients = isRecord(parsed.ingredients) ? parsed.ingredients : {};
  const roomTier = Math.min(2, Math.floor(finiteNumber(parsed.roomTier, 0)));
  const items = normalizeItems(parsed.items, roomTier, base.items);
  const highestItemId = items.reduce((highest, item) => Math.max(highest, item.id), 0);
  const safeIngredients = Object.fromEntries(
    Object.entries(base.ingredients).map(([key, fallback]) => [
      key,
      finiteNumber(ingredients[key], fallback)
    ])
  );

  return {
    ...base,
    ...parsed,
    items,
    coins: finiteNumber(parsed.coins, base.coins),
    staff: {
      chefs: Math.min(4, Math.floor(finiteNumber(staff["chefs"], base.staff.chefs))),
      waiters: Math.min(5, Math.floor(finiteNumber(staff["waiters"], base.staff.waiters)))
    },
    kitchenLevel: Math.min(3, Math.floor(finiteNumber(parsed.kitchenLevel, 0))),
    roomTier,
    theme: typeof parsed.theme === "string" ? parsed.theme : base.theme,
    ownedThemes: Array.isArray(parsed.ownedThemes)
      ? parsed.ownedThemes.filter((value): value is string => typeof value === "string")
      : base.ownedThemes,
    menu: Array.isArray(parsed.menu)
      ? parsed.menu.filter((value): value is string => typeof value === "string")
      : base.menu,
    ingredients: safeIngredients,
    visitors: Math.floor(finiteNumber(parsed.visitors, base.visitors)),
    served: Math.floor(finiteNumber(parsed.served, base.served)),
    ratingPoints: finiteNumber(parsed.ratingPoints, 0),
    serviceStreak: Math.floor(finiteNumber(parsed.serviceStreak, 0)),
    bestServiceStreak: Math.floor(finiteNumber(parsed.bestServiceStreak, 0)),
    level: Math.max(1, Math.floor(finiteNumber(parsed.level, base.level, 1))),
    nextId: Math.max(highestItemId + 1, Math.floor(finiteNumber(parsed.nextId, base.nextId, 1))),
    restaurantName: typeof parsed.restaurantName === "string"
      ? parsed.restaurantName.slice(0, 28)
      : base.restaurantName,
    dailyRewardDate: typeof parsed.dailyRewardDate === "string" ? parsed.dailyRewardDate : "",
    dailyRewardStreak: Math.floor(finiteNumber(parsed.dailyRewardStreak, 0)),
    claimedMissionIds: Array.isArray(parsed.claimedMissionIds)
      ? parsed.claimedMissionIds.filter((value): value is string => typeof value === "string")
      : [],
    claimedAchievementIds: Array.isArray(parsed.claimedAchievementIds)
      ? parsed.claimedAchievementIds.filter((value): value is string => typeof value === "string")
      : []
  };
}

export function parseSaveBackup(raw: string): Save | null {
  try {
    const backup: unknown = JSON.parse(raw);
    if (!isRecord(backup) || backup.format !== BACKUP_FORMAT ||
      backup.version !== BACKUP_VERSION || !isRecord(backup.save)) return null;
    if (!Array.isArray(backup.save.items) || typeof backup.save.coins !== "number") return null;
    return normalizeSave(backup.save as Partial<Save>);
  } catch {
    return null;
  }
}

export function createSaveBackup(save: Save): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    save
  }, null, 2);
}

export function loadSave(): Save {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && Array.isArray(parsed.items) && typeof parsed.coins === "number") {
        return normalizeSave(parsed as Partial<Save>);
      }
    }
  } catch {
    // A damaged or unavailable local save should start a fresh restaurant.
  }
  return createInitialSave();
}

export function persistSave(save: Save) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    // Storage can be disabled or full; the current session remains playable.
  }
}
