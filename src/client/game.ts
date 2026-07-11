import { DeskGame } from './scene';
import { createUI, JournalView } from './ui';
import { fetchState, submitSolve } from './net';
import { clueFor, pickRandomSpecies, speciesById, Species } from './critters';

async function main(): Promise<void> {
  const container = document.getElementById('game-container');
  if (!container) throw new Error('Missing #game-container');

  const ui = createUI();
  const game = new DeskGame(container);
  const state = await fetchState();
  let collection = state.collection;
  let practice = false;

  game.onTick = (ms) => ui.setTimer(ms);
  game.onMoves = (n) => ui.setMoves(n);
  game.onLives = (n) => ui.setLives(n);
  game.onStatus = (m) => ui.setStatus(m);
  game.onCaught = (sp, moves, ms) => {
    void handleCaught(sp, moves, ms);
  };

  const beginDaily = () => {
    practice = false;
    ui.startHud(state.clue);
    game.start(speciesById(state.speciesId));
  };
  const beginPractice = () => {
    practice = true;
    const sp = pickRandomSpecies();
    ui.startHud(clueFor(sp));
    game.start(sp);
  };

  async function handleCaught(sp: Species, moves: number, ms: number): Promise<void> {
    if (practice) {
      show({ species: sp, moves, ms, practice: true, collection, streak: 0, beatPct: 0, avgMoves: 0, playedCount: 0 });
      return;
    }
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
    });
  }

  function show(view: JournalView): void {
    ui.showJournal(view, beginPractice);
  }

  ui.showIntro(state, beginDaily, beginPractice);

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
