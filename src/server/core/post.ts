import { reddit } from '@devvit/web/server';

// The title dates the post but NEVER names the trio — the species are the thing you're
// hunting, and putting them in a title that shows up in the feed spoils the whole day
// for anyone who reads the subreddit before they play.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const createPost = async () => {
  const weekday = WEEKDAYS[new Date().getUTCDay()] ?? 'Today';
  return await reddit.submitCustomPost({
    title: `Desklings — ${weekday}'s desk: three critters are hiding`,
  });
};
