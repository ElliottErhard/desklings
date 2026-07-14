import { DeskGame } from './scene';
import { createUI, JournalView } from './ui';
import { fetchState, submitSolve } from './net';
import { pickRandomSpecies, randomClue, speciesById, Species } from './critters';
import { DailyState } from '../shared/api';
import { sfx } from './audio';

const BEST_KEY = 'desklings-best';
const COACH_KEY = 'desklings-coached';

type Best = { moves: number; ms: number };

// Stored as "moves|ms" so no JSON casts are needed.
function loadBest(): Best | null {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (!raw) return null;
    const parts = raw.split('|').map(Number);
    const moves = parts[0];
    const ms = parts[1];
    if (parts.length !== 2 || moves === undefined || ms === undefined || !Number.isFinite(moves) || !Number.isFinite(ms)) return null;
    return { moves, ms };
  } catch {
    return null;
  }
}

function saveBest(b: Best): void {
  try {
    localStorage.setItem(BEST_KEY, `${b.moves}|${b.ms}`);
  } catch {
    // Storage may be unavailable; the PB is a nicety.
  }
}

async function main(): Promise<void> {
  const container = document.getElementById('game-container');
  if (!container) throw new Error('Missing #game-container');

  const ui = createUI();
  // If the device can't give us a WebGL context, say so. Without this the boot screen
  // sits on "Waking the desk…" forever — a dead-looking app instead of an honest one.
  let game: DeskGame;
  try {
    game = new DeskGame(container);
  } catch (err) {
    const line = document.querySelector('#boot .boot-line');
    if (line) line.textContent = "This device couldn't start the 3D desk. A browser update usually fixes it.";
    document.querySelector('#boot .boot-bar')?.classList.add('hidden');
    throw err;
  }
  const state: DailyState = await fetchState();
  let practice = false;
  let current: Species = speciesById(state.targets[0]!.speciesId);

  game.onTick = (ms) => ui.setTimer(ms);
  game.onMoves = (n) => ui.setMoves(n);
  game.onLives = (n, max) => ui.setLives(n, max);
  // The index freezes the desk while it's open — see DeskGame.paused.
  ui.onPause = (p) => {
    game.paused = p;
  };
  game.onStatus = (m) => ui.setStatus(m);
  game.onCaught = (sp, moves, ms) => {
    void handleCaught(sp, moves, ms);
  };

  // The rules are shown ONCE, on the first launch, BEFORE the first intro — not as marks
  // floating over the desk mid-hunt. A player who has already started rummaging is not
  // reading your UI, and the marks covered the desk they were describing.
  const seenHowTo = (): boolean => {
    try {
      return localStorage.getItem(COACH_KEY) === '1';
    } catch {
      // No storage (private mode): show it. Better a repeat than a player who never
      // learns that knocking things off the desk is how you lose.
      return false;
    }
  };
  const markHowToSeen = (): void => {
    try {
      localStorage.setItem(COACH_KEY, '1');
    } catch {
      // Fine — it just shows again next time.
    }
  };

  // The clue is no longer a pure function of the species — it's picked per day and
  // deduped across the trio (see shared/daily.ts), so it travels WITH the hunt. The
  // scene needs it for the sticky note and the monitor.
  let currentClue = '';

  // Hunt one of the day's three targets.
  const onHunt = (speciesId: string) => {
    practice = false;
    current = speciesById(speciesId);
    currentClue = state.targets.find((t) => t.speciesId === speciesId)?.clue ?? '';
    ui.startHud(currentClue);
    game.start(current, currentClue);
  };
  const beginPractice = () => {
    practice = true;
    current = pickRandomSpecies();
    // A practice hunt is outside the daily, so it has nobody to share or dedupe a clue
    // with — any line from the species' region is fair.
    currentClue = randomClue(current);
    ui.startHud(currentClue);
    game.start(current, currentClue);
  };
  const backToDesk = () => ui.showIntro(state, onHunt, beginPractice);

  // Out of hearts.
  //
  // The Common is retryable forever — it carries the streak, and a streak must never
  // die to a physics accident. But the retry CARRIES THE CLOCK (game.start(sp, true)),
  // and the day is ranked on time, so wrecking the desk costs you the leaderboard
  // instead of costing you the day.
  //
  // The Rare and the Legendary are ONE SHOT. They carry no streak and no rank, so a
  // hard fail there is safe — and it's what makes catching a Legendary mean something.
  game.onLose = (sp, reason) => {
    const oneShot = !practice && sp.rarity !== 'Common';
    if (oneShot) {
      // Settle it as escaped: no Dex entry, no streak, and it can't be hunted again today.
      void submitSolve({ moves: game.movesSoFar, timeMs: game.elapsedMs, speciesId: sp.id, caught: false }).then((r) => {
        state.collection = r.collection;
        const t = state.targets.find((x) => x.speciesId === sp.id);
        if (t) {
          t.done = true;
          t.failed = true;
        }
      });
    }
    ui.showLose(
      sp,
      reason,
      oneShot
        ? null // no second chance
        : () => {
            ui.startHud(currentClue);
            game.start(sp, currentClue, !practice); // daily retry keeps the clock running
          },
      backToDesk
    );
  };

  async function handleCaught(sp: Species, moves: number, ms: number): Promise<void> {
    if (practice) {
      ui.showJournal(
        { species: sp, moves, ms, practice: true, collection: state.collection, streak: 0, streakAdvanced: false, beatPct: null, avgMs: 0, caughtCount: 0, best: null, newBest: false },
        backToDesk
      );
      return;
    }
    const prev = loadBest();
    // The PB is beaten on TIME, to match the day's ranking. It used to compare
    // moves first, which quietly told the player to stop rummaging to keep a
    // good score — the same trap the leaderboard fell into.
    const newBest = !prev || ms < prev.ms;
    if (newBest) saveBest({ moves, ms });
    const result = await submitSolve({ moves, timeMs: ms, speciesId: sp.id, caught: true });

    // Fold the result back into the shared daily state so the intro reflects it.
    state.collection = result.collection;
    state.streak = result.streak;
    const target = state.targets.find((t) => t.speciesId === sp.id);
    if (target) {
      target.done = true;
      target.moves = moves;
      // Every species has its own board now, so the intro card can show a real standing
      // for any of the three — not just the Common.
      target.beatPct = result.beatPct;
      target.caughtCount = result.caughtCount;
    }

    const view: JournalView = {
      species: sp,
      moves,
      ms,
      practice: false,
      collection: state.collection,
      streak: result.streak,
      streakAdvanced: result.streakAdvanced,
      beatPct: result.beatPct,
      avgMs: result.avgMs,
      caughtCount: result.caughtCount,
      best: newBest ? { moves, ms } : prev,
      newBest,
    };
    ui.showJournal(view, backToDesk);
  }

  ui.showIntro(state, onHunt, beginPractice);

  // Local playtesting hook: game.html?debug exposes the instances.
  if (new URLSearchParams(location.search).has('debug')) {
    Object.assign(window, { desklings: { game, ui } });
  }

  // Audio unlocks on the first gesture (autoplay policy); mute persists.
  //
  // The floating mute button is gone from the corner (it sat over the desk, which is the
  // whole game), so `M` is the ONLY sound control — the intro footer says so, because a
  // control nobody can find is not a control.
  window.addEventListener('pointerdown', () => sfx.unlock(), { passive: true });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'm' && e.key !== 'M') return;
    sfx.unlock();
    ui.setStatus(sfx.toggleMute() ? 'Sound off' : 'Sound on');
    window.setTimeout(() => ui.setStatus(''), 1200);
  });

  window.addEventListener('resize', () => game.resize());
  game.resize();

  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    // Skip the whole frame while the index is open — see DeskGame.paused. `last` is
    // still advanced above, so the first frame after unpausing doesn't get handed a
    // giant dt and lurch the physics.
    if (!game.paused) {
      game.update(dt);
      game.render();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  // Only NOW does the intro appear. The desk is built, the state is in, and the first
  // frame is on screen — so the cards the player sees are the real, wired ones.
  //
  // This is the bug the boot screen exists for: #intro used to ship visible with empty
  // markup, so the opening moment of every session showed dead UI you could click.
  requestAnimationFrame(() => {
    ui.ready();
    // First launch: the rules come BEFORE the first intro, on their own screen. Both calls
    // land in the same frame, so the intro never flashes up behind it.
    if (!seenHowTo()) {
      ui.showHowTo(() => {
        markHowToSeen();
        backToDesk();
      });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void main());
} else {
  void main();
}
