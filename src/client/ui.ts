import { dayKey, msUntilNextDay, RARITY_HEX, speciesById, Species, SPECIES, TIERS } from './critters';
import { DailyState, Target } from '../shared/api';
import { sfx } from './audio';
import type { LoseReason } from './scene';

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

// "Come back tomorrow" was never true for most of the day: the trio rolls over at UTC
// MIDNIGHT, which is early evening in the Americas. A player who finishes at 9pm local
// and is told "tomorrow" will wait fourteen hours for something that already happened.
// So we count down to the actual reset instead, everywhere that used to say tomorrow.
function untilReset(): string {
  const ms = msUntilNextDay();
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (h > 0) return `${h}h ${m}m`;
  const s = Math.floor((ms % 60000) / 1000);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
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

// Copy that tells the truth. `navigator.clipboard` is not a given inside Reddit's webview
// (missing, or the permission is denied), and the old handler caught the rejection and
// printed "Copied!" anyway — the share feature reporting success while doing nothing.
// Fall back to the old textarea trick before admitting defeat.
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* try the fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export type JournalView = {
  species: Species;
  moves: number;
  ms: number;
  practice: boolean;
  collection: string[];
  streak: number;
  // True only when THIS catch moved the streak. The streak advances on the first catch of
  // any species that day, so catches two and three must not claim the credit.
  streakAdvanced: boolean;
  // Your standing on THIS species' board. null = there is nobody to rank you against
  // (you're the first, or you're offline). Never render a percentile from a null.
  beatPct: number | null;
  avgMs: number;
  // The number of hunters who CAUGHT this species today — the board holds catches only.
  // The copy says "who caught it" and means it; it is not the number who tried.
  caughtCount: number;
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
  // Called once the desk is built, the state is in and a frame has rendered. Until then
  // the boot screen holds — the intro used to be on screen and clickable while it was
  // still empty.
  ready: () => void;
  showIntro: (state: DailyState, onHunt: (speciesId: string) => void, onPractice: () => void) => void;
  // The clue lives in the HUD at EVERY width, styled as a torn paper note. It used to be
  // diegetic-only (a sticky note texture on the 3D monitor), but a texture's legibility
  // scales with however many pixels the monitor happens to occupy — a smudge on a phone.
  // The sticky note is gone; #clue is the only copy.
  startHud: (clue: string) => void;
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
  // First launch only (and re-openable from the intro). Calls back when the player dismisses
  // it, so the caller decides what comes next rather than this owning the flow.
  showHowTo: (onDone: () => void) => void;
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
// What today did to a species, as far as the index is concerned. The badge used to say
// "On the desk today" for all three of the day's species no matter what had happened to
// them — so one that had already ESCAPED still advertised itself as available, and one
// you'd already caught still read as an outstanding task. The badge is only useful if it
// tells you what you can still act on.
type TodayState = 'none' | 'open' | 'caught' | 'missed';

function todayStateOf(s: Species, targets: Target[]): TodayState {
  const t = targets.find((x) => x.speciesId === s.id);
  if (!t) return 'none';
  if (t.failed) return 'missed';
  if (t.done) return 'caught';
  return 'open';
}

const BADGE: Record<TodayState, string> = {
  none: '',
  open: 'On the desk today',
  caught: 'Caught today',
  missed: 'Got away today',
};

function dexGrid(collection: string[], targets: Target[]): string {
  return TIERS.map((tier) => {
    const pool = SPECIES.filter((s) => s.rarity === tier);
    const got = pool.filter((s) => collection.includes(s.id)).length;
    const cards = pool
      .map((s) => {
        const found = collection.includes(s.id);
        const today = todayStateOf(s, targets);
        const badge = today === 'none' ? '' : `<div class="dex-badge ${today}">${BADGE[today]}</div>`;
        if (!found) {
          // An unfound species that got away today is the one case that needs a real
          // sentence: it is neither "hiding right now" (it isn't — it's gone) nor a
          // generic blank. It is a near miss with a date on it.
          const blurb =
            today === 'missed'
              ? `It slipped away today. Back on the desk in ${untilReset()}.`
              : today === 'open'
                ? 'Hiding on your desk right now.'
                : 'Not found yet.';
          return `<div class="dex-card locked ${today}">
              ${badge}
              <div class="critter locked">?</div>
              <div class="dex-name">???</div>
              <div class="dex-blurb">${blurb}</div>
            </div>`;
        }
        return `<div class="dex-card ${today}" style="--rc:${RARITY_HEX[s.rarity]}">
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
  const boot = el('boot');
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
  const clue = el('clue');
  const howto = el('howto');
  const howtoSteps = el('howto-steps');
  const howtoBtn = el<HTMLButtonElement>('howto-btn');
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
  let currentTargets: Target[] = [];
  // The reset countdown re-renders once a second while a screen that shows it is up.
  // One timer, cancelled on every screen change, so two screens can never both own it.
  let resetTimer: number | null = null;
  const stopCountdown = (): void => {
    if (resetTimer !== null) window.clearInterval(resetTimer);
    resetTimer = null;
  };
  const countdown = (render: () => void): void => {
    stopCountdown();
    render();
    resetTimer = window.setInterval(render, 1000);
  };

  // The boot screen OWNS the display until ready() is called. showIntro runs before that
  // (game.ts populates the intro while the desk is still warming up), so it must be able
  // to fill the intro in WITHOUT revealing it — otherwise the gate it's supposed to be
  // behind opens early and we're back to the bug.
  let booted = false;

  const api: UI = {
    onPause: () => {},
    ready() {
      booted = true;
      hide(boot);
      show(intro);
    },
    showIntro(state, onHunt, onPractice) {
      hide(hud);
      hide(journal);
      hide(lose);
      hide(dex);
      if (booted) show(intro);
      currentCollection = state.collection;
      currentTargets = state.targets;
      lastIntro = () => api.showIntro(state, onHunt, onPractice);
      // `done` covers escaped too, so it can't stand in for "caught" — telling someone
      // they caught all three when one got away is just wrong.
      const settled = state.targets.filter((t) => t.done).length;
      const escaped = state.targets.filter((t) => t.failed).length;
      const allSettled = settled === state.targets.length;
      // "0-day streak" is a cold first thing to tell a brand-new player — name the thing
      // they can do about it instead. The count only reads as a streak once it exists.
      const streakLabel = state.streak > 0 ? `🔥 ${state.streak}-day streak` : '🔥 Catch one today to start a streak';
      introStreak.innerHTML = `${streakLabel} · ${state.collection.length}/${SPECIES.length} in your Dex`;
      // The day is over when it's over, and the player deserves to know exactly when that
      // is. A live countdown, not "tomorrow" — see untilReset().
      //
      // And the headline counts the desklings actually LEFT: with one caught and one
      // escaped, "three desklings are hiding today" is simply false.
      const open = state.targets.length - settled;
      countdown(() => {
        introSub.textContent =
          open === state.targets.length
            ? 'Three desklings are hiding today. One of each rarity.'
            : !allSettled
              ? `${open === 1 ? 'One deskling is' : `${numberWord(open)[0]!.toUpperCase()}${numberWord(open).slice(1)} desklings are`} still hiding today.`
              : escaped > 0
                ? `Today's desk is settled — ${escaped === 1 ? 'one got away' : `${numberWord(escaped)} got away`}. A new trio surfaces in ${untilReset()}.`
                : `You've caught all three today. A new trio surfaces in ${untilReset()}.`;
      });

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
                <div class="card-state escaped">It got away · back in ${untilReset()}</div>
              </div>`;
          }
          if (t.done) {
            const sp = speciesById(t.speciesId);
            // A caught species is the one place the day's standing belongs on the intro:
            // it's the only honest moment to show it, and the field is people who CAUGHT
            // it (the board holds catches only), so that's what it says.
            const stand =
              t.beatPct !== null && t.caughtCount >= 2
                ? `<div class="card-rank">Faster than ${t.beatPct}% of the ${t.caughtCount} who caught it</div>`
                : '';
            return `<div class="card done" style="--rc:${col}">
                <div class="card-tier">${t.rarity}</div>
                <div class="card-name">${sp.name}</div>
                <div class="card-state">✓ Caught${t.moves !== null ? ` · ${movesLabel(t.moves)}` : ''}</div>
                ${stand}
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
        btn.onclick = () => {
          sfx.select();
          onHunt(btn.dataset.id!);
        };
      });

      // Named for what it does, and honest about what it doesn't: a practice hunt is a
      // free reshuffle of the desk, but it never touches the index or the streak.
      practiceBtn.textContent = 'Practice hunt';
      practiceBtn.title = "A random deskling, for fun — doesn't count toward your index or streak.";
      practiceBtn.onclick = () => {
        sfx.select();
        onPractice();
      };
    },
    startHud(clueText) {
      stopCountdown(); // no screen with a countdown on it is visible during a hunt
      hide(intro);
      hide(journal);
      hide(lose);
      show(hud);
      status.textContent = '';
      moves.textContent = 'Moves: 0';
      timer.textContent = '0:00';
      clue.textContent = clueText;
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
      stopCountdown();
      hide(hud);
      hide(lose);
      const sp = view.species;
      // EVERY species is ranked now — on its own board, on TIME, never on moves (moves
      // would tell the player not to rummage, which is the whole game).
      //
      // The honesty rules, all of which the copy has to keep:
      //   - the field is the hunters who CAUGHT it, because the board only holds catches.
      //     "of today's hunters" would silently exclude everyone who failed and inflate
      //     what the number means.
      //   - a field of one has nobody to beat: say so, don't print "faster than 100%".
      //   - beatPct is null offline. Never derive a percentile from a null.
      const ranked = view.beatPct !== null && view.caughtCount >= 2;
      const rank = ranked
        ? `<div class="community">Faster than <b>${view.beatPct}%</b> of the ${view.caughtCount} hunters who caught today's ${sp.name} · average ${fmt(view.avgMs)}</div>`
        : `<div class="community">You're the first hunter to catch it today.</div>`;
      // The streak advances on the first catch of ANY species today, so only the catch
      // that actually moved it gets to celebrate; the other two report it, flat.
      const streakLine = view.streakAdvanced
        ? `<div class="streak-big">🔥 ${view.streak}-day streak <span class="streak-up">+1</span></div>`
        : `<div class="streak-big muted">🔥 ${view.streak}-day streak</div>`;
      // Practice catches have never been written to the index (game.ts returns before
      // submitSolve) — the game just never said so, which reads as a bug when the Dex
      // doesn't move. Say it plainly, on the screen where they'd expect the credit.
      const community = view.practice
        ? `<div class="community muted">Practice catch — only the daily trio is added to your index.</div>`
        : `${streakLine}${rank}`;
      const rating = ratingFor(view.moves);
      const bestLine = view.practice
        ? ''
        : view.newBest
          ? '<div class="best new-best">✨ New personal best!</div>'
          : view.best
            ? `<div class="best">Personal best: ${movesLabel(view.best.moves)} · ${fmt(view.best.ms)}</div>`
            : '';
      const beatLine = !view.practice && ranked ? ` Faster than ${view.beatPct}% of the hunters who caught it.` : '';
      // Dated, Wordle-style, so results posted in the comments are comparable — two
      // people quoting different days aren't racing each other.
      const shareText = `Desklings ${dayKey()} 🐛 — caught the ${sp.rarity} ${sp.name} in ${fmt(view.ms)} (${movesLabel(view.moves)}) — ${rating}. ${view.streak}-day streak.${beatLine}`;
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

      // Layered on top of the catch chime, and only when they're TRUE — a reward sound
      // for something that didn't happen is how a game teaches players to distrust it.
      if (view.streakAdvanced) window.setTimeout(() => sfx.streakUp(), 260);
      if (view.newBest) window.setTimeout(() => sfx.newBest(), 520);

      el<HTMLButtonElement>('again-btn').onclick = () => onAgain();
      const shareBtn = document.getElementById('share-btn') as HTMLButtonElement | null;
      if (shareBtn) {
        shareBtn.onclick = () => {
          void copyText(shareText).then((ok) => {
            shareBtn.textContent = ok ? 'Copied!' : 'Copy failed';
            if (!ok && !document.getElementById('share-raw')) {
              // Can't reach the clipboard at all: put the text on screen where a long-press
              // can still grab it. Worse than copying, better than a button that lies.
              const raw = document.createElement('div');
              raw.id = 'share-raw';
              raw.className = 'share-raw';
              raw.textContent = shareText;
              shareBtn.insertAdjacentElement('afterend', raw);
            }
          });
        };
      }
    },
    showLose(species, reason, onRetry, onBack) {
      stopCountdown();
      hide(hud);
      hide(intro);
      hide(journal);
      show(lose);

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
        //
        // Don't name the length of the fresh clock here. It differs per tier now
        // (120/90/60), and the old copy hardcoded "a fresh minute and a half" — which was
        // already only true for one of the three.
        loseHint.innerHTML =
          reason === 'timeout'
            ? 'You get the full clock back and it re-hides somewhere new — but <b>your total time keeps climbing</b>, so this one is costing you the board.'
            : 'It re-hides somewhere new, with the hearts restored — but <b>your total time keeps climbing</b>, so a wrecked desk costs you the board.';
      } else {
        // One shot a day. No retry button at all — offering one you can't use is worse
        // than not offering it. And "tomorrow" is a countdown, not a word: the desk resets
        // at UTC midnight, which for most players is this evening.
        retryBtn.classList.add('hidden');
        countdown(() => {
          loseHint.innerHTML = `A <b>${species.rarity.toLowerCase()}</b> deskling only surfaces once a day. A new trio surfaces in <b>${untilReset()}</b>.`;
        });
      }
      el<HTMLButtonElement>('lose-back').onclick = () => onBack();
    },
    // The rules get their OWN SCREEN, once, before the first hunt.
    //
    // They used to be four pills floating over the desk WHILE you played, which is the worst
    // of both worlds: they cover the very thing they are describing, and they ask you to read
    // four rules at the exact moment you finally want to start rummaging. A player who is
    // already dragging things is not reading your UI.
    //
    // The stakes are the point — knocking things off the desk is the ONLY way to lose, and a
    // first-timer has no way to know that until it happens to them. The heart count is quoted
    // from the real heart rack (`heartMax`), never hardcoded: START_LIVES has moved twice.
    showHowTo(onDone) {
      stopCountdown();
      hide(intro);
      hide(hud);
      hide(journal);
      hide(lose);
      const n = heartMax === 1 ? 'one thing' : `${numberWord(heartMax)} things`;
      howtoSteps.innerHTML = [
        ['Read the clue', 'It tells you roughly where on the desk to look — never exactly what to look for.'],
        ['Dig through the desk', 'Drag things aside. Lift the piles apart. The desk is real: things shove, topple and stack.'],
        ['Spot it, then tap it', "It's small, and it takes the colour of whatever it's hiding behind. Nothing will point it out for you."],
        ['Mind the edges', `Knock ${n} off the desk and it gets away. So does running the clock out.`],
      ]
        .map(([title, body]) => `<li><b>${title}</b><span>${body}</span></li>`)
        .join('');
      show(howto);
      howtoBtn.onclick = () => {
        sfx.page();
        hide(howto);
        onDone();
      };
    },
  };

  // Wired after `api` exists so they can raise onPause, which game.ts owns.
  dexBtn.onclick = () => {
    sfx.page();
    hide(intro);
    show(dex);
    dex.scrollTop = 0;
    api.onPause(true); // freeze the desk: a live scene makes this list scroll badly
    const left = SPECIES.length - currentCollection.length;
    dexCount.textContent = `${currentCollection.length} of ${SPECIES.length} desklings found`;
    dexBody.innerHTML = dexGrid(currentCollection, currentTargets);
    // The index is only ever filled by the DAILY trio, so the honest thing to tell a
    // player staring at empty slots is when they can next act on them — to the minute.
    countdown(() => {
      dexFoot.textContent =
        left === 0
          ? `Every deskling on the desk, found. Nothing left hiding — but a new trio surfaces in ${untilReset()}.`
          : `Only the daily trio can be added to the index — practice hunts don't count. ${left} still hiding; a new three surface in ${untilReset()}.`;
    });
  };
  el<HTMLButtonElement>('dex-back').onclick = () => {
    sfx.page();
    stopCountdown();
    hide(dex);
    api.onPause(false);
    if (lastIntro) lastIntro();
  };

  // The rules stay REACHABLE. They're shown once on the first launch, and a player who comes
  // back a week later (or skimmed them) has no other way to find out that knocking things off
  // the desk is what loses the hunt. Same re-show-the-intro trick as the Dex's Back button.
  el<HTMLButtonElement>('howto-link').onclick = () => {
    sfx.page();
    api.showHowTo(() => {
      if (lastIntro) lastIntro();
    });
  };

  return api;
}
