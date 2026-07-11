import { Hono } from 'hono';
import { context, redis } from '@devvit/web/server';
import type { DailyState, SolvePayload, SolveResult } from '../../shared/api';
import { clueFor, dailySpecies, dayKey } from '../../shared/daily';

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
  const sp = dailySpecies(day);
  const u = uid();

  const [streak, collection, done, playedCount] = await Promise.all([
    getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 }),
    getJson<string[]>(`dex:${u}`, []),
    getJson<DoneSave | null>(`done:${u}:${day}`, null),
    redis.zCard(`day:${day}`),
  ]);

  let todayBeatPct: number | null = null;
  if (done) {
    const rank = await redis.zRank(`day:${day}`, u);
    todayBeatPct = beatPct(rank ?? 0, playedCount);
  }

  const body: DailyState = {
    day,
    speciesId: sp.id,
    clue: clueFor(sp),
    streak: streak.count,
    collection,
    todayDone: done !== null,
    todayMoves: done ? done.moves : null,
    todayBeatPct,
    playedCount,
  };
  return c.json(body);
});

api.post('/solve', async (c) => {
  const day = dayKey();
  const u = uid();
  const payload = (await c.req.json()) as SolvePayload;
  const sp = dailySpecies(day);
  // Trust the client for the day's species (single-player, no stakes).
  const speciesId = sp.id === payload.speciesId ? payload.speciesId : sp.id;

  const existing = await getJson<DoneSave | null>(`done:${u}:${day}`, null);
  const collection = await getJson<string[]>(`dex:${u}`, []);

  if (existing) {
    const count = await redis.zCard(`day:${day}`);
    const rank = await redis.zRank(`day:${day}`, u);
    const sum = Number((await redis.get(`sum:${day}`)) ?? '0');
    const streak = await getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 });
    const already: SolveResult = {
      streak: streak.count,
      collection,
      beatPct: beatPct(rank ?? 0, count),
      avgMoves: count > 0 ? Math.round(sum / count) : payload.moves,
      playedCount: count,
      alreadyDone: true,
    };
    return c.json(already);
  }

  // Record completion.
  await redis.set(`done:${u}:${day}`, JSON.stringify({ moves: payload.moves, timeMs: payload.timeMs }));
  await redis.zAdd(`day:${day}`, { member: u, score: payload.moves });
  const sum = await redis.incrBy(`sum:${day}`, payload.moves);
  const count = await redis.zCard(`day:${day}`);
  const rank = await redis.zRank(`day:${day}`, u);

  // Update streak.
  const streak = await getJson<StreakSave>(`streak:${u}`, { lastDay: '', count: 0 });
  const yesterday = dayKey(new Date(Date.now() - 86400000));
  const nextCount = streak.lastDay === yesterday ? streak.count + 1 : 1;
  await redis.set(`streak:${u}`, JSON.stringify({ lastDay: day, count: nextCount }));

  // Update collection.
  if (!collection.includes(speciesId)) {
    collection.push(speciesId);
    await redis.set(`dex:${u}`, JSON.stringify(collection));
  }

  const result: SolveResult = {
    streak: nextCount,
    collection,
    beatPct: beatPct(rank ?? 0, count),
    avgMoves: count > 0 ? Math.round(sum / count) : payload.moves,
    playedCount: count,
    alreadyDone: false,
  };
  return c.json(result);
});
