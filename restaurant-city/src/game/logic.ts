import type { Guest, Item, Kind } from "./types";

export const ROOM_SIZES = [{ width: 10, height: 8 }, { width: 12, height: 8 }, { width: 12, height: 10 }];
export const getRoomSize = (tier = 0) => ROOM_SIZES[Math.max(0, Math.min(ROOM_SIZES.length - 1, tier))];
export const getSeatCount = (items: Item[]) => getAvailableSeats(items).length;

export const isTileOccupied = (items: Item[], x: number, y: number, exceptId?: number) =>
  items.some(item => item.id !== exceptId && item.x === x && item.y === y);

export function findFirstEmptyTile(items: Item[], roomTier = 0) {
  const { width, height } = getRoomSize(roomTier);
  for (let index = 0; index < width * height; index++) {
    const x = index % width;
    const y = Math.floor(index / width);
    if (!isTileOccupied(items, x, y)) return { x, y };
  }
  return null;
}

export const canPlaceItem = (items: Item[], x: number, y: number, exceptId?: number, roomTier = 0) => {
  const { width, height } = getRoomSize(roomTier);
  return Number.isInteger(x) && Number.isInteger(y) &&
  x >= 0 && x < width && y >= 0 && y < height &&
  !isTileOccupied(items, x, y, exceptId);
}

export function moveItem(items: Item[], itemId: number, x: number, y: number, roomTier = 0) {
  if (!canPlaceItem(items, x, y, itemId, roomTier)) return items;
  return items.map(item => item.id === itemId ? { ...item, x, y } : item);
}

export function addItem(items: Item[], id: number, kind: Kind, spot: { x: number; y: number }, roomTier = 0): Item[] {
  if (!canPlaceItem(items, spot.x, spot.y, undefined, roomTier)) return items;
  return [...items, { id, kind, ...spot }];
}

export const tickCooking = (guests: Guest[]) =>
  guests.map(guest => ({ ...guest, cookingSeconds: Math.max(0, guest.cookingSeconds - 1) }));

// Guests only lose patience after their food is ready.
export const expireGuests = (guests: Guest[], amount = 2) =>
  guests.map(guest => guest.cookingSeconds > 0
    ? guest
    : { ...guest, patience: guest.patience - amount }
  ).filter(guest => guest.patience > 0);

export const nextLevelForServed = (served: number) => Math.floor(served / 10) + 1;

export type Seat = { x: number; y: number };

// A chair is usable only when it is directly beside a dining table.
export function getAvailableSeats(items: Item[]): Seat[] {
  const tables = items.filter(item => item.kind === "table");
  return items
    .filter(item => item.kind === "chair")
    .filter(chair => tables.some(table =>
      Math.abs(table.x - chair.x) + Math.abs(table.y - chair.y) === 1
    ))
    .map(chair => ({ x: chair.x, y: chair.y }));
}

export function findOpenSeat(items: Item[], guests: Guest[]): Seat | null {
  const occupied = new Set(guests.map(guest => guest.seatX + "," + guest.seatY));
  return getAvailableSeats(items).find(seat => !occupied.has(seat.x + "," + seat.y)) ?? null;
}
