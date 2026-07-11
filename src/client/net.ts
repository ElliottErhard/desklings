import { DailyState, SolvePayload, SolveResult } from '../shared/api';
import { clueFor, dailySpecies, dayKey } from '../shared/daily';

// Talks to the Devvit server when running inside Reddit; falls back to
// localStorage so the game is fully playable in a plain local preview too.

export async function fetchState(): Promise<DailyState> {
  try {
    const res = await fetch('/api/daily-state');
    if (res.ok) return (await res.json()) as DailyState;
  } catch {
    /* offline preview */
  }
  return localState();
}

export async function submitSolve(payload: SolvePayload): Promise<SolveResult> {
  try {
    const res = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) return (await res.json()) as SolveResult;
  } catch {
    /* offline preview */
  }
  return localSolve(payload);
}

// ---- local fallback ------------------------------------------------------

type LocalSave = { lastDay: string; streak: number; collection: string[]; doneDay: string; doneMoves: number };

function load(): LocalSave {
  try {
    const raw = localStorage.getItem('desklings');
    if (raw) return JSON.parse(raw) as LocalSave;
  } catch {
    /* ignore */
  }
  return { lastDay: '', streak: 0, collection: [], doneDay: '', doneMoves: 0 };
}

function save(s: LocalSave): void {
  try {
    localStorage.setItem('desklings', JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function beatFromMoves(moves: number): number {
  return Math.max(4, Math.min(96, 100 - moves * 9));
}

function localState(): DailyState {
  const day = dayKey();
  const sp = dailySpecies(day);
  const s = load();
  const done = s.doneDay === day;
  return {
    day,
    speciesId: sp.id,
    clue: clueFor(sp),
    streak: s.streak,
    collection: s.collection,
    todayDone: done,
    todayMoves: done ? s.doneMoves : null,
    todayBeatPct: done ? beatFromMoves(s.doneMoves) : null,
    playedCount: 1,
  };
}

function localSolve(p: SolvePayload): SolveResult {
  const day = dayKey();
  const s = load();
  if (s.doneDay === day) {
    return { streak: s.streak, collection: s.collection, beatPct: beatFromMoves(s.doneMoves), avgMoves: 6, playedCount: 1, alreadyDone: true };
  }
  const yesterday = dayKey(new Date(Date.now() - 86400000));
  s.streak = s.lastDay === yesterday ? s.streak + 1 : 1;
  s.lastDay = day;
  s.doneDay = day;
  s.doneMoves = p.moves;
  if (!s.collection.includes(p.speciesId)) s.collection.push(p.speciesId);
  save(s);
  return { streak: s.streak, collection: s.collection, beatPct: beatFromMoves(p.moves), avgMoves: 6, playedCount: 1, alreadyDone: false };
}
