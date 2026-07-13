import { Hono } from 'hono';
import { context, redis } from '@devvit/web/server';
import type { DailyState, SolvePayload, SolveResult, Target } from '../../shared/api';
import { dailyClues, dailyTrio, dayKey, speciesById } from '../../shared/daily';

export const api = new Hono();

function uid(): string {
  return context.userId ?? 'anon';
}

async function getJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await redis.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// EVERY species has its own board now, so a Rare or Legendary catch gets a real
// standing too (the streak moved off the Common, and so did the bragging).
const boardKey = (day: string, id: string): string => `day:${day}:${id}`;
const sumKey = (day: string, id: string): string => `sum:${day}:${id}`;

// The board is scored on TIME (ascending), so rank 0 is the fastest hunter and you have
// beaten everyone ranked below you.
//
// It returns null, not 100, for a field of one. There is nobody to beat when you are the
// only hunter, and "faster than 100% of hunters" in that situation is a lie the UI would
// have printed straight to the player's face. The caller shows "first hunter" instead.
function pctBeaten(rank: number, count: number): number | null {
  if (count <= 1) return null;
  return Math.round(((count - 1 - rank) / (count - 1)) * 100);
}

type StreakSave = { lastDay: string; count: number };
// `failed` is optional so records written before one-shot rare hunts existed still parse.
type DoneSave = { moves: number; timeMs: number; failed?: boolean };

// Today's field for ONE species. The board only ever contains CATCHES (a lost hunt
// returns before the zAdd), so `caughtCount` is exactly what the UI claims it is:
// the number of hunters who caught this species today. Never "everyone who tried".
//
// MUST be read after the zAdd on the solve path, or the hunter is missing from their
// own field and the percentile is computed against a stranger's board.
async function standing(day: string, u: string, speciesId: string): Promise<{ beatPct: number | null; avgMs: number; caughtCount: number }> {
  const count = await redis.zCard(boardKey(day, speciesId));
  if (count === 0) return { beatPct: null, avgMs: 0, caughtCount: 0 };
  const [rank, sum] = await Promise.all([redis.zRank(boardKey(day, speciesId), u), redis.get(sumKey(day, speciesId))]);
  return {
    // rank is null when this user is not ON the board (they haven't caught it) — no rank.
    beatPct: rank === null || rank === undefined ? null : pctBeaten(rank, count),
    avgMs: Math.round(Number(sum ?? '0') / count),
    caughtCount: count,
  };
}

api.get('/daily-state', async (c) => {
  const day = dayKey();
  const trio = dailyTrio(day);
  const clues = dailyClues(day);
  const u = uid();

  const [streak, collection] = await Promise.all([
    getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 }),
    getJson<string[]>(`dex:${u}`, []),
  ]);

  // Per-species done records + boards for today.
  const dones = await Promise.all(trio.map((sp) => getJson<DoneSave | null>(`done:${u}:${day}:${sp.id}`, null)));
  const standings = await Promise.all(trio.map((sp) => standing(day, u, sp.id)));

  const targets: Target[] = trio.map((sp, i) => ({
    speciesId: sp.id,
    rarity: sp.rarity,
    clue: clues[i] ?? '',
    done: dones[i] !== null,
    failed: dones[i]?.failed === true,
    moves: dones[i] ? dones[i]!.moves : null,
    beatPct: standings[i]!.beatPct,
    caughtCount: standings[i]!.caughtCount,
  }));

  const body: DailyState = { day, targets, streak: streak.count, collection };
  return c.json(body);
});

api.post('/solve', async (c) => {
  const day = dayKey();
  const u = uid();
  const payload = (await c.req.json()) as SolvePayload;
  const sp = speciesById(payload.speciesId);

  // A time that isn't a plausible hunt doesn't go on a board. This is a sanity floor,
  // not anti-cheat — but a board that can be topped with timeMs: 0 makes the whole
  // percentile worthless, and the percentile is the feature.
  const timeMs = Math.min(Math.max(Math.round(payload.timeMs), 1000), 3_600_000);

  const doneKey = `done:${u}:${day}:${sp.id}`;
  const existing = await getJson<DoneSave | null>(doneKey, null);
  const collection = await getJson<string[]>(`dex:${u}`, []);
  const streak = await getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 });

  if (existing) {
    const already: SolveResult = {
      rarity: sp.rarity,
      streak: streak.count,
      streakAdvanced: false,
      collection,
      ...(await standing(day, u, sp.id)),
      alreadyDone: true,
    };
    return c.json(already);
  }

  // Settle this species for the day — caught or escaped.
  const caught = payload.caught !== false;
  await redis.set(doneKey, JSON.stringify({ moves: payload.moves, timeMs, failed: !caught }));

  // A LOST hunt settles the day and credits nothing: no Dex entry, no streak, no time on
  // the board. Returning early here is what makes a one-shot Rare actually cost something
  // — if it fell through, escaping would still fill your index. It is also what keeps the
  // board honest: it holds catches only.
  if (!caught) {
    const lost: SolveResult = {
      rarity: sp.rarity,
      streak: streak.count,
      streakAdvanced: false,
      collection,
      ...(await standing(day, u, sp.id)),
      alreadyDone: false,
    };
    return c.json(lost);
  }

  if (!collection.includes(sp.id)) {
    collection.push(sp.id);
    await redis.set(`dex:${u}`, JSON.stringify(collection));
  }

  // The day is ranked on TIME, per species. It was once ranked on `score: payload.moves`
  // — i.e. the winner was whoever touched the desk LEAST, the exact opposite of what a
  // rummaging game should reward. Never score this on moves again.
  await redis.zAdd(boardKey(day, sp.id), { score: timeMs, member: u });
  await redis.incrBy(sumKey(day, sp.id), timeMs);

  // The streak advances on the FIRST catch of any species today — not just the Common,
  // and not once per catch. `lastDay` is the guard: three catches in a day still only
  // ever move it by one, and an escape (which returned above) never moves it at all.
  let nextStreak = streak.count;
  let streakAdvanced = false;
  if (streak.lastDay !== day) {
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    nextStreak = streak.lastDay === yesterday ? streak.count + 1 : 1;
    streakAdvanced = true;
    await redis.set(`streak:${u}`, JSON.stringify({ lastDay: day, count: nextStreak }));
  }

  const result: SolveResult = {
    rarity: sp.rarity,
    streak: nextStreak,
    streakAdvanced,
    collection,
    // Read after the zAdd above, so this hunter is counted in their own field.
    ...(await standing(day, u, sp.id)),
    alreadyDone: false,
  };
  return c.json(result);
});
