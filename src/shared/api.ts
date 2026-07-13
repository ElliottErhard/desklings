// Contracts for the daily-game endpoints.

import type { Rarity } from './daily';

// One of the day's three targets (Common / Rare / Legendary).
export type Target = {
  speciesId: string;
  rarity: Rarity;
  clue: string;
  done: boolean;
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
