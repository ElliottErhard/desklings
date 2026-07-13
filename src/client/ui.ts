import { RARITY_HEX, speciesById, Species, SPECIES } from './critters';
import { DailyState } from '../shared/api';

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

function movesLabel(n: number): string {
  return n === 1 ? '1 move' : `${n} moves`;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

export type JournalView = {
  species: Species;
  moves: number;
  ms: number;
  practice: boolean;
  collection: string[];
  streak: number;
  beatPct: number;
  avgMs: number;
  playedCount: number;
  best: { moves: number; ms: number } | null;
  newBest: boolean;
};

// Flavour titles, NOT a ranking — the desk is meant to be dug through, so these
// are tuned for real rummaging (a dense hunt runs ~8-20 moves). They used to top
// out at "Eagle-eyed <= 2 moves", which told the player not to touch the physics
// toy the whole game is built around.
export function ratingFor(moves: number): string {
  if (moves <= 5) return 'Eagle-eyed';
  if (moves <= 12) return 'Sharp';
  if (moves <= 22) return 'Thorough';
  return 'Demolition crew';
}

export type UI = {
  showIntro: (state: DailyState, onHunt: (speciesId: string) => void, onPractice: () => void) => void;
  // No clue arg: the clue is diegetic — it lives on the monitor's sticky note
  // (scene.drawSticky), and a HUD copy was just the same sentence twice.
  startHud: () => void;
  setMoves: (n: number) => void;
  setTimer: (ms: number) => void;
  setLives: (n: number, max: number) => void;
  setStatus: (msg: string) => void;
  showJournal: (view: JournalView, onAgain: () => void) => void;
  showLose: (species: Species, onRetry: () => void, onBack: () => void) => void;
  showCoach: () => void;
  hideCoach: () => void;
};

function dexRow(collection: string[]): string {
  return SPECIES.map((s) => {
    const found = collection.includes(s.id);
    const inner = found
      ? `<span class="dot" style="background:${hex(s.color)}"></span>`
      : '<span class="q">?</span>';
    return `<div class="slot ${found ? 'found' : ''}" title="${found ? `${s.name} (${s.rarity})` : '???'}">${inner}</div>`;
  }).join('');
}

export function createUI(): UI {
  const intro = el('intro');
  const hud = el('hud');
  const journal = el('journal');
  const introSub = el('intro-sub');
  const introStreak = el('intro-streak');
  const introTargets = el('intro-targets');
  const practiceBtn = el<HTMLButtonElement>('practice-btn');
  const moves = el('moves');
  const timer = el('timer');
  const lives = el('lives');
  const status = el('status');
  const coach = el('coach');
  const lose = el('lose');
  const loseHearts = el('lose-hearts');
  const loseBody = el('lose-body');
  // The lose screen shows the full rack of hearts, all spent. Track the max the HUD
  // was last given rather than hardcoding it — START_LIVES has moved twice already.
  let heartMax = 3;

  const hide = (n: HTMLElement) => n.classList.add('hidden');
  const show = (n: HTMLElement) => n.classList.remove('hidden');

  return {
    showIntro(state, onHunt, onPractice) {
      hide(hud);
      hide(journal);
      hide(lose);
      show(intro);
      const doneCount = state.targets.filter((t) => t.done).length;
      const allDone = doneCount === state.targets.length;
      introStreak.innerHTML = `🔥 ${state.streak}-day streak · ${state.collection.length}/${SPECIES.length} in your Dex`;
      introSub.textContent = allDone ? "You've caught all three today — come back tomorrow!" : 'Three desklings are hiding today. One of each rarity.';

      introTargets.innerHTML = state.targets
        .map((t) => {
          const col = RARITY_HEX[t.rarity];
          if (t.done) {
            const sp = speciesById(t.speciesId);
            return `<div class="card done" style="--rc:${col}">
                <div class="card-tier">${t.rarity}</div>
                <div class="card-name">${sp.name}</div>
                <div class="card-state">✓ Caught${t.moves !== null ? ` · ${movesLabel(t.moves)}` : ''}</div>
              </div>`;
          }
          return `<button class="card" data-id="${t.speciesId}" style="--rc:${col}">
              <div class="card-tier">${t.rarity}</div>
              <div class="card-clue">&ldquo;${t.clue}&rdquo;</div>
              <div class="card-cta">Hunt →</div>
            </button>`;
        })
        .join('');
      introTargets.querySelectorAll<HTMLElement>('button.card').forEach((btn) => {
        btn.onclick = () => onHunt(btn.dataset.id!);
      });

      practiceBtn.textContent = allDone ? 'Practice hunt' : 'Practice hunt (random)';
      practiceBtn.onclick = () => onPractice();
    },
    startHud() {
      hide(intro);
      hide(journal);
      hide(lose);
      show(hud);
      status.textContent = '';
      moves.textContent = 'Moves: 0';
      timer.textContent = '0:00';
    },
    setMoves(n) {
      moves.textContent = `Moves: ${n}`;
    },
    setTimer(ms) {
      timer.textContent = fmt(ms);
    },
    setLives(n, max) {
      heartMax = max;
      let html = '';
      for (let i = 0; i < max; i++) html += `<span class="heart ${i < n ? '' : 'empty'}">♥</span>`;
      lives.innerHTML = html;
    },
    setStatus(msg) {
      status.textContent = msg;
      status.classList.remove('pop');
      if (msg) {
        void status.offsetWidth; // restart the animation
        status.classList.add('pop');
      }
    },
    showJournal(view, onAgain) {
      hide(hud);
      hide(lose);
      const sp = view.species;
      const isCommon = sp.rarity === 'Common';
      // Only the Common hunt is ranked, and it is ranked on TIME — never on moves,
      // which would tell the player not to rummage (the whole game). With a field of
      // one there is nobody to beat, so say so rather than claiming a percentile.
      const rank =
        view.playedCount < 2
          ? `<div class="community">You're the first hunter on the desk today.</div>`
          : `<div class="community">Faster than <b>${view.beatPct}%</b> of today's ${view.playedCount} hunters · average ${fmt(view.avgMs)}</div>`;
      const community = view.practice
        ? ''
        : isCommon
          ? `<div class="streak-big">🔥 ${view.streak}-day streak</div>${rank}`
          : `<div class="community">A <b style="color:${RARITY_HEX[sp.rarity]}">${sp.rarity.toLowerCase()}</b> catch — into the Dex it goes.</div>`;
      const rating = ratingFor(view.moves);
      const bestLine = view.practice
        ? ''
        : view.newBest
          ? '<div class="best new-best">✨ New personal best!</div>'
          : view.best
            ? `<div class="best">Personal best: ${movesLabel(view.best.moves)} · ${fmt(view.best.ms)}</div>`
            : '';
      const beatLine = !view.practice && isCommon && view.playedCount >= 2 ? ` Faster than ${view.beatPct}% of today's hunters.` : '';
      const shareText = `Desklings 🐛 — caught today's ${sp.rarity} ${sp.name} in ${fmt(view.ms)} (${movesLabel(view.moves)}) — ${rating}. ${view.streak}-day streak.${beatLine}`;
      const footer = view.practice
        ? `<button id="again-btn">Back to the desk</button>`
        : `<button id="share-btn">Copy result</button>
           <button id="again-btn" class="ghost">Back to the desk</button>`;

      journal.innerHTML = `
        <div class="panel">
          <h1>${view.practice ? 'Nice catch' : 'Gotcha!'}</h1>
          <div class="name">${sp.name}</div>
          <div class="rarity" style="color:${RARITY_HEX[sp.rarity]}">${sp.rarity.toUpperCase()}</div>
          <div class="blurb">&ldquo;${sp.blurb}&rdquo;</div>
          <div class="time">Found in ${movesLabel(view.moves)} · ${fmt(view.ms)}</div>
          <div class="rating-title">${rating}</div>
          ${bestLine}
          ${community}
          <div class="slots">${dexRow(view.collection)}</div>
          ${footer}
        </div>`;
      show(journal);

      el<HTMLButtonElement>('again-btn').onclick = () => onAgain();
      coach.classList.remove('on');
      const shareBtn = document.getElementById('share-btn') as HTMLButtonElement | null;
      if (shareBtn) {
        shareBtn.onclick = () => {
          void navigator.clipboard?.writeText(shareText).catch(() => undefined);
          shareBtn.textContent = 'Copied!';
        };
      }
    },
    showLose(species, onRetry, onBack) {
      hide(hud);
      hide(intro);
      hide(journal);
      show(lose);
      coach.classList.remove('on');
      // Say what happened and why, in the game's own vocabulary — the player knocked
      // things off the desk, and that's what ended the hunt. No apology, no mood.
      loseHearts.innerHTML = '<span class="heart empty">♥</span>'.repeat(heartMax);
      loseBody.innerHTML = `Too much went over the edge, and the <b>${species.name}</b> slipped away in the noise.`;
      el<HTMLButtonElement>('lose-retry').onclick = () => onRetry();
      el<HTMLButtonElement>('lose-back').onclick = () => onBack();
    },
    showCoach() {
      coach.classList.add('on');
    },
    hideCoach() {
      coach.classList.remove('on');
    },
  };
}
