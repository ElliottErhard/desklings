import { DailyState, SolvePayload, SolveResult, Target } from '../shared/api';
import { clueFor, dailyTrio, dayKey, speciesById } from '../shared/daily';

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

// `done` maps speciesId -> moves for `doneDay` only; it resets each new day.
type LocalSave = { lastCommonDay: string; streak: number; collection: string[]; doneDay: string; done: Record<string, number> };

function load(): LocalSave {
  try {
    const raw = localStorage.getItem('desklings');
    if (raw) return JSON.parse(raw) as LocalSave;
  } catch {
    /* ignore */
  }
  return { lastCommonDay: '', streak: 0, collection: [], doneDay: '', done: {} };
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

// Today's done map, cleared if the stored one is from a previous day.
function doneToday(s: LocalSave, day: string): Record<string, number> {
  return s.doneDay === day ? s.done : {};
}

function localState(): DailyState {
  const day = dayKey();
  const s = load();
  const done = doneToday(s, day);
  const targets: Target[] = dailyTrio(day).map((sp) => ({
    speciesId: sp.id,
    rarity: sp.rarity,
    clue: clueFor(sp),
    done: sp.id in done,
    moves: sp.id in done ? done[sp.id]! : null,
  }));
  const common = targets[0]!;
  return {
    day,
    targets,
    streak: s.streak,
    collection: s.collection,
    commonBeatPct: common.done && common.moves !== null ? beatFromMoves(common.moves) : null,
    commonPlayedCount: 1,
  };
}

function localSolve(p: SolvePayload): SolveResult {
  const day = dayKey();
  const s = load();
  const sp = speciesById(p.speciesId);
  if (s.doneDay !== day) {
    s.doneDay = day;
    s.done = {};
  }
  if (p.speciesId in s.done) {
    return { rarity: sp.rarity, streak: s.streak, collection: s.collection, beatPct: sp.rarity === 'Common' ? beatFromMoves(s.done[p.speciesId]!) : 0, avgMoves: 6, playedCount: 1, alreadyDone: true };
  }
  s.done[p.speciesId] = p.moves;
  if (!s.collection.includes(p.speciesId)) s.collection.push(p.speciesId);
  // Streak advances on the Common catch (the daily anchor).
  if (sp.rarity === 'Common') {
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    s.streak = s.lastCommonDay === yesterday ? s.streak + 1 : 1;
    s.lastCommonDay = day;
  }
  save(s);
  return { rarity: sp.rarity, streak: s.streak, collection: s.collection, beatPct: sp.rarity === 'Common' ? beatFromMoves(p.moves) : 0, avgMoves: 6, playedCount: 1, alreadyDone: false };
}
