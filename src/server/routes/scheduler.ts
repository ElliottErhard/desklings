import { Hono } from 'hono';
import { redis } from '@devvit/web/server';
import { dayKey } from '../../shared/daily';
import { createPost } from '../core/post';

export const scheduler = new Hono();

// Fires at 00:00 UTC (the cron lives in devvit.json), which is the same instant the
// game's `dayKey()` rolls over — so a fresh post lands exactly when a fresh trio does.
//
// The post is NOT a snapshot of the day it was made. Every post, old or new, opens
// today's hunt (the game seeds off the current UTC date, not the post). That means no
// per-post state, no archive, and no stale posts sitting in the feed pointing at a day
// that's over — the post is a door, the desk behind it is always today's.
scheduler.post('/daily-post', async (c) => {
  const day = dayKey();
  const guard = `posted:${day}`;
  try {
    // A retried or double-fired task must not spam the subreddit with duplicate posts.
    if (await redis.get(guard)) {
      return c.json({ status: 'success', message: `Already posted for ${day}` }, 200);
    }
    const post = await createPost();
    await redis.set(guard, post.id);
    await redis.expire(guard, 60 * 60 * 48);
    return c.json({ status: 'success', message: `Posted ${day}: ${post.id}` }, 200);
  } catch (error) {
    console.error(`Daily post failed: ${error}`);
    return c.json({ status: 'error', message: 'Failed to create the daily post' }, 400);
  }
});
