import { DailyState, SolvePayload, SolveResult, Target } from '../shared/api';
import { dailyClues, dailyTrio, dayKey, speciesById } from '../shared/daily';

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
// settled for the day, but credited nothing.
//
// `lastDay` is the day the streak last advanced. It used to be `lastCommonDay` (the
// streak only moved on the Common); saves written then are still read, so an existing
// streak survives the change instead of silently resetting to zero.
type LocalSave = {
  lastDay: string;
  lastCommonDay?: string;
  streak: number;
  collection: string[];
  doneDay: string;
  done: Record<string, number>;
  failed?: string[];
};

function load(): LocalSave {
  try {
    const raw = localStorage.getItem('desklings');
    if (raw) {
      const s = JSON.parse(raw) as LocalSave;
      if (!s.lastDay && s.lastCommonDay) s.lastDay = s.lastCommonDay;
      return s;
    }
  } catch {
    /* ignore */
  }
  return { lastDay: '', streak: 0, collection: [], doneDay: '', done: {}, failed: [] };
}

function save(s: LocalSave): void {
  try {
    localStorage.setItem('desklings', JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// An offline preview has no field to rank against, so it reports none: a caught count of
// 1 (just you) and NO percentile. The UI shows the "first hunter today" line for that.
//
// Don't fake a percentile here. An older version of this derived one from MOVES, which
// invented a number out of nothing and printed it as a fact about other people.
const SOLO = { beatPct: null, avgMs: 0, caughtCount: 1 };

// Today's done map, cleared if the stored one is from a previous day.
function doneToday(s: LocalSave, day: string): Record<string, number> {
  return s.doneDay === day ? s.done : {};
}

function localState(): DailyState {
  const day = dayKey();
  const s = load();
  const done = doneToday(s, day);
  const failed = s.doneDay === day ? (s.failed ?? []) : [];
  const clues = dailyClues(day);
  const targets: Target[] = dailyTrio(day).map((sp, i) => {
    const caught = sp.id in done && !failed.includes(sp.id);
    return {
      speciesId: sp.id,
      rarity: sp.rarity,
      clue: clues[i] ?? '',
      done: sp.id in done,
      failed: failed.includes(sp.id),
      moves: sp.id in done ? done[sp.id]! : null,
      beatPct: null, // no field offline — never invent one
      caughtCount: caught ? 1 : 0,
    };
  });
  return { day, targets, streak: s.streak, collection: s.collection };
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
    return { rarity: sp.rarity, streak: s.streak, streakAdvanced: false, collection: s.collection, ...SOLO, alreadyDone: true };
  }
  s.done[p.speciesId] = p.moves;

  // A lost hunt settles the day and credits nothing — no Dex entry, no streak. Mirrors
  // the server; if this fell through, escaping would still fill your index offline.
  if (p.caught === false) {
    s.failed.push(p.speciesId);
    save(s);
    return { rarity: sp.rarity, streak: s.streak, streakAdvanced: false, collection: s.collection, ...SOLO, alreadyDone: false };
  }

  if (!s.collection.includes(p.speciesId)) s.collection.push(p.speciesId);

  // The streak advances on the first catch of ANY species today — mirrors the server.
  // Guarded on `lastDay`, so catching all three still only moves it by one.
  let streakAdvanced = false;
  if (s.lastDay !== day) {
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    s.streak = s.lastDay === yesterday ? s.streak + 1 : 1;
    s.lastDay = day;
    streakAdvanced = true;
  }
  save(s);
  return { rarity: sp.rarity, streak: s.streak, streakAdvanced, collection: s.collection, ...SOLO, alreadyDone: false };
}
