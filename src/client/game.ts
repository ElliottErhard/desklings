import { DeskGame } from './scene';
import { createUI, JournalView } from './ui';
import { fetchState, submitSolve } from './net';
import { clueFor, pickRandomSpecies, speciesById, Species } from './critters';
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
  const state = await fetchState();
  let collection = state.collection;
  let practice = false;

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
  game.onLives = (n) => ui.setLives(n);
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
  const beginDaily = () => {
    practice = false;
    ui.startHud(state.clue);
    game.start(speciesById(state.speciesId));
    maybeCoach();
  };
  const beginPractice = () => {
    practice = true;
    const sp = pickRandomSpecies();
    ui.startHud(clueFor(sp));
    game.start(sp);
    maybeCoach();
  };

  async function handleCaught(sp: Species, moves: number, ms: number): Promise<void> {
    if (practice) {
      show({ species: sp, moves, ms, practice: true, collection, streak: 0, beatPct: 0, avgMoves: 0, playedCount: 0, best: null, newBest: false });
      return;
    }
    const prev = loadBest();
    const newBest = !prev || moves < prev.moves || (moves === prev.moves && ms < prev.ms);
    if (newBest) saveBest({ moves, ms });
    const result = await submitSolve({ moves, timeMs: ms, speciesId: sp.id });
    collection = result.collection;
    show({
      species: sp,
      moves,
      ms,
      practice: false,
      collection,
      streak: result.streak,
      beatPct: result.beatPct,
      avgMoves: result.avgMoves,
      playedCount: result.playedCount,
      best: newBest ? { moves, ms } : prev,
      newBest,
    });
  }

  function show(view: JournalView): void {
    ui.showJournal(view, beginPractice);
  }

  ui.showIntro(state, beginDaily, beginPractice);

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
    game.update(dt);
    game.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void main());
} else {
  void main();
}
