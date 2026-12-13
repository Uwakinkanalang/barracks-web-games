import type { Guest } from "./types";

export type GuestReward = {
  total: number;
  serviceTip: number;
  comboBonus: number;
  rushBonus: number;
  specialBonus: number;
  nextStreak: number;
};

export function calculateGuestReward(
  guest: Pick<Guest, "patience" | "order" | "vip" | "customerType">,
  options: {
    dishPrice: number;
    waiters: number;
    currentStreak: number;
    rushHour: boolean;
    dailySpecialDish: string;
  }
): GuestReward {
  const serviceTip = guest.patience >= 80 ? 75 : guest.patience >= 40 ? 30 : 0;
  const nextStreak = guest.patience >= 80 ? options.currentStreak + 1 : 0;
  const comboBonus = Math.min(250, nextStreak * 25);
  const rushBonus = options.rushHour ? 50 : 0;
  const specialBonus = guest.order === options.dailySpecialDish ? 75 : 0;
  const customerBonus = guest.vip ? 250 : guest.customerType === "foodie" ? 100 : 0;
  return {
    total: options.dishPrice + options.waiters * 40 + customerBonus + serviceTip + comboBonus + rushBonus + specialBonus,
    serviceTip,
    comboBonus,
    rushBonus,
    specialBonus,
    nextStreak
  };
}
