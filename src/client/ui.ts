import { RARITY_HEX, speciesById, Species, SPECIES, TIERS } from './critters';
import { DailyState } from '../shared/api';
import type { LoseReason } from './scene';

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

function movesLabel(n: number): string {
  return n === 1 ? '1 move' : `${n} moves`;
}

// Small counts read better spelled out in a sentence than as a numeral.
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
function numberWord(n: number): string {
  return WORDS[n] ?? String(n);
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
  // onRetry === null means there IS no retry: a one-shot Rare/Legendary escaped and is
  // gone until tomorrow.
  showLose: (species: Species, reason: LoseReason, onRetry: (() => void) | null, onBack: () => void) => void;
  // The Dex is opened from the intro and owns its own Back — see createUI.
  // Raised while the index is open so the caller can pause the 3D scene: a live desk
  // (physics + shadows + bloom, every frame) makes the index scroll stutter.
  onPause: (paused: boolean) => void;
  showCoach: () => void;
  hideCoach: () => void;
};

// A little portrait, drawn in CSS from the species' own two colours — the same pair
// the 3D critter uses. A caught deskling should look like SOMETHING, not a swatch.
function critterArt(s: Species): string {
  return `<div class="critter" style="--c:${hex(s.color)};--s:${hex(s.shade)}">
      <i class="ant l"></i><i class="ant r"></i>
      <i class="eye l"></i><i class="eye r"></i>
    </div>`;
}

// The index. Caught species show their portrait and their blurb; the rest stay
// silhouettes — the gaps are the point, they're what you come back for.
//
// The three species surfacing TODAY are badged. That's the whole retention argument
// made visible: an empty slot isn't "grind until you get it", it's "that one isn't on
// the desk today — but three of them are, right now, and three different ones will be
// tomorrow." A player who opens this should be able to see, at a glance, both what
// they can catch in the next five minutes and why they'd want to come back.
function dexGrid(collection: string[], todayIds: string[]): string {
  return TIERS.map((tier) => {
    const pool = SPECIES.filter((s) => s.rarity === tier);
    const got = pool.filter((s) => collection.includes(s.id)).length;
    const cards = pool
      .map((s) => {
        const found = collection.includes(s.id);
        const today = todayIds.includes(s.id);
        const badge = today ? '<div class="dex-badge">On the desk today</div>' : '';
        if (!found) {
          return `<div class="dex-card locked ${today ? 'today' : ''}">
              ${badge}
              <div class="critter locked">?</div>
              <div class="dex-name">???</div>
              <div class="dex-blurb">${today ? 'Hiding on your desk right now.' : 'Not found yet.'}</div>
            </div>`;
        }
        return `<div class="dex-card ${today ? 'today' : ''}" style="--rc:${RARITY_HEX[s.rarity]}">
            ${badge}
            ${critterArt(s)}
            <div class="dex-name">${s.name}</div>
            <div class="dex-blurb">&ldquo;${s.blurb}&rdquo;</div>
          </div>`;
      })
      .join('');
    return `<div class="dex-tier">
        <div class="dex-tier-head" style="--rc:${RARITY_HEX[tier]}">
          <span class="dex-tier-name">${tier}</span>
          <span class="dex-tier-count">${got}/${pool.length}</span>
        </div>
        <div class="dex-cards">${cards}</div>
      </div>`;
  }).join('');
}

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
  const loseHint = el('lose-hint');
  const loseTitle = el('lose-title');
  const dex = el('dex');
  const dexBody = el('dex-body');
  const dexCount = el('dex-count');
  const dexFoot = el('dex-foot');
  const dexBtn = el<HTMLButtonElement>('dex-btn');
  // The lose screen shows the full rack of hearts, all spent. Track the max the HUD
  // was last given rather than hardcoding it — START_LIVES has moved twice already.
  let heartMax = 3;

  const hide = (n: HTMLElement) => n.classList.add('hidden');
  const show = (n: HTMLElement) => n.classList.remove('hidden');

  // The Dex only needs the collection and a way back, so it owns itself rather than
  // widening showIntro's signature: remember the last intro and re-show it on Back.
  let lastIntro: (() => void) | null = null;
  let currentCollection: string[] = [];
  let currentTargets: string[] = [];

  const api: UI = {
    onPause: () => {},
    showIntro(state, onHunt, onPractice) {
      hide(hud);
      hide(journal);
      hide(lose);
      hide(dex);
      show(intro);
      currentCollection = state.collection;
      currentTargets = state.targets.map((t) => t.speciesId);
      lastIntro = () => api.showIntro(state, onHunt, onPractice);
      // `done` covers escaped too, so it can't stand in for "caught" — telling someone
      // they caught all three when one got away is just wrong.
      const settled = state.targets.filter((t) => t.done).length;
      const escaped = state.targets.filter((t) => t.failed).length;
      const allSettled = settled === state.targets.length;
      introStreak.innerHTML = `🔥 ${state.streak}-day streak · ${state.collection.length}/${SPECIES.length} in your Dex`;
      introSub.textContent = !allSettled
        ? 'Three desklings are hiding today. One of each rarity.'
        : escaped > 0
          ? `Today's desk is settled — ${escaped === 1 ? 'one got away' : `${escaped} got away`}. A new trio surfaces tomorrow.`
          : "You've caught all three today — come back tomorrow!";

      introTargets.innerHTML = state.targets
        .map((t) => {
          const col = RARITY_HEX[t.rarity];
          // Escaped: a one-shot Rare/Legendary whose hunt was lost. Settled for today,
          // but NOT caught — it never entered the Dex, and it can't be hunted again.
          if (t.failed) {
            const sp = speciesById(t.speciesId);
            return `<div class="card escaped">
                <div class="card-tier">${t.rarity}</div>
                <div class="card-name">${sp.name}</div>
                <div class="card-state escaped">It got away · back tomorrow</div>
              </div>`;
          }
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

      // Named for what it does, and honest about what it doesn't: a practice hunt is a
      // free reshuffle of the desk, but it never touches the index or the streak.
      practiceBtn.textContent = 'Practice hunt';
      practiceBtn.title = "A random deskling, for fun — doesn't count toward your index or streak.";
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
    // This is TIME REMAINING, not elapsed — run it out and the deskling escapes. It goes
    // urgent under 15s, which is the only warning the player gets.
    setTimer(ms) {
      timer.textContent = fmt(ms);
      timer.classList.toggle('urgent', ms <= 15000);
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
      // Practice catches have never been written to the index (game.ts returns before
      // submitSolve) — the game just never said so, which reads as a bug when the Dex
      // doesn't move. Say it plainly, on the screen where they'd expect the credit.
      const community = view.practice
        ? `<div class="community muted">Practice catch — only the daily trio is added to your index.</div>`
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
    showLose(species, reason, onRetry, onBack) {
      hide(hud);
      hide(intro);
      hide(journal);
      show(lose);
      coach.classList.remove('on');

      // Name the actual mistake. "You were careless with the desk" and "you were too
      // slow" are different lessons, and a screen that blurs them teaches neither.
      if (reason === 'timeout') {
        loseTitle.textContent = 'Out of time';
        loseHearts.innerHTML = '<span class="clock-out">0:00</span>';
        loseBody.innerHTML = `The <b>${species.name}</b> sat tight until the clock ran out, and slipped away while you were still digging.`;
      } else {
        loseTitle.textContent = 'The desk is a wreck';
        loseHearts.innerHTML = '<span class="heart empty">♥</span>'.repeat(heartMax);
        loseBody.innerHTML = `Too much went over the edge, and the <b>${species.name}</b> slipped away in the noise.`;
      }

      const retryBtn = el<HTMLButtonElement>('lose-retry');
      if (onRetry) {
        retryBtn.classList.remove('hidden');
        retryBtn.onclick = () => onRetry();
        // Be explicit that the retry is not free — and name the right cost for the right
        // failure. A timeout wasn't a wrecked desk, and saying so is just wrong.
        loseHint.innerHTML =
          reason === 'timeout'
            ? 'You get a fresh minute and a half, and it re-hides somewhere new — but <b>your total time keeps climbing</b>, so this one is costing you the board.'
            : 'It re-hides somewhere new, with the hearts restored — but <b>your total time keeps climbing</b>, so a wrecked desk costs you the board.';
      } else {
        // One shot a day. No retry button at all — offering one you can't use is worse
        // than not offering it.
        retryBtn.classList.add('hidden');
        loseHint.innerHTML = `A <b>${species.rarity.toLowerCase()}</b> deskling only surfaces once a day. It's gone until tomorrow.`;
      }
      el<HTMLButtonElement>('lose-back').onclick = () => onBack();
    },
    showCoach() {
      // The stakes belong in the coach marks: knocking things off the desk is the only
      // way to lose, and a first-time player has no way to know that until it happens.
      // The count comes from the real heart rack, not a hardcoded 3.
      const n = heartMax === 1 ? 'one thing' : `${numberWord(heartMax)} things`;
      coach.innerHTML = [
        'Drag things aside to rummage',
        'Spot the deskling? Tap it',
        `Knock ${n} off the desk and it escapes`,
        'The timer counts DOWN — run it out and it escapes too',
      ]
        .map((line) => `<div class="coach-line">${line}</div>`)
        .join('');
      coach.classList.add('on');
    },
    hideCoach() {
      coach.classList.remove('on');
    },
  };

  // Wired after `api` exists so they can raise onPause, which game.ts owns.
  dexBtn.onclick = () => {
    hide(intro);
    show(dex);
    dex.scrollTop = 0;
    api.onPause(true); // freeze the desk: a live scene makes this list scroll badly
    const left = SPECIES.length - currentCollection.length;
    dexCount.textContent = `${currentCollection.length} of ${SPECIES.length} desklings found`;
    dexBody.innerHTML = dexGrid(currentCollection, currentTargets);
    // The index is only ever filled by the DAILY trio, so the honest thing to tell a
    // player staring at empty slots is when they can next act on them.
    dexFoot.textContent =
      left === 0
        ? 'Every deskling on the desk, found. Nothing left hiding — but the trio still rotates each day.'
        : `Only the daily trio can be added to the index — practice hunts don't count. ${left} still hiding; a new three surface tomorrow.`;
  };
  el<HTMLButtonElement>('dex-back').onclick = () => {
    hide(dex);
    api.onPause(false);
    if (lastIntro) lastIntro();
  };

  return api;
}
