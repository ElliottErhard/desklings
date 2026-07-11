// Contracts for the daily-game endpoints.

export type DailyState = {
  day: string;
  speciesId: string;
  clue: string;
  streak: number;
  collection: string[];
  todayDone: boolean;
  todayMoves: number | null;
  todayBeatPct: number | null;
  playedCount: number;
};

export type SolvePayload = {
  moves: number;
  timeMs: number;
  speciesId: string;
};

export type SolveResult = {
  streak: number;
  collection: string[];
  beatPct: number;
  avgMoves: number;
  playedCount: number;
  alreadyDone: boolean;
};
