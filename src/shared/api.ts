// Contracts for the daily-game endpoints.

import type { Rarity } from './daily';

// One of the day's three targets (Common / Rare / Legendary).
export type Target = {
  speciesId: string;
  rarity: Rarity;
  clue: string;
  // `done` = settled for today, either way. `failed` = settled by ESCAPING, not by
  // being caught: the Rare and the Legendary get ONE attempt a day, so wrecking the
  // desk on one costs you it until tomorrow. The Common is never marked failed — it
  // carries the streak, and a streak must not die to a physics accident.
  done: boolean;
  failed: boolean;
  moves: number | null;
};

export type DailyState = {
  day: string;
  targets: Target[];
  streak: number;
  collection: string[];
  // Percentile + field size for the Common hunt (the shared leaderboard).
  commonBeatPct: number | null;
  commonPlayedCount: number;
};

export type SolvePayload = {
  moves: number;
  timeMs: number;
  speciesId: string;
  // false = the hunt was LOST (the desk got wrecked). Only ever sent for a Rare or a
  // Legendary, which are one-shot-a-day. A lost hunt settles the day for that species
  // but adds nothing: no Dex entry, no streak, no leaderboard time.
  caught: boolean;
};

export type SolveResult = {
  rarity: Rarity;
  streak: number;
  collection: string[];
  // Community stats are only meaningful for the Common hunt; 0 otherwise.
  // The day is ranked on TIME, never on moves — see the zAdd in server/routes/api.ts.
  beatPct: number;
  avgMs: number;
  playedCount: number;
  alreadyDone: boolean;
};
