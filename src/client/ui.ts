import { RARITY_HEX, Species, SPECIES } from './critters';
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
  avgMoves: number;
  playedCount: number;
  best: { moves: number; ms: number } | null;
  newBest: boolean;
};

// Fewest-moves bragging titles.
export function ratingFor(moves: number): string {
  if (moves <= 2) return 'Eagle-eyed';
  if (moves <= 4) return 'Sharp';
  if (moves <= 8) return 'Thorough';
  return 'Demolition crew';
}

export type UI = {
  showIntro: (state: DailyState, onStart: () => void, onPractice: () => void) => void;
  startHud: (clue: string) => void;
  setMoves: (n: number) => void;
  setTimer: (ms: number) => void;
  setLives: (n: number) => void;
  setStatus: (msg: string) => void;
  showJournal: (view: JournalView, onAgain: () => void) => void;
  showCoach: () => void;
  hideCoach: () => void;
};

function dexRow(collection: string[]): string {
  return SPECIES.map((s) => {
    const found = collection.includes(s.id);
    const inner = found
      ? `<span class="dot" style="background:${hex(s.color)}"></span>`
      : '<span class="q">?</span>';
    return `<div class="slot ${found ? 'found' : ''}" title="${found ? s.name : '???'}">${inner}</div>`;
  }).join('');
}

export function createUI(): UI {
  const intro = el('intro');
  const hud = el('hud');
  const journal = el('journal');
  const introSub = el('intro-sub');
  const introStreak = el('intro-streak');
  const startBtn = el<HTMLButtonElement>('start-btn');
  const clue = el('clue');
  const moves = el('moves');
  const timer = el('timer');
  const lives = el('lives');
  const status = el('status');
  const coach = el('coach');

  const hide = (n: HTMLElement) => n.classList.add('hidden');
  const show = (n: HTMLElement) => n.classList.remove('hidden');

  return {
    showIntro(state, onStart, onPractice) {
      hide(hud);
      hide(journal);
      show(intro);
      introStreak.innerHTML = state.streak > 0 ? `🔥 ${state.streak}-day streak · ${state.collection.length}/${SPECIES.length} in your Dex` : '';
      if (state.todayDone) {
        introSub.textContent = "You've already found today's critter.";
        startBtn.textContent = 'Practice hunt';
        startBtn.onclick = () => onPractice();
      } else {
        introSub.textContent = 'Something is living in your desk.';
        startBtn.textContent = 'Search the desk';
        startBtn.onclick = () => onStart();
      }
    },
    startHud(clueText) {
      hide(intro);
      hide(journal);
      show(hud);
      clue.textContent = clueText;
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
    setLives(n) {
      const total = 3;
      let html = '';
      for (let i = 0; i < total; i++) html += `<span class="heart ${i < n ? '' : 'empty'}">♥</span>`;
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
      const sp = view.species;
      const community = view.practice
        ? ''
        : `<div class="community">You beat <b>${view.beatPct}%</b> of today's hunters · avg ${view.avgMoves} moves · ${view.playedCount.toLocaleString()} played</div>
           <div class="streak-big">🔥 ${view.streak}-day streak</div>`;
      const rating = ratingFor(view.moves);
      const bestLine = view.practice
        ? ''
        : view.newBest
          ? '<div class="best new-best">✨ New personal best!</div>'
          : view.best
            ? `<div class="best">Personal best: ${movesLabel(view.best.moves)} · ${fmt(view.best.ms)}</div>`
            : '';
      const shareText = `Desklings 🐛 — found today's ${sp.name} in ${movesLabel(view.moves)} (${fmt(view.ms)}) — ${rating}. Beat ${view.beatPct}% of hunters. ${view.streak}-day streak.`;
      const footer = view.practice
        ? `<button id="again-btn">Hunt again</button>`
        : `<p class="daily">A new deskling burrows into your desk each day.</p>
           <button id="share-btn">Copy result</button>
           <button id="again-btn" class="ghost">Practice hunt</button>`;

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
    showCoach() {
      coach.classList.add('on');
    },
    hideCoach() {
      coach.classList.remove('on');
    },
  };
}
