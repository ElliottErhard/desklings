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
  // is the retryable anchor.
  done: boolean;
  failed: boolean;
  moves: number | null;
  // Your standing on THIS species' board, if you caught it today. Every species has its
  // own board now (see server/routes/api.ts), so a Rare catch gets a real readout too.
  // null = you haven't caught it, or the field is too small to rank against.
  beatPct: number | null;
  // How many hunters have CAUGHT this species today. That is the honest denominator —
  // the board only contains catches, so it is never "everyone who tried".
  caughtCount: number;
};

export type DailyState = {
  day: string;
  targets: Target[];
  streak: number;
  collection: string[];
};

export type SolvePayload = {
  moves: number;
  timeMs: number;
  speciesId: string;
  // false = the hunt was LOST. Only ever sent for a Rare or a Legendary, which are
  // one-shot-a-day. A lost hunt settles the day for that species but adds nothing: no
  // Dex entry, no streak, no board time.
  caught: boolean;
};

export type SolveResult = {
  rarity: Rarity;
  streak: number;
  // True only when THIS catch advanced the streak. The streak now moves on the first
  // catch of any species that day, so catches two and three must not claim credit.
  streakAdvanced: boolean;
  collection: string[];
  // Your standing on this species' board. `caughtCount` is the number of hunters who
  // CAUGHT it today — the field is catches, not attempts, and the UI says so.
  // beatPct is null when there is nobody to be ranked against.
  beatPct: number | null;
  avgMs: number;
  caughtCount: number;
  alreadyDone: boolean;
};
