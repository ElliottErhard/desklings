import { Hono } from 'hono';
import { context, redis } from '@devvit/web/server';
import type { DailyState, SolvePayload, SolveResult, Target } from '../../shared/api';
import { clueFor, dailyTrio, dayKey, speciesById } from '../../shared/daily';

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

// The day's sorted set is scored on TIME (ascending), so rank 0 is the fastest
// hunter and you have beaten everyone ranked below you.
function pctBeaten(rank: number, count: number): number {
  if (count <= 1) return 100;
  return Math.round(((count - 1 - rank) / (count - 1)) * 100);
}

type StreakSave = { lastDay: string; count: number };
// `failed` is optional so records written before one-shot rare hunts existed still parse.
type DoneSave = { moves: number; timeMs: number; failed?: boolean };

// Today's field, for the Common hunt only (the one shared, ranked hunt).
// MUST be read after the zAdd, or the player is missing from their own field.
async function community(
  day: string,
  u: string,
  isCommon: boolean
): Promise<{ beatPct: number; avgMs: number; playedCount: number }> {
  if (!isCommon) return { beatPct: 0, avgMs: 0, playedCount: 0 };
  const count = await redis.zCard(`day:${day}`);
  if (count === 0) return { beatPct: 0, avgMs: 0, playedCount: 0 };
  const [rank, sum] = await Promise.all([redis.zRank(`day:${day}`, u), redis.get(`sum:${day}`)]);
  return {
    beatPct: pctBeaten(rank ?? 0, count),
    avgMs: Math.round(Number(sum ?? '0') / count),
    playedCount: count,
  };
}

api.get('/daily-state', async (c) => {
  const day = dayKey();
  const trio = dailyTrio(day);
  const u = uid();

  const [streak, collection, playedCount] = await Promise.all([
    getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 }),
    getJson<string[]>(`dex:${u}`, []),
    redis.zCard(`day:${day}`),
  ]);

  // Per-species done records for today.
  const dones = await Promise.all(trio.map((sp) => getJson<DoneSave | null>(`done:${u}:${day}:${sp.id}`, null)));
  const targets: Target[] = trio.map((sp, i) => ({
    speciesId: sp.id,
    rarity: sp.rarity,
    clue: clueFor(sp),
    done: dones[i] !== null,
    failed: dones[i]?.failed === true,
    moves: dones[i] ? dones[i]!.moves : null,
  }));

  let commonBeatPct: number | null = null;
  if (dones[0]) {
    const rank = await redis.zRank(`day:${day}`, u);
    commonBeatPct = pctBeaten(rank ?? 0, playedCount);
  }

  const body: DailyState = {
    day,
    targets,
    streak: streak.count,
    collection,
    commonBeatPct,
    commonPlayedCount: playedCount,
  };
  return c.json(body);
});

api.post('/solve', async (c) => {
  const day = dayKey();
  const u = uid();
  const payload = (await c.req.json()) as SolvePayload;
  const sp = speciesById(payload.speciesId);
  const isCommon = sp.rarity === 'Common';

  const doneKey = `done:${u}:${day}:${sp.id}`;
  const existing = await getJson<DoneSave | null>(doneKey, null);
  const collection = await getJson<string[]>(`dex:${u}`, []);
  const streak = await getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 });

  if (existing) {
    const already: SolveResult = {
      rarity: sp.rarity,
      streak: streak.count,
      collection,
      ...(await community(day, u, isCommon)),
      alreadyDone: true,
    };
    return c.json(already);
  }

  // Settle this species for the day — caught or escaped.
  const caught = payload.caught !== false;
  await redis.set(doneKey, JSON.stringify({ moves: payload.moves, timeMs: payload.timeMs, failed: !caught }));

  // A LOST hunt settles the day and credits nothing: no Dex entry, no streak, no time
  // on the board. Returning early here is what makes a one-shot Rare actually cost
  // something — if it fell through, escaping would still fill your index.
  if (!caught) {
    const lost: SolveResult = {
      rarity: sp.rarity,
      streak: streak.count,
      collection,
      ...(await community(day, u, false)),
      alreadyDone: false,
    };
    return c.json(lost);
  }

  if (!collection.includes(sp.id)) {
    collection.push(sp.id);
    await redis.set(`dex:${u}`, JSON.stringify(collection));
  }

  let nextStreak = streak.count;
  if (isCommon) {
    // The day is ranked on TIME. It used to be ranked on `score: payload.moves` —
    // i.e. the winner was whoever touched the desk LEAST, the exact opposite of
    // what a rummaging game should reward. Never score this on moves again.
    // `sum:` accumulates times so we can show the field's average.
    await redis.zAdd(`day:${day}`, { score: payload.timeMs, member: u });
    await redis.incrBy(`sum:${day}`, payload.timeMs);

    const yesterday = dayKey(new Date(Date.now() - 86400000));
    nextStreak = streak.lastDay === yesterday ? streak.count + 1 : 1;
    await redis.set(`streak:${u}`, JSON.stringify({ lastDay: day, count: nextStreak }));
  }

  const result: SolveResult = {
    rarity: sp.rarity,
    streak: nextStreak,
    collection,
    // Read after the zAdd above, so this hunter is counted in their own field.
    ...(await community(day, u, isCommon)),
    alreadyDone: false,
  };
  return c.json(result);
});
