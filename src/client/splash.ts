import { context, requestExpandedMode } from '@devvit/web/client';

// No type casts (AGENTS.md) — narrow with instanceof instead. The template shipped
// `as HTMLButtonElement`, which asserts rather than checks: if the id ever changed, it
// would throw at the click handler instead of failing here, where it's obvious.
const startButton = document.getElementById('start-button');
const subtitle = document.getElementById('subtitle');

if (startButton instanceof HTMLButtonElement) {
  startButton.addEventListener('click', (e) => {
    requestExpandedMode(e, 'game');
  });
}

// The copy used to say something was hiding IN the desk. Nothing has hidden *in* the desk
// since the drawers were removed (2026-07-11) — the critters hide ON it, behind the
// clutter, which is the entire game. A pitch that describes a mechanic you don't have is
// worse than a generic one.
function init(): void {
  const name = context.username;
  if (!name || !(subtitle instanceof HTMLParagraphElement)) return;
  subtitle.textContent = `Three critters are hiding on your desk today, ${name}. Read the clue, dig through the clutter, and catch them.`;
}

init();
