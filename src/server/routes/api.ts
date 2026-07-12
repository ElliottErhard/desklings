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

function beatPct(rank: number, count: number): number {
  if (count <= 1) return 100;
  return Math.round(((count - 1 - rank) / (count - 1)) * 100);
}

type StreakSave = { lastDay: string; count: number };
type DoneSave = { moves: number; timeMs: number };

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
    moves: dones[i] ? dones[i]!.moves : null,
  }));

  let commonBeatPct: number | null = null;
  if (dones[0]) {
    const rank = await redis.zRank(`day:${day}`, u);
    commonBeatPct = beatPct(rank ?? 0, playedCount);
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
    const count = await redis.zCard(`day:${day}`);
    const rank = isCommon ? ((await redis.zRank(`day:${day}`, u)) ?? 0) : 0;
    const sum = Number((await redis.get(`sum:${day}`)) ?? '0');
    const already: SolveResult = {
      rarity: sp.rarity,
      streak: streak.count,
      collection,
      beatPct: isCommon ? beatPct(rank, count) : 0,
      avgMoves: count > 0 ? Math.round(sum / count) : payload.moves,
      playedCount: count,
      alreadyDone: true,
    };
    return c.json(already);
  }

  // Record this species' completion for the day.
  await redis.set(doneKey, JSON.stringify({ moves: payload.moves, timeMs: payload.timeMs }));
  if (!collection.includes(sp.id)) {
    collection.push(sp.id);
    await redis.set(`dex:${u}`, JSON.stringify(collection));
  }

  let nextStreak = streak.count;
  const beat = 0;
  const avg = payload.moves;
  const count = await redis.zCard(`day:${day}`);
  if (isCommon) {
    // NO LEADERBOARD in this iteration (deliberate). We used to rank the day on
    // `score: payload.moves` — i.e. the winner was whoever touched the desk
    // LEAST, which is the exact opposite of what a rummaging game should reward.
    // The Common hunt still drives the streak. The `day:*` sorted set is simply
    // no longer written; the read paths above tolerate it being empty, so
    // ranking can be switched back on later by restoring the zAdd.
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    nextStreak = streak.lastDay === yesterday ? streak.count + 1 : 1;
    await redis.set(`streak:${u}`, JSON.stringify({ lastDay: day, count: nextStreak }));
  }

  const result: SolveResult = {
    rarity: sp.rarity,
    streak: nextStreak,
    collection,
    beatPct: beat,
    avgMoves: avg,
    playedCount: count,
    alreadyDone: false,
  };
  return c.json(result);
});
