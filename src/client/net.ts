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

// `done` maps speciesId -> moves for `doneDay` only; it resets each new day. `failed`
// lists the species that ESCAPED today (a one-shot Rare/Legendary whose hunt was lost):
// settled for the day, but credited nothing. Kept as a separate list rather than
// changing `done`'s shape, so saves written before this existed still load.
type LocalSave = {
  lastCommonDay: string;
  streak: number;
  collection: string[];
  doneDay: string;
  done: Record<string, number>;
  failed?: string[];
};

function load(): LocalSave {
  try {
    const raw = localStorage.getItem('desklings');
    if (raw) return JSON.parse(raw) as LocalSave;
  } catch {
    /* ignore */
  }
  return { lastCommonDay: '', streak: 0, collection: [], doneDay: '', done: {}, failed: [] };
}

function save(s: LocalSave): void {
  try {
    localStorage.setItem('desklings', JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// An offline preview has no field to rank against, so it reports none: playedCount
// 1 (just you) and no percentile. The UI shows the "first hunter today" line for
// that case. Don't fake a percentile here — the old fallback derived one from
// MOVES, which is exactly the scoring the game moved away from.
const SOLO = { beatPct: 0, avgMs: 0, playedCount: 1 };

// Today's done map, cleared if the stored one is from a previous day.
function doneToday(s: LocalSave, day: string): Record<string, number> {
  return s.doneDay === day ? s.done : {};
}

function localState(): DailyState {
  const day = dayKey();
  const s = load();
  const done = doneToday(s, day);
  const failed = s.doneDay === day ? (s.failed ?? []) : [];
  const targets: Target[] = dailyTrio(day).map((sp) => ({
    speciesId: sp.id,
    rarity: sp.rarity,
    clue: clueFor(sp),
    done: sp.id in done,
    failed: failed.includes(sp.id),
    moves: sp.id in done ? done[sp.id]! : null,
  }));
  return {
    day,
    targets,
    streak: s.streak,
    collection: s.collection,
    commonBeatPct: null,
    commonPlayedCount: SOLO.playedCount,
  };
}

function localSolve(p: SolvePayload): SolveResult {
  const day = dayKey();
  const s = load();
  const sp = speciesById(p.speciesId);
  if (s.doneDay !== day) {
    s.doneDay = day;
    s.done = {};
    s.failed = [];
  }
  if (!s.failed) s.failed = [];
  if (p.speciesId in s.done) {
    return { rarity: sp.rarity, streak: s.streak, collection: s.collection, ...SOLO, alreadyDone: true };
  }
  s.done[p.speciesId] = p.moves;

  // A lost hunt settles the day and credits nothing — no Dex entry, no streak. Mirrors
  // the server; if this fell through, escaping would still fill your index offline.
  if (p.caught === false) {
    s.failed.push(p.speciesId);
    save(s);
    return { rarity: sp.rarity, streak: s.streak, collection: s.collection, ...SOLO, alreadyDone: false };
  }

  if (!s.collection.includes(p.speciesId)) s.collection.push(p.speciesId);
  // Streak advances on the Common catch (the daily anchor).
  if (sp.rarity === 'Common') {
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    s.streak = s.lastCommonDay === yesterday ? s.streak + 1 : 1;
    s.lastCommonDay = day;
  }
  save(s);
  return { rarity: sp.rarity, streak: s.streak, collection: s.collection, ...SOLO, alreadyDone: false };
}
