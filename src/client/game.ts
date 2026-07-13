import { DeskGame } from './scene';
import { createUI, JournalView } from './ui';
import { fetchState, submitSolve } from './net';
import { pickRandomSpecies, speciesById, Species } from './critters';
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
  const game = new DeskGame(container);
  const state: DailyState = await fetchState();
  let practice = false;
  let current: Species = speciesById(state.targets[0]!.speciesId);

  game.onTick = (ms) => ui.setTimer(ms);
  game.onMoves = (n) => {
    ui.setMoves(n);
    if (n > 0) {
      ui.hideCoach();
      try {
        localStorage.setItem(COACH_KEY, '1');
      } catch {
        // Fine to re-show the coach next time.
      }
    }
  };
  game.onLives = (n, max) => ui.setLives(n, max);
  // The index freezes the desk while it's open — see DeskGame.paused.
  ui.onPause = (p) => {
    game.paused = p;
  };
  game.onStatus = (m) => ui.setStatus(m);
  game.onCaught = (sp, moves, ms) => {
    void handleCaught(sp, moves, ms);
  };

  const maybeCoach = () => {
    let coached: boolean;
    try {
      coached = localStorage.getItem(COACH_KEY) === '1';
    } catch {
      coached = false;
    }
    if (!coached) ui.showCoach();
  };

  // Hunt one of the day's three targets.
  const onHunt = (speciesId: string) => {
    practice = false;
    current = speciesById(speciesId);
    ui.startHud();
    game.start(current);
    maybeCoach();
  };
  const beginPractice = () => {
    practice = true;
    current = pickRandomSpecies();
    ui.startHud();
    game.start(current);
    maybeCoach();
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
            ui.startHud();
            game.start(sp, !practice); // daily retry keeps the clock running
            maybeCoach();
          },
      backToDesk
    );
  };

  async function handleCaught(sp: Species, moves: number, ms: number): Promise<void> {
    if (practice) {
      ui.showJournal({ species: sp, moves, ms, practice: true, collection: state.collection, streak: 0, beatPct: 0, avgMs: 0, playedCount: 0, best: null, newBest: false }, backToDesk);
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
    }
    if (sp.rarity === 'Common') {
      state.commonBeatPct = result.beatPct;
      state.commonPlayedCount = result.playedCount;
    }

    const view: JournalView = {
      species: sp,
      moves,
      ms,
      practice: false,
      collection: state.collection,
      streak: result.streak,
      beatPct: result.beatPct,
      avgMs: result.avgMs,
      playedCount: result.playedCount,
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
  window.addEventListener('pointerdown', () => sfx.unlock(), { passive: true });
  const muteBtn = document.getElementById('mute-btn');
  if (muteBtn) {
    muteBtn.textContent = sfx.muted ? '🔇' : '🔊';
    muteBtn.onclick = () => {
      muteBtn.textContent = sfx.toggleMute() ? '🔇' : '🔊';
    };
  }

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
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void main());
} else {
  void main();
}
