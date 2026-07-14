import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { PAL } from './palette';
import { Category, Rarity, Region, Species } from './critters';
import { sfx } from './audio';

type Ease = (t: number) => number;
const easeOutBack: Ease = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeOutCubic: Ease = (t) => 1 - Math.pow(1 - t, 3);

type Vec3Like = { x: number; y: number; z: number };
type Tween = { target: Vec3Like; fromX: number; fromY: number; fromZ: number; toX: number; toY: number; toZ: number; t: number; dur: number; ease: Ease; onDone?: (() => void) | undefined };
// Colliders are described in the same local frame as the visual builders
// (y = 0 at the desk-contact point), so a prop's physics shape can be authored
// to match what you see — round things get cylinders/spheres, not boxes.
type BoxCol = { t: 'box'; hx: number; hy: number; hz: number; x?: number; y?: number; z?: number };
type CylCol = { t: 'cyl'; rt: number; rb: number; h: number; seg?: number; x?: number; y?: number; z?: number };
type SphCol = { t: 'sph'; r: number; x?: number; y?: number; z?: number };
type Collider = BoxCol | CylCol | SphCol;
type PhysSpec = { hx: number; hy: number; hz: number; mass: number; cols?: Collider[] };
type SpotKind = 'clutter';
// The two ways a hunt ends badly. They read very differently to the player — one is
// "you were careless", the other is "you were too slow" — so the lose screen says which.
export type LoseReason = 'wrecked' | 'timeout';
// `hy` is the prop's half-height. The BODY origin sits at the prop's centre (so
// the centre of mass is in the middle and it topples honestly), while the VISUAL
// group's origin is at its base — hence every mesh sync offsets down by hy.
// hx/hy/hz are the prop's half-extents, copied off its PhysSpec at registration.
// They must live HERE, not on group.userData: register() overwrites userData with
// {kind, category}, so userData.phys is gone by the time anything wants to read it.
// baseX/baseZ are the AUTHORED position; homeX/homeZ are where the prop actually rests
// under the current layout. They differ in portrait, where the desk is re-spaced narrower
// and deeper to fit a phone frame (see relayout). The authored position stays the source
// of truth so the transform is always applied to the original, never compounded.
// `deskY` is the prop's resting height measured from the DESK, before the mat's thickness
// is added. Kept separately because the mat is a real collider: a prop resting over it must
// spawn on TOP of it, and the portrait re-space slides props on and off the mat, so the lift
// has to be recomputed rather than baked in at authoring time.
// `id` names the prop so the PORTRAIT layout can address it (see PORTRAIT_POS). Landscape
// needs no ids — it is the authored layout — but portrait is a SECOND authored layout, and a
// re-space keyed on anything but a stable name (array index, build order) breaks silently the
// first time someone inserts a prop.
type Prop = { id: string; group: THREE.Group; body: CANNON.Body; hx: number; hy: number; hz: number; baseX: number; baseZ: number; deskY: number; homeX: number; homeY: number; homeZ: number; homeRotY: number; canHide: boolean; category: Category; region: Region; tint: number; fallen: boolean; interact?: () => void };

// A world-space AABB of one collider shape. Used by the portrait re-space to separate props
// by what they ACTUALLY collide with — see colliderBoxes().
type Box = { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };

// Which third of the desk a prop lives in — the clue names one of these, so the
// player rummages a neighbourhood rather than checking two named objects.
function regionOf(x: number): Region {
  if (x < -2.2) return 'left';
  if (x > 2.2) return 'right';
  return 'middle';
}

// The colour of a prop's biggest mesh — what the critter tints toward when it
// hides on/behind it, so it reads as part of the clutter rather than a sticker.
function dominantColor(group: THREE.Group): number {
  let best = 0;
  let color = 0x8a7f6d;
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const mat = m.material as THREE.MeshStandardMaterial;
    if (!mat || !mat.color) return;
    m.geometry.computeBoundingSphere();
    const r = m.geometry.boundingSphere ? m.geometry.boundingSphere.radius : 0;
    if (r > best) {
      best = r;
      color = mat.color.getHex();
    }
  });
  return color;
}

// The desk is far more crowded now, so props tumble off the edge much more often
// through no real fault of the player. 3 hearts evaporated; 5 keeps the stakes
// without punishing you for using the physics the game is built around.
const START_LIVES = 3;
const DESK_TOP = 0.25;
// The desk mat is a real static collider, not just paint on the desk — without one,
// a dragged sheet of paper slid straight through it. Props whose centre sits over
// the mat therefore spawn on TOP of it (see onMat), or they'd start 0.06 inside it
// and get shoved out on physics step 1.
const MAT_H = 0.06;
const MAT_TOP = DESK_TOP + MAT_H;
// The mat's AUTHORED placement — the landscape desk. Portrait moves and deepens it (see
// `applyDeskShape`), so nothing may read these directly: the live values are the `mat*`
// fields. A prop is seated relative to where the mat ACTUALLY is, and on a phone that is a
// different place.
const MAT_CX0 = 0.1;
const MAT_CZ0 = 1.35;
const MAT_HX0 = 3.1;
const MAT_HZ0 = 1.4;

// The two desk shapes.
//
// A phone frame is TALL and the landscape desk is wide and shallow (16 x 7.2), so fitting
// its width shoves the camera back until the desk is a strip in a sea of dead wall. The
// portrait desk is therefore genuinely DEEPER THAN IT IS WIDE: depth projects onto screen
// height, which is the axis a tall frame has to spare.
const DESK_L = { hx: 8, hz: 3.6 };
// The portrait desk is sized to the PROPS — its edges sit just outside the outermost one.
//
// It was 5.0 half-wide while the props only reached 3.54, which left **1.46 units of bare desk**
// on each side before the edge lip. That is not cosmetic: knocking a prop off the desk is the
// only way to lose a life, so an apron of empty desk between the clutter and the edge quietly
// disables the entire lives mechanic on a phone. You shove something and it just... stops, out
// in the middle of nowhere, against a barrier you cannot see. The desk has to end where the
// stuff ends.
//
// Depth is sized the same way, but it also has to CONTAIN the re-spaced props with room for the
// relaxation (which prefers to resolve in z — see Z_BIAS) to put what it moves. Too shallow and
// the props press against the clamp, which silently forces the overlaps back into x.
const DESK_P = { hx: 4.1, hz: 7.2 };
// How the props re-space into the portrait desk. MEASURED, not guessed (spec:
// 2026-07-13-portrait-desk-and-clue-design.md) — at 500x828 this takes the props from 84% x
// 35% of the frame to 92% x 71%, and makes them ~48% bigger.
//
// **KX is the prop-size dial; KZ is the frame-fill dial.** Narrowing x is what makes props
// bigger (it is the width that sets the camera distance); the extra depth costs ~nothing in
// prop size and buys the vertical fill.
//
// **Do not narrow KX further — it BACKFIRES.** Past ~0.45 the measurements get worse, not
// better: a deeper desk swings the front row toward the camera, front-of-desk props project
// WIDEST, and the fit retreats to hold them, undoing the squeeze. (KX 0.35 measured 235px
// and 69% width; KX 0.30 measured 209px and 54%. The optimum is real.)
const PORTRAIT_KX = 0.45;
const PORTRAIT_KZ = 1.9;

// THE PORTRAIT DESK IS AUTHORED, NOT SCALED.
//
// Scaling the landscape desk by (KX, KZ) keeps every prop's relative ORDER but destroys what
// the arrangement MEANS. The mouse (authored x 2.9) lands at 1.3 — inside the keyboard's own
// footprint, since the keyboard is 3.9 wide and centred — so the relaxation has to fling it
// somewhere arbitrary. The whole left column (books, tissue, notebook, canister) collapses in
// under the monitor. The result is a desk nobody would ever set up: a heap, not a workstation.
//
// So portrait is its own layout, in THREE COLUMNS, each spread down the axis a tall frame has
// in abundance (depth), which is also the axis a real desk is organised along:
//
//        LEFT             MIDDLE                RIGHT
//        stationery       the workstation       the warm lamp corner
//   -z   canister         monitor               plant / lamp
//    |   frame            jar                   speaker
//    |   books            headphones            clock / jar
//    |   notebook         sheets / usb          bottle / mug
//    |   pen / eraser     sticky pad            coaster
//    |   marker           ---- THE MAT ----     ---- THE MAT ----
//    |                    KEYBOARD              MOUSE
//   +z   tissue / phone   duck / rubik          banana / cactus / can
//        (nearest the player)
//
// The monitor sits at the BACK (z -5.5) and the keyboard+mouse at the FRONT (z 2.8), a full 8
// units apart — you sit at a desk, you don't sit on it. The mat is under the keyboard AND the
// mouse, where a mat goes.
//
// TWO RULES, both load-bearing:
// 1. **A prop must stay in its REGION.** `region` comes from the AUTHORED landscape x and is
//    never recomputed, and the day's clue points at a region via a landmark ("the cold light
//    from the window" = left). Move a left prop to the right of the desk here and the clue
//    silently starts lying. Left props keep x <= -1.7, right props x >= +1.7. (Verified by
//    `regionOf` against every entry — see the layout check in the spec.)
// 2. **Keep |x| + hx under ~3.6.** The widest prop sets the camera distance, so one prop
//    reaching wide shrinks the whole desk for everyone. The books (hx 1.3) are the binding
//    constraint on the left, the mug/clock on the right.
// Every entry is also held to **|x| + hx <= ~3.4**. The widest prop sets the camera distance
// for the WHOLE desk, so one prop reaching out shrinks everything. The BOOKS are the binding
// constraint (hx 1.3 — nothing else is close), which is why they sit nearer the middle than
// the rest of the left column, and why the headphones are pushed well clear of them in DEPTH:
// overlap the two and the relaxation resolves it sideways, dragging the books out to 3.96 and
// costing every prop on the desk ~15% of its size. (Measured; it is not a rounding error.)
const PORTRAIT_POS: Record<string, [number, number]> = {
  // --- middle: the workstation, back to front ---
  //
  // The monitor sits FORWARD of the back wall, not against it. Pushed all the way back (z -5.5)
  // it read as a distant little screen at the top of a phone frame; the desk's hero object was
  // the least present thing on it. At -4.3 it has weight.
  //
  // Nothing else can share its z band: it is 3.9 wide (hx 1.95) and centred, so it occupies the
  // ENTIRE middle column. The headphones and the jar therefore go BEHIND it, into the strip
  // between the monitor and the back wall — which also makes them two genuinely good hiding
  // places, since the monitor blocks the view of them.
  monitor: [0, -4.3],
  headphones: [-0.95, -6.3],
  jarGreen: [1.2, -6.3],
  sheet0: [1.05, -1.5], sheet1: [1.12, -1.42], sheet2: [1.0, -1.58], sheet3: [1.08, -1.5],
  usb: [0.2, -0.5],
  stickyPad: [-0.95, -0.3],
  keyboard: [0, 2.8],
  duck: [-0.8, 5.6],
  rubik: [0.9, 5.6],

  // --- left: books and stationery ---
  canister: [-2.7, -5.7],
  frame: [-2.6, -4.4],
  book0: [-2.05, -2.4], book1: [-1.98, -2.32], book2: [-2.1, -2.48],
  notebook: [-2.6, -0.5],
  penHolder: [-2.6, 0.7],
  eraser: [-2.7, 1.5],
  markerBlue: [-2.75, 2.3],
  tissue: [-2.5, 4.9],
  phone: [-2.5, 6.2],

  // --- right: the warm, lamp-lit corner ---
  //
  // THE LAMP MUST SIT IN FRONT OF THE SPEAKER. It is the hero light — the whole scene is "one
  // desk lamp in a dark room" — so if anything tall stands between it and the camera, the bulb
  // is hidden and the desk loses its warm source entirely. That is exactly what happened when
  // the monitor came forward and squeezed the back of the desk: the lamp ended up behind the
  // speaker at z -5.04 and the glow simply vanished from the frame. Tall props (the speaker,
  // the plant) go BEHIND it, toward the wall.
  plant: [2.6, -6.4],
  speaker: [2.6, -5.2],
  lamp: [2.85, -3.4],
  clock: [2.95, -2.0],
  jarWarm: [2.9, -1.0],
  markerRed: [1.85, -1.7],
  bottle: [2.6, -0.1],
  mug: [2.9, 0.9],
  coaster: [2.3, 1.6],
  mouse: [2.8, 2.8],
  banana: [2.7, 4.7],
  cactus: [2.8, 5.8],
  can: [2.4, 6.5],
};
// The mat follows the keyboard and the mouse — it is what they sit on. Sized to hold BOTH
// (keyboard spans x -1.95..1.95, mouse reaches 3.2) and nothing else: every other prop is
// authored clear of this box, so the un-straddle pass has nothing to do (a prop half-on the
// mat balances on a 0.06 step and rolls off).
const MAT_P = { cx: 0.5, cz: 2.8, hx: 2.9, hz: 1.15 };

// Collision groups. The edge lips keep ordinary rummaging on the desk, but they must
// NOT fence in the thing in your hand — you're allowed to carry a prop over the edge
// and drop it (that's the choice that costs a life). So a HELD prop stops colliding
// with the lips (mask drops G_LIP) and gets them back on release. Props still can't
// be *shoved* through a lip by their neighbours, which is what the lips are for.
const G_PROP = 1;
const G_LIP = 2;
const MASK_FREE = G_PROP; // held: ignores the lips
const MASK_PENNED = G_PROP | G_LIP; // at rest: the lips contain it
// How far the critter's colour blends toward whatever it's hiding on. Partial on
// purpose: a full match is invisible, not camouflaged. If hunts start feeling
// unfair, turn THIS down first — it's the cheapest difficulty dial.
const CAMO_MIX = 0.45;
// Top speed the held prop chases the cursor at. Bounded so a fast flick can't
// tunnel a prop through its neighbours in a single step.
const DRAG_SPEED = 15;
// How far PAST the desk edge you may carry a held prop, added to the LIVE desk half-extents
// (see onMove — never hardcode these as absolute coordinates, or the portrait desk gets an
// invisible wall). The front gets the most overhang because dropping a prop off the front is
// the one deliberate way to spend a life; the back is stingiest because a 1.4-tall back WALL
// stands there, so there is nothing to carry it off.
const OVER_X = 1.0;
const OVER_BACK = 0.8;
const OVER_FRONT = 1.6;
// How fast a held prop can climb ONTO something it's carried over. Only ever used
// upward — a held prop is never driven downward (gravity does that), because a
// forced descent rams it through whatever is underneath.
const CLIMB_SPEED = 6;
// How fast a held prop may SINK toward its support. Deliberately slow: a fast forced
// descent rams the prop through whatever is beneath it (the solver can't push back
// against a velocity that's overwritten every frame). Gentle, and contacts resolve.
const DROP_SPEED = 2;
// The highest surface a held prop may be carried onto. Sits just above the tallest
// clutter you can legitimately set something down on (the book stack tops out ~1.07,
// the bottle ~1.15) and below the monitor.
//
// Without it, the monitor is a ladder: its housing collider's top face is at y≈4.15
// and its neck's at 1.85, so dragging anything into the screen made it ride up the
// stand instead of bumping into it. The monitor is scenery you collide with, not
// furniture you stack on.
const MAX_CARRY_Y = DESK_TOP + 1.05;
// A held prop hovers this far above whatever it's resting on — you PICK IT UP, you
// don't scrape it along. Without the lift, a book dragged off the top of a pile
// stays in contact with the book beneath and friction drags the whole stack with it
// (the stack "won't come apart"). It also just feels better: the prop separates from
// the desk when you take hold of it, and drops back when you let go.
const GRAB_LIFT = 0.12;
// Difficulty by tier. `limit` is a HARD TIME LIMIT, per attempt — run it out and the
// deskling escapes.
//
// The clock now RAMPS DOWN as the tier goes up (2min / 90s / 60s) while the critter also
// gets smaller: a Legendary is 60 seconds, one shot a day, with no hint of any kind. That
// is deliberate and it is brutal — the user chose the full stack knowing most players will
// never fill the Legendary row of the index. If playtesting says it's TOO brutal, raise
// `Legendary.scale` before you touch the clock; the clock is the feature.
//
// There is no `hint` field any more. A gold pin used to float in over the critter partway
// through, which quietly cancelled the countdown: if the game eventually shows you where
// it is, running out of time costs nothing and the timer is decoration. The pin now only
// appears on the DEFEAT reveal (`revealDefeat`), i.e. after you have already lost.
const DIFF: Record<Rarity, { scale: number; limit: number }> = {
  Common: { scale: 0.46, limit: 120 },
  Rare: { scale: 0.4, limit: 90 },
  Legendary: { scale: 0.34, limit: 60 },
};
// The clock starts ticking audibly in the last 10s, and the music ducks under 15s so the
// ticks cut through. That is the only warning left now the hint pin is gone.
const TICK_FROM = 10;
const URGENT_FROM = 15;

// How far the camera drifts toward the cursor (the parallax roam). `cur` runs -1..1, so
// these are the maximum offsets from the resting camera.
//
// **The camera fit solves against this envelope** (`fitCamera`), not just the resting
// view. Fitting only the resting view is not enough: the roam is a big angular sweep at
// this distance, so a prop comfortably on screen at rest slides off the edge the moment
// the player moves the pointer — and a prop off-frame is a hiding spot they cannot see or
// reach. If you change these numbers, the fit follows automatically; that's the point of
// them being here instead of inline.
// Deliberately SMALL. The roam and the framing are in direct competition: every unit of
// parallax is a unit the camera must retreat to keep the desk's edges on screen through
// the sweep. The old roam (posX 1.1 / lookX 2.0) forced the camera back to z≈13, which
// turned a close, tactile desk into a distant diorama filling 64% of the frame.
// A close desk you can read beats a parallax you barely notice.
const ROAM = { posX: 0.45, posY: 0.22, lookX: 0.7, lookY: 0.5 };
// Below this y a prop has clearly left the desk (top at DESK_TOP) — count it as
// fallen once (costing a life), then let it rest on the floor. It stays down.
const FALL_Y = -0.8;

// A fixed-camera 3D workstation with light rigid-body physics (cannon-es): props
// collide (no clipping) and can be shoved and knocked off the desk (costing a
// life). The critter is a non-physics occluder that stays put — you rummage the
// props to expose it, then click it. All geometry authored here.
export class DeskGame {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane();
  private readonly dragPoint = new THREE.Vector3();
  private readonly worldPos = new THREE.Vector3();

  // Close and low: the desk surface fills the frame and the props read big and
  // tactile. A low angle also makes tall props occlude MORE, which serves the
  // hiding. Keep the roam multipliers in update() small to match — at this
  // distance a little camera movement is a lot of angular sweep, and too much
  // would let the player peek behind cover without moving anything.
  private readonly camBasePos = new THREE.Vector3(0, 5.8, 8.4);
  private readonly camBaseLook = new THREE.Vector3(0, 0.55, -1.3);
  // Every prop's corners — the points the camera fit must keep on screen. Measured from
  // the real props after layout (see computeFitPoints), never hardcoded, so re-spacing the
  // desk can't silently crop a hiding spot off the edge of the frame.
  private fitPoints: THREE.Vector3[] = [];
  // Which desk shape the frame WANTS (portrait = narrow + deep), and which one is actually
  // applied. They can differ mid-hunt: re-spacing the desk while a critter is hidden would
  // move the prop it is tucked behind, either exposing it or swallowing it. So a pending
  // layout change waits for the next start().
  private portraitLayout = false;
  private layoutApplied: boolean | null = null;
  // How much of the parallax roam is in play. The camera fit has to hold every prop on
  // screen across the WHOLE roam envelope, so the roam is paid for in camera distance:
  // measured on a phone, the desk reached only 0.84 of the frame at rest purely to leave
  // room for a sweep that portrait barely uses (there is no hover on touch — the camera
  // only follows a finger mid-drag). Trading most of it away buys a much closer desk,
  // which is the better deal on the screen where the desk is smallest.
  private roamScale = 1;
  // The desk's LIVE shape, and the mat's live placement. Both are orientation-dependent
  // (`applyDeskShape`), so nothing may read the authored `DESK_L`/`MAT_*0` values directly:
  // on a phone the desk is a different size and the mat is in a different place, and a prop
  // seated against the wrong one is a prop balanced on a step or hanging off an edge.
  private deskHX = DESK_L.hx;
  private deskHZ = DESK_L.hz;
  private matCX = MAT_CX0;
  private matCZ = MAT_CZ0;
  private matHX = MAT_HX0;
  private matHZ = MAT_HZ0;
  // Everything welded to the desk's shape, kept so a reshape can move it: the static desk
  // body, the four edge lips, the mat (a REAL collider, not paint), and the visual furniture
  // (top/edge/cabinet/legs/pedestal, scaled as one group).
  private deskBody!: CANNON.Body;
  private lipBodies: CANNON.Body[] = [];
  private matBody!: CANNON.Body;
  private matMesh!: THREE.Mesh;
  private deskFurniture!: THREE.Group;

  private aimX = 0;
  private aimY = 0;
  private curX = 0;
  private curY = 0;

  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, -13, 0) });
  private props: Prop[] = [];
  private deskOccluder: THREE.Mesh | null = null;
  private grabbed: Prop | null = null;
  private readonly tmpQuat = new CANNON.Quaternion();
  private readonly tmpOff = new THREE.Vector3();
  private readonly tmpCam = new THREE.Vector3();
  // Bodies currently stacked on top of the grabbed prop. Excluded from its support
  // raycast so it doesn't try to climb its own passengers.
  private carried: Set<CANNON.Body> = new Set();
  private grabOffX = 0;
  private grabOffZ = 0;
  private dragTX = 0;
  private dragTZ = 0;
  // Tap-vs-drag: a quick tap "uses" an interactive item; a drag rummages it.
  private downX = 0;
  private downY = 0;
  private dragging = false;

  // Interactive-item + juice state.
  private keyLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private fillLight!: THREE.DirectionalLight;
  private lampLight: THREE.PointLight | null = null;
  private lampBulbMat: THREE.MeshStandardMaterial | null = null;
  private lampOn = true;
  private lightLevel = 1;
  private lightTarget = 1;
  private readonly baseKey = 1.45;
  private readonly baseHemi = 0.22;
  private readonly baseFill = 0.42;
  // Kept modest ON PURPOSE: the lamp sits inches from the desk, so decay-2
  // falloff means a high intensity blows out its immediate neighbours into a
  // white blob long before it lights the far side. Reach comes from `distance`,
  // and the far side is the fill's job — not this light's.
  private readonly baseLamp = 6.6;
  private readonly baseBulb = 0.16;
  private phoneCanvas: HTMLCanvasElement | null = null;
  private phoneTex: THREE.CanvasTexture | null = null;
  private screenMat: THREE.MeshStandardMaterial | null = null;
  private screenPulse = 0;
  private mugProp: Prop | null = null;
  private mugSpilled = false;
  private steamT = 0;
  private ephemera: THREE.Object3D[] = [];
  // Transform holders for the keycaps, NOT meshes — the caps are instances of one InstancedMesh
  // (see buildKeyboard). The tweens animate these; syncKeys() copies them into the instances.
  private keyKeys: THREE.Object3D[] = [];
  private keyMesh: THREE.InstancedMesh | null = null;
  private keyboardBody: CANNON.Body | null = null;
  private typedText = '';
  private currentClue = '';
  private plantFoliage: THREE.Group | null = null;
  private speakerCones: THREE.Mesh[] = [];

  private critter!: THREE.Group;
  private critterBody: THREE.Mesh | null = null;
  private critterAntennae: THREE.Group | null = null;
  private critterEyes: THREE.Mesh[] = [];
  private blinkT = 3;
  // Countdown audio state: the last whole second we ticked on, and whether the music is
  // currently ducked. Both reset per attempt in start().
  private lastTick = 0;
  private urgent = false;
  // TWO clocks, and they must stay separate.
  //
  // `elapsed` is the TOTAL across every attempt — it's what gets ranked and what the
  // journal reports, so wrecking the desk and retrying still costs you (see start()'s
  // carryClock). `attempt` is the per-attempt countdown and RESETS on every retry.
  //
  // If the time limit ran off `elapsed` instead, a carried-over clock could hand you a
  // retry that's already expired — an unwinnable hunt. The retry has to be playable; it
  // just must not be free.
  private attempt = 0;
  private limit = 90;
  private critterBaseScale = 0.5;
  private readonly focus = new THREE.Vector3();
  private readonly focusCam = new THREE.Vector3();
  private readonly lookMix = new THREE.Vector3();
  private foundT = 0;
  private tweens: Tween[] = [];
  private screenCanvas!: HTMLCanvasElement;
  private screenTex!: THREE.CanvasTexture;

  private species!: Species;
  // 'revealed' = the hunt was lost and we're showing the player where it was hiding.
  // It reuses the 'found' camera ease, but nothing is catchable in it.
  private state: 'idle' | 'searching' | 'found' | 'revealed' = 'idle';
  private elapsed = 0;
  private lives = START_LIVES;
  private hintMark: THREE.Mesh | null = null;
  private moved = new Set<Prop>();
  private moves = 0;

  // Exposed so a LOST one-shot hunt can be reported with the time and moves it burned.
  get movesSoFar(): number {
    return this.moves;
  }

  get elapsedMs(): number {
    return this.elapsed * 1000;
  }

  onTick: (ms: number) => void = () => {};
  onMoves: (n: number) => void = () => {};
  onLose: (sp: Species, reason: LoseReason) => void = () => {};
  // Set while a SCROLLING overlay (the index) is up. The desk keeps stepping 40+
  // physics bodies and re-running shadows + the bloom composer every frame otherwise,
  // which competes with the scroll for the same 16ms and makes it stutter badly
  // (measured: 33 of 120 frames over 20ms, worst 83ms). Nothing behind the index needs
  // to move. The last rendered frame stays on the canvas, so the desk is still there.
  paused = false;
  onLives: (n: number, max: number) => void = () => {};
  onStatus: (msg: string) => void = () => {};
  onCaught: (species: Species, moves: number, ms: number) => void = () => {};

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // DON'T bother freezing the shadow map (`shadowMap.autoUpdate = false`, refreshed only when
    // a prop is awake). It looks like an obvious win — the desk is static most of the time —
    // and it was TRIED and MEASURED: 21.9 fps frozen vs 23.0 fps re-rendering every frame, i.e.
    // no gain at all, plus a real risk of a shadow left behind where a prop used to be.
    // The shadow pass is not where the frame goes. DRAW CALLS are (see `mergeGeometries` in the
    // prop builders): the main scene pass was 33.8ms of a 42ms frame while the physics was
    // 1.2ms, and the scene was submitting 362 draw calls.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(PAL.bg);
    this.scene.fog = new THREE.Fog(PAL.bg, 20, 42);

    this.camera = new THREE.PerspectiveCamera(44, 1, 0.1, 100);
    this.camera.position.copy(this.camBasePos);
    this.camera.lookAt(this.camBaseLook);

    this.world.allowSleep = true;
    const cm = this.world.defaultContactMaterial;
    // Tried dropping this to 0.28 to make stacks separate more easily; it made things
    // WORSE (a pulled book dragged its neighbours further, and piles rested less
    // solidly). Stacks coming apart is GRAB_LIFT's job — the held prop lifts clear of
    // what it was sitting on, so there's no contact left to drag anything.
    cm.friction = 0.42;
    // No bounce: restitution re-energises resting contacts and is the main
    // source of pile "buzz". Liveliness comes from scatter velocity + knock SFX.
    cm.restitution = 0.0;
    // Firm but slightly relaxed contacts so piles rest solid without buzzing.
    cm.contactEquationStiffness = 1e8;
    cm.contactEquationRelaxation = 4;
    cm.frictionEquationStiffness = 1e8;
    cm.frictionEquationRelaxation = 4;
    const gs = new CANNON.GSSolver();
    gs.iterations = 20;
    gs.tolerance = 0.001;
    // SplitSolver keeps stacked/piled contacts stable (no jitter creep).
    this.world.solver = new CANNON.SplitSolver(gs);
    this.deskBody = new CANNON.Body({ type: CANNON.Body.STATIC });
    this.deskBody.addShape(new CANNON.Box(new CANNON.Vec3(DESK_L.hx, 0.25, DESK_L.hz)));
    this.world.addBody(this.deskBody);
    // Physics floor at the visual floor height (y=-3.7): props knocked off the
    // desk fall here and stay down instead of dropping into the void.
    const floor = new CANNON.Body({ type: CANNON.Body.STATIC });
    floor.addShape(new CANNON.Box(new CANNON.Vec3(30, 0.5, 22)));
    floor.position.set(0, -4.2, 0);
    this.world.addBody(floor);
    this.buildLips();

    this.addLights();
    this.buildRoom();
    this.buildDesk();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Enough to make the bulb and screen glow, with the threshold high enough
    // that lamp-lit props don't smear into the bloom along with them.
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.34, 0.6, 0.86));
    this.composer.addPass(new OutputPass());

    this.renderer.domElement.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    // Must precede resize(): the camera fit is solved against these points.
    this.computeFitPoints();
    this.resize();
  }

  // ---- materials & primitives -------------------------------------------

  private matte(c: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0.0 });
  }
  private plastic(c: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, metalness: 0.08 });
  }
  private metal(c: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, roughness: 0.38, metalness: 0.85 });
  }
  private wood(c: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, roughness: 0.72, metalness: 0.0 });
  }
  private ceramic(c: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, roughness: 0.28, metalness: 0.0 });
  }
  private glow(c: number, intensity: number): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: intensity, roughness: 0.5 });
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material, cast = true): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = true;
    return m;
  }
  private rbox(w: number, h: number, d: number, mat: THREE.Material, r = 0.05): THREE.Mesh {
    return this.mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, Math.min(w, h, d) / 2 - 0.001)), mat);
  }
  private cyl(rt: number, rb: number, h: number, mat: THREE.Material, seg = 20): THREE.Mesh {
    return this.mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  }

  // Three sources, no fake sun. The desk is lit by a lamp in a dark room, so the
  // *colour contrast* does the work (warm pool vs cool screen vs blue moon) —
  // not overall brightness. Raising the ambient to "see better" is what made
  // this read as murk instead of night; don't.
  private addLights(): void {
    // Warm floor bounce only. The sky term is nearly dead — the room is dark.
    this.hemiLight = new THREE.HemisphereLight(0x5b6480, 0x2a1d12, this.baseHemi);
    this.scene.add(this.hemiLight);

    // The "key" is NOT a sun — it's the lamp's shadow-caster. It sits at the
    // lamp (up and to the right) and is coloured like the bulb, so shadows fall
    // away from the lamp and match its pool. A PointLight at the bulb would be
    // more physical but costs a 6-face cube shadow map — a mobile perf risk we
    // don't need to take for a fixed camera.
    const key = new THREE.DirectionalLight(0xffcf9a, this.baseKey);
    key.position.set(9, 10, -1.5);
    key.castShadow = true;
    // 1024 on touch hardware, 2048 on a desktop GPU. Even with the map frozen while the desk
    // rests (see shadowMap.autoUpdate), every rummage re-renders it, and on a phone a 2048 map
    // makes that re-render the most expensive thing in the frame — precisely at the moment the
    // player is dragging something and most wants it smooth. The shadows here are soft and
    // lamp-lit, not crisp, so half the resolution is not visible; the stutter was.
    const softHardware = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const shadowRes = softHardware ? 1024 : 2048;
    key.shadow.mapSize.set(shadowRes, shadowRes);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 44;
    key.shadow.radius = 6;
    key.shadow.bias = -0.0004;
    const s = 12;
    key.shadow.camera.left = -s;
    key.shadow.camera.right = s;
    key.shadow.camera.top = s;
    key.shadow.camera.bottom = -s;
    this.scene.add(key);
    this.keyLight = key;

    // Cool rim from the window side — the counter-colour that keeps the shadowed
    // left of the desk from going dead. Survives the lamp being switched off.
    const fill = new THREE.DirectionalLight(0x7f9ad0, this.baseFill);
    fill.position.set(-9, 5, 5);
    this.scene.add(fill);
    this.fillLight = fill;

    // Monitor glow: the cool source at the centre of the desk.
    const screenLight = new THREE.PointLight(0x6fb0d0, 7, 11, 2);
    screenLight.position.set(0, 2.2, 0.5);
    this.scene.add(screenLight);
  }

  // ---- room set dressing (no physics) ------------------------------------

  private buildRoom(): void {
    const wall = this.mesh(new THREE.PlaneGeometry(64, 32), this.matte(PAL.wall), false);
    wall.position.set(0, 8, -7.2);
    this.scene.add(wall);
    const trim = this.rbox(64, 0.7, 0.26, this.matte(PAL.wallTrim), 0.04);
    trim.position.set(0, -3.35, -7.05);
    trim.castShadow = false;
    this.scene.add(trim);
    const floor = this.mesh(new THREE.PlaneGeometry(64, 44), this.matte(PAL.floor), false);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -3.7;
    this.scene.add(floor);
    const rug = this.cyl(10.5, 10.5, 0.07, this.matte(PAL.rug), 40);
    rug.scale.z = 0.62;
    rug.position.set(0, -3.66, 1.5);
    rug.castShadow = false;
    this.scene.add(rug);

    // Window (off-left): a dim moonlit night, light spilling toward the desk.
    const win = new THREE.Group();
    const frame = this.rbox(4.6, 6.0, 0.3, this.matte(PAL.windowFrame), 0.05);
    win.add(frame);
    const sky = this.mesh(new THREE.PlaneGeometry(3.9, 5.3), this.glow(PAL.windowSky, 0.5), false);
    sky.position.z = 0.17;
    win.add(sky);
    const moon = this.mesh(new THREE.CircleGeometry(0.42, 24), this.glow(0xd8e2f2, 0.85), false);
    moon.position.set(1.05, 1.6, 0.18);
    win.add(moon);
    const barV = this.rbox(0.16, 5.4, 0.14, this.matte(PAL.windowFrame), 0.03);
    barV.position.z = 0.2;
    win.add(barV);
    const barH = this.rbox(4.0, 0.16, 0.14, this.matte(PAL.windowFrame), 0.03);
    barH.position.z = 0.2;
    win.add(barH);
    const sill = this.rbox(5.0, 0.22, 0.6, this.matte(PAL.windowFrame), 0.05);
    sill.position.set(0, -3.15, 0.2);
    win.add(sill);
    win.position.set(-10.2, 5.6, -7.15);
    this.scene.add(win);
    const moonlight = new THREE.PointLight(0x7d97c4, 3.2, 22, 2);
    moonlight.position.set(-9.5, 5.6, -4.8);
    this.scene.add(moonlight);

    // "Missing" poster (code-drawn) — a little lore on the wall.
    const posterTex = this.drawPoster();
    const poster = this.mesh(
      new THREE.PlaneGeometry(2.6, 3.5),
      // Faint self-light so it reads on the unlit side of the wall.
      new THREE.MeshStandardMaterial({ map: posterTex, emissive: 0xffffff, emissiveMap: posterTex, emissiveIntensity: 0.34, roughness: 0.9 }),
      false
    );
    poster.position.set(5.1, 5.6, -7.12);
    poster.rotation.z = -0.03;
    this.scene.add(poster);

    // Floating shelf with a couple of forgotten things.
    const shelf = new THREE.Group();
    const plank = this.rbox(4.6, 0.2, 1.1, this.wood(PAL.shelfWood), 0.05);
    shelf.add(plank);
    [0x8a4a3e, 0x3e5a78].forEach((c, i) => {
      const b = this.rbox(0.28, 1.15, 0.85, this.matte(c), 0.03);
      b.position.set(-1.5 + i * 0.34, 0.68, 0);
      b.rotation.z = i === 1 ? -0.16 : 0;
      shelf.add(b);
    });
    const pot = this.cyl(0.26, 0.2, 0.4, this.ceramic(0x8a6a52));
    pot.position.set(1.3, 0.3, 0);
    shelf.add(pot);
    const sprig = this.mesh(new THREE.ConeGeometry(0.16, 0.7, 6), this.matte(PAL.plantDark));
    sprig.position.set(1.3, 0.8, 0);
    shelf.add(sprig);
    shelf.position.set(9.6, 3.1, -6.55);
    this.scene.add(shelf);
  }

  private drawPoster(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 344;
    const x = c.getContext('2d')!;
    x.fillStyle = '#ddd2b8';
    x.fillRect(0, 0, 256, 344);
    x.strokeStyle = '#6a5c44';
    x.lineWidth = 6;
    x.strokeRect(10, 10, 236, 324);
    x.fillStyle = '#3a3226';
    x.textAlign = 'center';
    x.font = 'bold 30px Georgia, serif';
    x.fillText('HAVE YOU', 128, 62);
    x.fillText('SEEN IT?', 128, 96);
    // Critter silhouette: blob body, eye stalks, feet.
    x.fillStyle = '#4a4030';
    x.beginPath();
    x.arc(128, 195, 52, 0, Math.PI * 2);
    x.fill();
    for (const sx of [-18, 18]) {
      x.beginPath();
      x.moveTo(128 + sx * 0.6, 150);
      x.lineTo(128 + sx, 118);
      x.lineWidth = 7;
      x.strokeStyle = '#4a4030';
      x.stroke();
      x.beginPath();
      x.arc(128 + sx, 114, 9, 0, Math.PI * 2);
      x.fill();
    }
    for (const fx of [-24, 24]) {
      x.beginPath();
      x.ellipse(128 + fx, 248, 15, 10, 0, 0, Math.PI * 2);
      x.fill();
    }
    x.font = 'italic 19px Georgia, serif';
    x.fillText('last seen: my desk', 128, 292);
    x.font = 'bold 16px Georgia, serif';
    x.fillText('REWARD: one paperclip', 128, 318);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // The monitor "desktop": wallpaper + taskbar. Redrawn once per hunt — no per-frame cost.
  private drawScreen(clue: string): void {
    this.currentClue = clue;
    const c = this.screenCanvas;
    const x = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    // Dusk-gradient wallpaper.
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#20304f');
    g.addColorStop(0.65, '#3a3057');
    g.addColorStop(1, '#4a3a5e');
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
    // Soft moon + glow.
    const mg = x.createRadialGradient(150, 92, 6, 150, 92, 70);
    mg.addColorStop(0, 'rgba(235,240,250,0.95)');
    mg.addColorStop(0.28, 'rgba(220,228,245,0.55)');
    mg.addColorStop(1, 'rgba(220,228,245,0)');
    x.fillStyle = mg;
    x.beginPath();
    x.arc(150, 92, 70, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#e8edf8';
    x.beginPath();
    x.arc(150, 92, 24, 0, Math.PI * 2);
    x.fill();
    // Rolling hills.
    x.fillStyle = '#252040';
    x.beginPath();
    x.ellipse(140, h + 30, 320, 110, 0, Math.PI, 0);
    x.fill();
    x.fillStyle = '#1c1834';
    x.beginPath();
    x.ellipse(480, h + 40, 340, 96, 0, Math.PI, 0);
    x.fill();
    // A tiny deskling silhouette watching the moon.
    x.fillStyle = '#131024';
    x.beginPath();
    x.arc(388, 262, 17, 0, Math.PI * 2);
    x.fill();
    for (const sx of [-6, 6]) {
      x.strokeStyle = '#131024';
      x.lineWidth = 2.5;
      x.beginPath();
      x.moveTo(388 + sx * 0.6, 248);
      x.lineTo(388 + sx, 238);
      x.stroke();
      x.beginPath();
      x.arc(388 + sx, 236, 3, 0, Math.PI * 2);
      x.fill();
    }
    // Typed text (a little editor window) — grows as you tap the keyboard.
    if (this.typedText) {
      x.fillStyle = 'rgba(16,20,30,0.9)';
      x.fillRect(28, h - 92, 300, 54);
      x.strokeStyle = 'rgba(127,208,160,0.5)';
      x.lineWidth = 1;
      x.strokeRect(28, h - 92, 300, 54);
      x.fillStyle = '#7fd0a0';
      x.font = '17px monospace';
      x.textAlign = 'left';
      x.fillText(`> ${this.typedText}_`, 38, h - 58);
    }

    // Taskbar.
    x.fillStyle = 'rgba(14,15,24,0.92)';
    x.fillRect(0, h - 26, w, 26);
    ['#5a86c4', '#c4a15a', '#6aa06a', '#a06a92'].forEach((col, i) => {
      x.fillStyle = col;
      x.beginPath();
      x.arc(20 + i * 26, h - 13, 6, 0, Math.PI * 2);
      x.fill();
    });
    x.fillStyle = '#cfd4e0';
    x.font = '13px "Segoe UI", sans-serif';
    x.textAlign = 'right';
    x.fillText('9:41 PM', w - 12, h - 8);
    this.screenTex.needsUpdate = true;
  }

  // Create a dynamic body for a prop and wire it to its visual group. baseY lets
  // a prop start (and reset) above the desk — used for stacked props like books.
  private register(group: THREE.Group, kind: SpotKind, category: Category, canHide: boolean, baseY = DESK_TOP, deskY = DESK_TOP): Prop {
    const phys = group.userData.phys as PhysSpec;
    const x = group.position.x;
    const z = group.position.z;
    // Low damping so struck props actually tumble, roll, and skitter instead of
    // stopping dead — that's most of the "chaotic" feel.
    const body = new CANNON.Body({ mass: phys.mass, type: CANNON.Body.DYNAMIC, linearDamping: 0.15, angularDamping: 0.25 });
    // Let a settled prop sleep quickly so resting piles go perfectly still
    // instead of micro-vibrating forever. Collisions wake them again.
    body.allowSleep = true;
    body.sleepSpeedLimit = 0.15;
    body.sleepTimeLimit = 0.4;
    // Match colliders to the visual shape (cylinders/spheres for round props);
    // fall back to a single box sized from hx/hy/hz for the boxy ones.
    //
    // Colliders are authored in the VISUAL frame, where y is measured up from the
    // prop's base. They must be re-centred onto the body origin (hence `- hy`).
    // cannon-es has no centre-of-mass offset: the body origin IS the centre of
    // mass. Leaving the shapes stacked above the origin puts all the mass at the
    // prop's base and turns it into a weeble — tilt it and gravity generates a
    // restoring torque that stands it back up. That's what made knocked-over
    // props (worst on tall round ones: the bottle, the cactus) pop upright.
    const hy = phys.hy;
    const cols: Collider[] = phys.cols ?? [{ t: 'box', hx: phys.hx, hy, hz: phys.hz, y: hy }];
    for (const c of cols) {
      body.addShape(makeShape(c), new CANNON.Vec3(c.x ?? 0, (c.y ?? 0) - hy, c.z ?? 0));
    }
    body.position.set(x, baseY + hy, z);
    body.quaternion.setFromEuler(0, group.rotation.y, 0);
    body.collisionFilterGroup = G_PROP;
    body.collisionFilterMask = MASK_PENNED;
    body.addEventListener('collide', (e: { contact: CANNON.ContactEquation }) => {
      const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (v <= 1.6) return;
      const amt = Math.min(1, v / 9);
      if (body === this.keyboardBody) sfx.clack(amt);
      else sfx.knock(amt);
    });
    this.world.addBody(body);
    group.userData = { kind, category };
    // Capture the placement rotation NOW — group.rotation.y later reflects
    // whatever the physics tumbled it to, so we can't read "home" back off it.
    // `region` is derived from the AUTHORED x and never recomputed. The portrait layout
    // squeezes the desk inward, which would otherwise shuffle props across the left/
    // middle/right boundaries — and the clue names a region, so a prop that changes
    // region on a phone would make the day's clue point at the wrong end of the desk.
    const prop: Prop = { id: '', group, body, hx: phys.hx, hy, hz: phys.hz, baseX: x, baseZ: z, deskY, homeX: x, homeY: baseY, homeZ: z, homeRotY: group.rotation.y, canHide, category, region: regionOf(x), tint: dominantColor(group), fallen: false };
    this.props.push(prop);
    this.scene.add(group);
    return prop;
  }

  // Does this prop's FOOTPRINT touch the mat — not just its centre?
  //
  // Testing the centre is not enough and the difference is violent. The sheet pile is
  // 1.9 deep (hz 0.95) and sits just off the mat's front edge: its centre is clear of
  // the mat, but its body overlaps it. Spawned at DESK_TOP it starts 0.06 INSIDE the
  // mat, and the solver ejects it hard enough to scatter the entire desk — props four
  // units away were still drifting metres from home after three seconds.
  //
  // So anything that touches the mat at all is raised onto it. A prop that only grazes
  // the edge simply falls the 0.06 back onto the desk and settles.
  //
  // Reads the LIVE mat fields, never the authored `MAT_*0`: portrait moves and deepens the
  // mat, and seating a prop against a mat that isn't there is the bug this guards.
  private touchesMat(x: number, z: number, hx: number, hz: number): boolean {
    return Math.abs(x - this.matCX) < this.matHX + hx && Math.abs(z - this.matCZ) < this.matHZ + hz;
  }

  // The edge lips: low enough that a firm shove can still skitter a prop off the desk
  // (costing a life), high enough that ordinary rummaging keeps things on it. The back edge
  // stays tall so nothing vanishes behind the desk. Rebuilt on a reshape — a lip left at the
  // old desk's edge is either a wall through the middle of the desk or no wall at all.
  private buildLips(): void {
    for (const b of this.lipBodies) this.world.removeBody(b);
    this.lipBodies = [];
    const wall = (hx: number, hy: number, hz: number, x: number, z: number): void => {
      const b = new CANNON.Body({ type: CANNON.Body.STATIC });
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
      b.position.set(x, DESK_TOP + hy, z);
      b.collisionFilterGroup = G_LIP; // a held prop filters these out — see MASK_FREE
      this.world.addBody(b);
      this.lipBodies.push(b);
    };
    const { deskHX: hx, deskHZ: hz } = this;
    wall(0.2, 0.5, hz + 0.2, -(hx - 0.1), 0); // left lip
    wall(0.2, 0.5, hz + 0.2, hx - 0.1, 0); // right lip
    wall(hx, 0.5, 0.2, 0, hz + 0.1); // front lip (toward camera)
    wall(hx, 1.4, 0.2, 0, -(hz + 0.1)); // back wall (tall)
  }

  // Reshape the desk for the current orientation. EVERYTHING welded to the desk's shape has
  // to move together — the static body, the lips, the mat (collider AND mesh) and the visual
  // furniture — or the physics and the framing disagree about where the desk is.
  //
  // The furniture is SCALED as one group rather than rebuilt: it is pure scenery (the only
  // thing the raycast cares about is the top, and scaling a mesh raycasts fine), and a scale
  // cannot drift out of sync with the collider the way a second set of authored numbers can.
  private applyDeskShape(portrait: boolean): void {
    const d = portrait ? DESK_P : DESK_L;
    this.deskHX = d.hx;
    this.deskHZ = d.hz;

    // The mat MOVES with the re-space but is NOT RESIZED by it. The keyboard on it is a prop:
    // its POSITION is pulled in by KX and pushed back by KZ, but its SIZE is unchanged, so the
    // mat that has to hold it is unchanged too — it only has to follow it.
    //
    // Scaling the mat's depth by KZ (the obvious move, and my first one) is actively harmful:
    // it inflates the mat until half the desk overlaps its edge, and every prop that STRADDLES
    // the mat gets nudged clear by the un-straddle pass — often SIDEWAYS, which is precisely
    // the axis the re-space is trying to save. It quietly gave back a third of the squeeze.
    // Verified: with the mat merely moved, every prop lands cleanly on it or cleanly off it,
    // and the un-straddle pass has nothing to do.
    this.matCX = portrait ? MAT_P.cx : MAT_CX0;
    this.matCZ = portrait ? MAT_P.cz : MAT_CZ0;
    this.matHX = portrait ? MAT_P.hx : MAT_HX0;
    this.matHZ = portrait ? MAT_P.hz : MAT_HZ0;

    this.deskBody.shapes[0] = new CANNON.Box(new CANNON.Vec3(d.hx, 0.25, d.hz));
    this.deskBody.updateBoundingRadius();
    this.buildLips();

    this.matBody.shapes[0] = new CANNON.Box(new CANNON.Vec3(this.matHX, MAT_H / 2, this.matHZ));
    this.matBody.updateBoundingRadius();
    this.matBody.position.set(this.matCX, DESK_TOP + MAT_H / 2, this.matCZ);
    this.matMesh.scale.set(this.matHX / MAT_HX0, 1, this.matHZ / MAT_HZ0);
    this.matMesh.position.set(this.matCX, DESK_TOP + MAT_H / 2, this.matCZ);

    this.deskFurniture.scale.set(d.hx / DESK_L.hx, 1, d.hz / DESK_L.hz);
    this.scene.updateMatrixWorld(true);
  }

  private buildDesk(): void {
    // One group so the whole desk can be rescaled for portrait in a single place.
    this.deskFurniture = new THREE.Group();
    const top = this.rbox(16, 0.5, 7.2, this.wood(PAL.deskTop), 0.14);
    top.castShadow = false;
    // The desktop is also a raycast blocker, so clicks can't pass through it.
    top.userData.kind = 'desk';
    this.deskOccluder = top;
    this.deskFurniture.add(top);
    const edge = this.rbox(16, 0.2, 7.3, this.wood(PAL.deskEdge), 0.1);
    edge.position.y = -0.22;
    edge.castShadow = false;
    this.deskFurniture.add(edge);
    const cabinet = this.rbox(5, 3.4, 5, this.wood(PAL.cabinet), 0.08);
    cabinet.position.set(0, -1.95, 0);
    this.deskFurniture.add(cabinet);
    // Left side keeps its legs; the right side is a solid pedestal.
    for (const lz of [-3.0, 3.0]) {
      const leg = this.rbox(0.5, 3.4, 0.5, this.wood(PAL.leg), 0.06);
      leg.position.set(-6.9, -1.95, lz);
      this.deskFurniture.add(leg);
    }
    const pedestal = this.rbox(3.4, 3.3, 6.6, this.wood(PAL.cabinet), 0.06);
    pedestal.position.set(6.0, -1.95, 0);
    pedestal.castShadow = false;
    this.deskFurniture.add(pedestal);
    this.scene.add(this.deskFurniture);

    // The mat is a SOLID: a static body, not just a decal. Paper used to slide
    // through it. Its top is MAT_TOP, and anything standing on it spawns there.
    // It is NOT part of deskFurniture — the desk scales, the mat does not, because the
    // keyboard that sits on it keeps its size.
    this.matMesh = this.rbox(MAT_HX0 * 2, MAT_H, MAT_HZ0 * 2, this.matte(PAL.deskMat), 0.08);
    this.matMesh.position.set(MAT_CX0, DESK_TOP + MAT_H / 2, MAT_CZ0);
    this.matMesh.castShadow = false;
    this.scene.add(this.matMesh);
    this.matBody = new CANNON.Body({ type: CANNON.Body.STATIC });
    this.matBody.addShape(new CANNON.Box(new CANNON.Vec3(MAT_HX0, MAT_H / 2, MAT_HZ0)));
    this.matBody.position.set(MAT_CX0, DESK_TOP + MAT_H / 2, MAT_CZ0);
    this.world.addBody(this.matBody);

    // A prop standing on the mat rests on MAT_TOP, not the desk — the mat is a real
    // collider now, so spawning it at DESK_TOP would bury it 0.06 inside the mat and
    // the solver would fire it out on step 1. Callers that pass an explicit y (the
    // book stack, the sheet pile) still win.
    const place = (id: string, g: THREE.Group, x: number, z: number, cat: Category, canHide: boolean, ry = 0, y?: number): Prop => {
      const phys: PhysSpec = g.userData.phys;
      // An explicit y (the book stack, the sheet pile) is written relative to the
      // DESK, so it has to be lifted by the mat's thickness too — otherwise the
      // bottom sheet of the pile spawns inside the mat, which is the whole bug.
      const lift = this.touchesMat(x, z, phys.hx, phys.hz) ? MAT_TOP - DESK_TOP : 0;
      const deskY = y ?? DESK_TOP;
      const baseY = deskY + lift;
      g.position.set(x, baseY, z);
      g.rotation.y = ry;
      // deskY (the height WITHOUT the mat lift) is kept so the portrait re-space can
      // recompute the lift: it slides props around, and a prop that moves onto the mat
      // needs raising onto it — one that moves off it needs lowering back down.
      const p = this.register(g, 'clutter', cat, canHide, baseY, deskY);
      // The id is how PORTRAIT_POS addresses this prop. A prop with no entry there falls back
      // to the (KX, KZ) scale, so an unnamed prop degrades rather than vanishing.
      p.id = id;
      return p;
    };
    // A CLUTTERED desk: ~38 separately-simulated props. The clue names a REGION
    // (left / middle / right — see regionOf), so the player rummages a whole
    // neighbourhood instead of checking the two objects some category named.
    //
    // Two hard rules when editing this layout:
    // 1. KEEP THE X-SPREAD TIGHT (|x| <= ~6.5). The desk is 16 wide but the props
    //    must live in a narrower band: on a portrait phone the camera pulls back
    //    far enough to fit the WIDEST prop, so every extra unit of spread shrinks
    //    the desk into an unreadable strip — and a prop off-frame is a hiding spot
    //    the player can't reach. Spread depth (z) instead; it's free.
    // 2. FOOTPRINTS MUST NOT OVERLAP AT REST. Two props whose hx/hz boxes intersect
    //    at spawn interpenetrate and get violently shoved apart on physics step 1.
    //    Verify with the overlap check rather than by eye (it's easy to be off by
    //    a sliver, and a sliver is enough).

    // --- middle: the workstation ---
    const monitor = place('monitor', this.buildMonitor(), 0, -2.2, 'tech', true);
    monitor.interact = () => this.tapMonitor();
    const keyboard = place('keyboard', this.buildKeyboard(), 0, 1.4, 'tech', false, 0.02);
    keyboard.interact = () => this.typeKeyboard();
    this.keyboardBody = keyboard.body;
    place('headphones', this.buildHeadphones(), -1.7, -1.0, 'dark', true, 0.3);
    // A REAL stack of loose sheets: each one its own body, so you peel the pile
    // apart a sheet at a time instead of shoving a welded slab.
    const SHEET_H = 0.06;
    for (let i = 0; i < 4; i++) {
      place(`sheet${i}`, this.buildSheet(), 1.5 + (Math.random() - 0.5) * 0.16, -0.5 + (Math.random() - 0.5) * 0.16, 'paper', false, (Math.random() - 0.5) * 0.3, DESK_TOP + i * SHEET_H);
    }
    place('stickyPad', this.buildStickyPad(), -1.4, 0.2, 'paper', false, 0.2);
    place('usb', this.buildUsb(), -0.3, 0.1, 'tech', false, 0.5);
    // Pushed back off the monitor: this jar is 0.92 tall and the screen housing's
    // collider starts at y=1.05, so at z=-2.6 its top corner sat *inside* the screen.
    // It always clipped visually; giving the housing a collider just made the desk
    // shove it out on step 1.
    place('jarGreen', this.buildJar(0x7e9c86), 1.9, -2.9, 'green', true);
    // Front row, nearest the player — the characterful junk.
    place('duck', this.buildDuck(), -1.2, 2.6, 'dark', true, 0.5);
    place('rubik', this.buildRubik(), 1.2, 2.6, 'tech', true, 0.35);

    // --- left: books, stationery, the cold corner ---
    const phone = place('phone', this.buildPhone(), -3.8, 1.9, 'tech', false, 0.2);
    phone.interact = () => this.buzzPhone(phone);
    place('penHolder', this.buildPenHolder(), -2.9, 0.9, 'paper', true, 0.1);
    // Cream box kept OFF the lamp's corner — inches from the bulb it blew out to
    // pure white. On the shadowed left it stays readable and lights that side.
    // NB: front-of-desk props (high z) project WIDEST in portrait — this box at
    // x -6.2 / z 2.3 fell off the frame edge on a 390x844 screen even though its
    // x was inside the limit. The |x| <= 6.5 rule tightens as z grows.
    place('tissue', this.buildTissue(), -6.0, 1.4, 'paper', true, -0.12);
    place('notebook', this.buildNotebook(), -6.4, -0.2, 'paper', true, 0.12);
    // A REAL stack: three separately-simulated books you excavate one at a time
    // (it used to be one welded body — a pile you could only shove as a lump).
    // NB: books are WIDE (hx 1.3) — neighbours must clear that, not just clear
    // the book's centre, or they interpenetrate and shove apart.
    const BOOK_H = 0.34;
    place('book0', this.buildBook(PAL.book2), -4.2, -1.4, 'paper', true, 0.06, DESK_TOP);
    place('book1', this.buildBook(PAL.book1), -4.06, -1.32, 'paper', true, -0.1, DESK_TOP + BOOK_H);
    place('book2', this.buildBook(PAL.book3), -4.3, -1.5, 'paper', true, 0.03, DESK_TOP + BOOK_H * 2);
    place('canister', this.buildCanister(), -6.4, -2.6, 'dark', true);
    place('frame', this.buildFrame(), -3.3, -2.7, 'dark', true, 0.12);
    place('markerBlue', this.buildMarker(0x4d7ea8), -5.0, 0.4, 'paper', false, 0.15);
    place('eraser', this.buildEraser(), -4.6, 0.9, 'paper', false, -0.3);

    // --- right: the warm, lamp-lit corner ---
    place('mouse', this.buildMouse(), 2.9, 1.55, 'tech', false, Math.PI - 0.15);
    this.mugProp = place('mug', this.buildMug(), 3.6, 0.1, 'warm', true, 0.4);
    place('bottle', this.buildBottle(), 4.7, 0.9, 'warm', true);
    const lamp = place('lamp', this.buildLamp(), 5.9, -2.0, 'warm', true, -0.35);
    lamp.interact = () => this.toggleLamp();
    const speaker = place('speaker', this.buildSpeaker(), 3.3, -2.4, 'tech', true, -0.2);
    speaker.interact = () => this.thumpSpeaker();
    const plant = place('plant', this.buildPlant(), 4.7, -2.55, 'green', true);
    plant.interact = () => this.swayPlant();
    place('cactus', this.buildCactus(), 6.0, 1.6, 'green', true);
    place('coaster', this.buildCoaster(), 4.0, -0.9, 'warm', false, 0.2);
    place('jarWarm', this.buildJar(0xb5764a), 5.6, 0.4, 'warm', true);
    // ry turns the banana across the desk (it's modelled along its local Z).
    place('banana', this.buildBanana(), 4.6, 1.9, 'warm', false, Math.PI / 2 - 0.25);
    place('can', this.buildCan(), 3.7, 2.7, 'warm', true, 0.2);
    place('clock', this.buildClock(), 6.1, -0.6, 'tech', true, -0.3);
    place('markerRed', this.buildMarker(0xc95a54), 2.9, -0.55, 'paper', false, -0.1);


    this.critter = this.buildCritter(0xbbbbbb, 0x888888);
    this.critter.visible = false;
    this.scene.add(this.critter);
  }

  // ---- pedestal ----------------------------------------------------------

  // A plain right-hand pedestal — a solid cabinet, no drawers. The openable
  // drawers were removed (2026-07-12): with the camera pulled in close and low,
  // a drawer slides toward the viewer and out of frame, and a critter hiding in
  // one was a spot the player couldn't see into. All hiding now happens on the
  // desktop, behind the props.
  // ---- prop builders (each sets userData.phys) --------------------------

  private buildMonitor(): THREE.Group {
    const g = new THREE.Group();
    const base = this.rbox(2.4, 0.14, 1.2, this.metal(0x3a3d42), 0.06);
    base.position.y = 0.07;
    g.add(base);
    const neck = this.rbox(0.4, 1.5, 0.3, this.metal(0x44474d), 0.06);
    neck.position.y = 0.85;
    g.add(neck);
    const housing = this.rbox(5.4, 3.1, 0.3, this.plastic(PAL.monitorBody), 0.1);
    housing.position.y = 2.35;
    g.add(housing);
    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 640;
    this.screenCanvas.height = 360;
    this.screenTex = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTex.colorSpace = THREE.SRGBColorSpace;
    const screenMat = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: 0xffffff,
      emissiveMap: this.screenTex,
      emissiveIntensity: 0.62,
      roughness: 0.35,
    });
    this.screenMat = screenMat;
    this.drawScreen('Something rustled in here…');
    const screen = this.mesh(new THREE.PlaneGeometry(4.9, 2.7), screenMat, false);
    screen.position.set(0, 2.35, 0.17);
    g.add(screen);
    // NO CLUE STICKY NOTE ON THE SCREEN.
    //
    // There used to be one (its own emissive mesh in front of the screen). It was the ONLY
    // place the clue lived, back when the clue was diegetic — but the clue is now a paper note
    // in the HUD, because a texture on a 3D monitor is unreadable in a small Reddit iframe. So
    // the sticky was printing the same sentence twice, once legibly and once as a yellow smear.
    // A duplicated clue was the exact thing the diegetic design existed to avoid; when the HUD
    // note won, the sticky lost its reason to exist.
    const led = this.mesh(new THREE.CircleGeometry(0.035, 10), this.glow(0x7fd0a0, 1.4), false);
    led.position.set(2.35, 0.95, 0.17);
    g.add(led);
    // THREE colliders, not one box: base + neck + the full screen housing. The
    // housing used to have no collider at all (the body was just the stand's narrow
    // footprint), so props sailed straight through the screen.
    //
    // The reason it was narrow is still real — a 5.4-wide box at desk level WOULD
    // overlap its neighbours' footprints at rest and get fired out on physics step 1
    // — but that's solved by height, not width: the housing collider only exists from
    // y≈1.05 upward, and nothing standing near the monitor is remotely that tall.
    //
    // hx/hy/hz stay the BASE footprint on purpose. They're the bookkeeping extents
    // (support raycasts, stacking, off-desk tests), and the screen is an overhang,
    // not a footprint — claiming 2.7 there would make the monitor "cover" half the
    // desk for stacking purposes.
    //
    // Deliberately the heaviest thing on the desk by a wide margin. Now that the
    // held prop is dynamic, these masses are what stop a sheet of paper (0.35) from
    // shoving the monitor around — mass ratio IS the feel.
    g.userData.phys = {
      hx: 1.2, hy: 1.9, hz: 0.6, mass: 150,
      cols: [
        { t: 'box', hx: 1.2, hy: 0.07, hz: 0.6, y: 0.07 }, // base
        { t: 'box', hx: 0.2, hy: 0.75, hz: 0.15, y: 0.85 }, // neck
        { t: 'box', hx: 2.7, hy: 1.55, hz: 0.15, y: 2.35 }, // screen housing
      ],
    };
    return g;
  }

  private buildKeyboard(): THREE.Group {
    const g = new THREE.Group();
    const base = this.rbox(3.9, 0.2, 1.35, this.plastic(PAL.keyboardBody), 0.08);
    base.position.y = 0.1;
    g.add(base);
    const cols = 12;
    const rows = 4;
    // Finer caps: the old 0.28 caps read as chunky toy blocks once the camera
    // came in close. Grid must stay inside the base (12 * (kw+gap) - gap < 3.9).
    const kw = 0.24;
    const gap = 0.06;
    const totalW = cols * (kw + gap) - gap;
    const totalD = rows * (kw + gap) - gap;
    // The 48 keycaps are ONE InstancedMesh — one draw call, not forty-eight.
    //
    // They can't just be merged into a single geometry like the Rubik's stickers, because
    // individual keys DEPRESS when you type on it (`typeKeyboard`), and that juice is worth
    // keeping. So the caps are instances, and `keyKeys` holds a plain Object3D per key as the
    // thing the tweens animate — the tween system only ever touches `.position`, so it neither
    // knows nor cares that these are no longer meshes. `syncKeys()` writes their transforms
    // into the instance matrices.
    const cap = this.plastic(PAL.keycap);
    const keyGeo = new RoundedBoxGeometry(kw, 0.1, kw, 2, 0.03);
    const inst = new THREE.InstancedMesh(keyGeo, cap, rows * cols);
    inst.castShadow = false;
    inst.receiveShadow = true;
    this.keyKeys = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const key = new THREE.Object3D();
        key.position.set(-totalW / 2 + c * (kw + gap) + kw / 2, 0.25, -totalD / 2 + r * (kw + gap) + kw / 2);
        this.keyKeys.push(key);
      }
    }
    g.add(inst);
    this.keyMesh = inst;
    this.syncKeys();
    g.userData.phys = { hx: 1.95, hy: 0.15, hz: 0.68, mass: 2.5 };
    return g;
  }

  // Push the keycap transforms into the instance matrices. Called whenever a key has moved —
  // typing, and the reset in start(). Cheap (48 matrix composes) and only runs while keys are
  // actually animating, so it is not in the steady-state frame cost at all.
  private syncKeys(): void {
    if (!this.keyMesh) return;
    for (let i = 0; i < this.keyKeys.length; i++) {
      const k = this.keyKeys[i]!;
      k.updateMatrix();
      this.keyMesh.setMatrixAt(i, k.matrix);
    }
    this.keyMesh.instanceMatrix.needsUpdate = true;
  }

  private buildMouse(): THREE.Group {
    const g = new THREE.Group();
    const body = this.rbox(0.72, 0.42, 1.15, this.plastic(PAL.mouse), 0.28);
    body.position.y = 0.22;
    g.add(body);
    const wheel = this.rbox(0.06, 0.05, 0.2, this.plastic(PAL.mouseAccent), 0.02);
    wheel.position.set(0, 0.42, 0.35);
    g.add(wheel);
    g.userData.phys = { hx: 0.38, hy: 0.24, hz: 0.6, mass: 0.5 };
    return g;
  }

  private buildPenHolder(): THREE.Group {
    const g = new THREE.Group();
    const cup = this.cyl(0.34, 0.3, 0.82, this.ceramic(0x47525d));
    cup.position.y = 0.41;
    g.add(cup);
    PAL.pen.forEach((c, i) => {
      const pen = this.cyl(0.045, 0.045, 1.2, this.plastic(c), 8);
      // Gentle fan with the base tucked well inside the cup (inner r≈0.28) so no
      // pencil shaft pierces the ceramic wall on its way down.
      pen.position.set((i - 1.5) * 0.08, 0.9, (i % 2) * 0.06);
      pen.rotation.z = (i - 1.5) * 0.09;
      pen.rotation.x = (i % 2 ? 1 : -1) * 0.07;
      g.add(pen);
    });
    // TWO colliders: the cup AND the bundle of pencils standing out of it.
    //
    // The cup used to be the whole hitbox, so the pencils — 1.2 units of geometry
    // sticking straight up out of it — were decoration that everything phased through.
    // A book swept across the desk went clean through the fan of pencils, which looks
    // broken in a game whose entire pitch is that the clutter is real.
    //
    // The bundle collider tops out at y≈1.5, well above MAX_CARRY_Y (DESK_TOP + 1.05), so
    // `supportHeight()` still ignores it: props collide with the pencils but nobody starts
    // stacking books on the pencil tips.
    //
    // hx/hy/hz stay the CUP's footprint — they're the body-centring bookkeeping (see
    // register()), and the pencils are an overhang, not a footprint. Same rule as the
    // monitor's screen housing.
    g.userData.phys = {
      hx: 0.36, hy: 0.42, hz: 0.36, mass: 1.2,
      cols: [
        { t: 'cyl', rt: 0.34, rb: 0.3, h: 0.82, y: 0.41, seg: 14 },
        { t: 'cyl', rt: 0.2, rb: 0.16, h: 0.9, y: 1.05, seg: 10 },
      ],
    };
    return g;
  }

  private buildMug(): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.4, 0.36, 0.82, this.ceramic(PAL.mug));
    body.position.y = 0.41;
    g.add(body);
    const handle = this.mesh(new THREE.TorusGeometry(0.22, 0.06, 10, 20), this.ceramic(PAL.mug));
    handle.position.set(0.42, 0.42, 0);
    // Loop lies in the X-Y plane so the handle reads as a proper side loop from
    // the camera (the default torus orientation) — not edge-on toward the lens.
    g.add(handle);
    const coffee = this.cyl(0.34, 0.34, 0.05, this.matte(PAL.coffee));
    coffee.position.y = 0.8;
    g.add(coffee);
    g.userData.phys = {
      hx: 0.42, hy: 0.42, hz: 0.42, mass: 1.4,
      cols: [
        { t: 'cyl', rt: 0.4, rb: 0.36, h: 0.82, y: 0.41, seg: 14 },
        { t: 'box', hx: 0.1, hy: 0.2, hz: 0.06, x: 0.42, y: 0.42 },
      ],
    };
    return g;
  }

  private buildBook(color: number): THREE.Group {
    const g = new THREE.Group();
    const b = this.rbox(2.6, 0.34, 1.8, this.matte(color), 0.03);
    b.position.y = 0.17;
    g.add(b);
    // Page edges peeking out of the fore-edge.
    const pages = this.rbox(2.5, 0.26, 1.72, this.matte(0xe6ddc4), 0.02);
    pages.position.set(0.12, 0.17, 0);
    pages.castShadow = false;
    g.add(pages);
    g.userData.phys = { hx: 1.3, hy: 0.17, hz: 0.9, mass: 2.2 };
    return g;
  }


  // ONE sheet. The paper stack is several of these registered separately, so you
  // peel it apart a sheet at a time instead of shoving a welded slab.
  private buildSheet(): THREE.Group {
    const g = new THREE.Group();
    const sheet = this.rbox(1.5, 0.06, 1.9, this.matte(PAL.paper), 0.02);
    sheet.position.y = 0.03;
    sheet.castShadow = false;
    g.add(sheet);
    g.userData.phys = { hx: 0.75, hy: 0.03, hz: 0.95, mass: 0.35 };
    return g;
  }

  // ---- small clutter -----------------------------------------------------
  // Cheap, low-poly filler. Each is its own rigid body: this is the "stuff" you
  // shove aside, and every one of them is somewhere the critter could be.

  // Pink eraser in a paper sleeve — the sleeve is what makes it read as an eraser
  // rather than a pink brick.
  private buildEraser(): THREE.Group {
    const g = new THREE.Group();
    const e = this.rbox(0.62, 0.2, 0.3, this.matte(0xe089b4), 0.05);
    e.position.y = 0.1;
    g.add(e);
    const sleeve = this.rbox(0.26, 0.21, 0.31, this.matte(0x5c7fb8), 0.03);
    sleeve.position.set(0, 0.1, 0);
    sleeve.castShadow = false;
    g.add(sleeve);
    g.userData.phys = { hx: 0.31, hy: 0.1, hz: 0.15, mass: 0.15 };
    return g;
  }

  // A block of sticky notes with the top sheet peeling up off the pad.
  private buildStickyPad(): THREE.Group {
    const g = new THREE.Group();
    const pad = this.rbox(0.8, 0.14, 0.8, this.matte(0xe8d271), 0.01);
    pad.position.y = 0.07;
    g.add(pad);
    const curl = this.rbox(0.78, 0.03, 0.76, this.matte(0xf2e08a), 0.01);
    curl.position.set(-0.03, 0.16, -0.05);
    curl.rotation.set(-0.22, 0.06, 0);
    curl.castShadow = false;
    g.add(curl);
    g.userData.phys = { hx: 0.4, hy: 0.08, hz: 0.4, mass: 0.3 };
    return g;
  }

  // Spiral-bound notebook: the rings along the spine are the whole tell.
  private buildNotebook(): THREE.Group {
    const g = new THREE.Group();
    const cover = this.rbox(1.5, 0.18, 1.9, this.matte(0x4a5a6b), 0.03);
    cover.position.y = 0.09;
    g.add(cover);
    const pages = this.rbox(1.4, 0.12, 1.8, this.matte(0xe6ddc4), 0.01);
    pages.position.set(0.04, 0.09, 0);
    pages.castShadow = false;
    g.add(pages);
    // The 7 spiral rings never move relative to each other, so they are ONE merged mesh,
    // not seven — draw-call submission is CPU work and the frame is draw-call bound (see
    // buildRubik). Each ring's placement is baked into its vertices.
    const ringGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const geo = new THREE.TorusGeometry(0.075, 0.02, 6, 10);
      geo.applyMatrix4(new THREE.Matrix4().compose(
        new THREE.Vector3(-0.72, 0.09, -0.75 + i * 0.25),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0)),
        new THREE.Vector3(1, 1, 1)
      ));
      ringGeos.push(geo);
    }
    const rings = mergeGeometries(ringGeos);
    if (rings) {
      for (const geo of ringGeos) geo.dispose();
      const wire = this.mesh(rings, this.metal(0xb9c2cc), false);
      g.add(wire);
    }
    g.userData.phys = { hx: 0.75, hy: 0.09, hz: 0.95, mass: 1.2 };
    return g;
  }

  // A marker lying on its side: barrel, dark cap, and a clip on the cap.
  private buildMarker(color: number): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.09, 0.09, 0.9, this.plastic(color), 12);
    body.rotation.z = Math.PI / 2;
    body.position.y = 0.09;
    g.add(body);
    const cap = this.cyl(0.095, 0.095, 0.26, this.plastic(0x2e2e33), 12);
    cap.rotation.z = Math.PI / 2;
    cap.position.set(0.44, 0.09, 0);
    g.add(cap);
    const clip = this.rbox(0.2, 0.03, 0.05, this.plastic(0x2e2e33), 0.01);
    clip.position.set(0.44, 0.19, 0);
    clip.castShadow = false;
    g.add(clip);
    // Conical nib poking out the far end.
    const nib = this.mesh(new THREE.ConeGeometry(0.06, 0.14, 10), this.matte(0x2a2320), false);
    nib.rotation.z = Math.PI / 2;
    nib.position.set(-0.5, 0.09, 0);
    g.add(nib);
    g.userData.phys = {
      hx: 0.57, hy: 0.09, hz: 0.09, mass: 0.2,
      cols: [{ t: 'sph', r: 0.09, y: 0.09, x: -0.3 }, { t: 'sph', r: 0.09, y: 0.09, x: 0 }, { t: 'sph', r: 0.09, y: 0.09, x: 0.3 }],
    };
    return g;
  }

  // Cork coaster with a raised rim and an old coffee ring stained into it.
  private buildCoaster(): THREE.Group {
    const g = new THREE.Group();
    const c = this.cyl(0.42, 0.42, 0.09, this.matte(0xa8875a), 18);
    c.position.y = 0.045;
    g.add(c);
    const ring = this.mesh(new THREE.TorusGeometry(0.3, 0.022, 6, 20), this.matte(0x6b4a30), false);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.092;
    g.add(ring);
    g.userData.phys = { hx: 0.42, hy: 0.045, hz: 0.42, mass: 0.3, cols: [{ t: 'cyl', rt: 0.42, rb: 0.42, h: 0.09, y: 0.045, seg: 12 }] };
    return g;
  }

  // A banana. Absurd on a desk, which is exactly why it's there.
  //
  // NB it lies along its local Z, so it's placed with ry ~ PI/2 to run across the
  // desk — the collider rotates with the group, so hx/hz stay in the LOCAL frame.
  //
  // A banana's silhouette IS its taper — fat in the middle, pinched to a stem at one
  // end and a dried nub at the other. The old one was a constant-radius partial
  // torus, i.e. a bent sausage of uniform thickness, which is why it never read as
  // fruit. So: sweep a tube along the arc, then squeeze every ring by r(t).
  private buildBanana(): THREE.Group {
    const g = new THREE.Group();
    const RMAX = 0.115;
    const XEND = 0.24 * (1 - 1 / 3); // where the arc's two ends sit in x

    // Centreline: a shallow C lying on the desk, long axis along z.
    const pts: THREE.Vector3[] = [];
    const N = 14;
    for (let k = 0; k <= N; k++) {
      const t = -1 + (2 * k) / N;
      pts.push(new THREE.Vector3(0.24 * (t * t - 1 / 3), RMAX, 0.55 * t));
    }
    const curve = new THREE.CatmullRomCurve3(pts);

    const TUB = 40;
    const RAD = 10;
    const geo = new THREE.TubeGeometry(curve, TUB, 1, RAD, false);
    const pos = geo.attributes.position!;
    const centre = new THREE.Vector3();
    const v = new THREE.Vector3();
    // TubeGeometry lays vertices out as (TUB+1) rings of (RAD+1) verts, each ring
    // sampled at getPointAt(i/TUB) — so scaling ring i about that same point is an
    // exact taper, no rebuild needed.
    for (let i = 0; i <= TUB; i++) {
      const t = i / TUB;
      const s = t * 2 - 1; // -1..1 along the fruit
      const r = 0.045 + 0.07 * Math.pow(Math.cos((s * Math.PI) / 2), 0.55);
      curve.getPointAt(t, centre);
      for (let j = 0; j <= RAD; j++) {
        const idx = i * (RAD + 1) + j;
        v.fromBufferAttribute(pos, idx).sub(centre).multiplyScalar(r).add(centre);
        pos.setXYZ(idx, v.x, v.y, v.z);
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    g.add(this.mesh(geo, this.matte(0xe6c247)));

    const stem = this.cyl(0.028, 0.042, 0.15, this.matte(0x7a6a33), 8);
    stem.position.set(XEND, RMAX + 0.015, -0.62);
    stem.rotation.x = 0.55;
    g.add(stem);
    const tip = this.mesh(new THREE.SphereGeometry(0.04, 8, 6), this.matte(0x5c4a28), false);
    tip.position.set(XEND, RMAX, 0.565);
    g.add(tip);

    // Box collider at the OLD extents, so the layout's no-overlap guarantee still
    // holds. Deliberately NOT the sphere-chain the shape invites: a chain of spheres
    // rolls forever — it never slept, it just crept across the desk. A banana should
    // not behave like a marble.
    g.userData.phys = { hx: 0.2, hy: RMAX, hz: 0.6, mass: 0.3 };
    return g;
  }

  // A rubber duck. Every desk has one and nobody can explain why.
  private buildDuck(): THREE.Group {
    const g = new THREE.Group();
    const yellow = this.plastic(0xf2c318);
    const body = this.mesh(new THREE.SphereGeometry(0.26, 14, 12), yellow);
    body.scale.set(1, 0.86, 1.25);
    body.position.y = 0.24;
    g.add(body);
    // Tail flick.
    const tail = this.mesh(new THREE.ConeGeometry(0.12, 0.2, 8), yellow, false);
    tail.position.set(0, 0.32, -0.3);
    tail.rotation.x = -1.1;
    g.add(tail);
    const head = this.mesh(new THREE.SphereGeometry(0.17, 12, 10), yellow);
    head.position.set(0, 0.52, 0.16);
    g.add(head);
    const beak = this.mesh(new THREE.ConeGeometry(0.075, 0.18, 8), this.plastic(0xe8863a), false);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, 0.5, 0.33);
    g.add(beak);
    for (const ex of [-0.075, 0.075]) {
      const eye = this.mesh(new THREE.SphereGeometry(0.028, 8, 8), this.matte(0x1b1a1e), false);
      eye.position.set(ex, 0.57, 0.28);
      g.add(eye);
    }
    g.userData.phys = {
      hx: 0.26, hy: 0.35, hz: 0.34, mass: 0.35,
      cols: [{ t: 'sph', r: 0.25, y: 0.25 }, { t: 'sph', r: 0.16, y: 0.52, z: 0.16 }],
    };
    return g;
  }

  // A twisty puzzle cube, permanently unsolved.
  // The 54 stickers are MERGED into one mesh per colour — six draw calls, not fifty-four.
  //
  // They used to be 54 separate meshes with 54 separate materials, which made a desk toy the
  // single most expensive object in the game: 55 of the frame's 362 draw calls. Nothing here
  // ever moves relative to anything else here, so there is no reason for it to be more than
  // one mesh per colour. (Draw-call submission is CPU work, and CPU is what a phone is short
  // of — see the note on `mergeByColour`.)
  private buildRubik(): THREE.Group {
    const g = new THREE.Group();
    const base = this.rbox(0.46, 0.46, 0.46, this.matte(0x1b1a1e), 0.04);
    base.position.y = 0.23;
    g.add(base);
    const faces = [0xd8493f, 0xe8e2d4, 0x3f7fd8, 0xe8a13f, 0x4fae5a, 0xe8d24f];
    const dirs: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const byColour = new Map<number, THREE.BufferGeometry[]>();
    dirs.forEach((d, i) => {
      // 3x3 of stickers per face, colours shuffled so it reads as mid-scramble.
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const c = faces[(i + Math.abs(a * 3 + b)) % faces.length]!;
          const geo = new RoundedBoxGeometry(0.13, 0.13, 0.13, 2, 0.02);
          const u = a * 0.15, v = b * 0.15;
          const m = new THREE.Matrix4();
          const pos = new THREE.Vector3();
          if (d[0]) pos.set(d[0] * 0.24, 0.23 + u, v);
          else if (d[1]) pos.set(u, 0.23 + d[1] * 0.24, v);
          else pos.set(u, 0.23 + v, d[2] * 0.24);
          const scl = new THREE.Vector3(d[0] ? 0.25 : 1, d[1] ? 0.25 : 1, d[2] ? 0.25 : 1);
          // Bake the transform into the geometry — a merged mesh has one transform, so each
          // sticker's own placement has to live in its vertices.
          geo.applyMatrix4(m.compose(pos, new THREE.Quaternion(), scl));
          const list = byColour.get(c) ?? [];
          list.push(geo);
          byColour.set(c, list);
        }
      }
    });
    for (const [colour, geos] of byColour) {
      const merged = mergeGeometries(geos);
      if (!merged) continue;
      for (const geo of geos) geo.dispose();
      const mesh = new THREE.Mesh(merged, this.matte(colour));
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      g.add(mesh);
    }
    g.userData.phys = { hx: 0.25, hy: 0.25, hz: 0.25, mass: 0.5 };
    return g;
  }

  // Energy drink can: one big colour block with a silver top, not stripes — a
  // banded cylinder reads as a AA battery.
  private buildCan(): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.26, 0.26, 0.78, this.matte(0xc0392f), 18);
    body.position.y = 0.42;
    g.add(body);
    // Narrow silver waist at the very bottom (the crimped base of a drinks can).
    const base = this.cyl(0.235, 0.235, 0.06, this.metal(0xb9c2cc), 18);
    base.position.y = 0.03;
    g.add(base);
    const shoulder = this.cyl(0.2, 0.26, 0.1, this.matte(0xc0392f), 18);
    shoulder.position.y = 0.85;
    g.add(shoulder);
    const top = this.cyl(0.2, 0.2, 0.05, this.metal(0xc8ced4), 18);
    top.position.y = 0.92;
    g.add(top);
    const tab = this.rbox(0.13, 0.02, 0.05, this.metal(0x98a0a8), 0.01);
    tab.position.set(0.04, 0.95, 0);
    tab.castShadow = false;
    g.add(tab);
    g.userData.phys = {
      hx: 0.26, hy: 0.47, hz: 0.26, mass: 0.5,
      cols: [{ t: 'cyl', rt: 0.26, rb: 0.26, h: 0.94, y: 0.47, seg: 12 }],
    };
    return g;
  }

  private buildUsb(): THREE.Group {
    const g = new THREE.Group();
    const s = this.rbox(0.5, 0.14, 0.22, this.plastic(0x3a3d44), 0.03);
    s.position.y = 0.07;
    g.add(s);
    const tip = this.rbox(0.2, 0.09, 0.17, this.metal(0xa8b0b8), 0.01);
    tip.position.set(0.33, 0.07, 0);
    g.add(tip);
    const led = this.mesh(new THREE.SphereGeometry(0.022, 6, 6), this.glow(0x6fe0a0, 0.9), false);
    led.position.set(-0.2, 0.15, 0);
    g.add(led);
    g.userData.phys = { hx: 0.32, hy: 0.07, hz: 0.11, mass: 0.1 };
    return g;
  }

  // A screw-top jar of odds and ends, with a label.
  private buildJar(color: number): THREE.Group {
    const g = new THREE.Group();
    const jar = this.cyl(0.34, 0.34, 0.78, this.plastic(color), 16);
    jar.position.y = 0.39;
    g.add(jar);
    const label = this.cyl(0.345, 0.345, 0.3, this.matte(0xe4dcc6), 16);
    label.position.y = 0.36;
    label.castShadow = false;
    g.add(label);
    const lid = this.cyl(0.37, 0.37, 0.14, this.metal(0x8f6a3f), 16);
    lid.position.y = 0.85;
    g.add(lid);
    g.userData.phys = {
      hx: 0.37, hy: 0.46, hz: 0.37, mass: 0.8,
      cols: [{ t: 'cyl', rt: 0.34, rb: 0.34, h: 0.78, y: 0.39, seg: 12 }, { t: 'cyl', rt: 0.37, rb: 0.37, h: 0.14, y: 0.85, seg: 12 }],
    };
    return g;
  }

  // Little desk clock — hands, or it's a disc on a stand.
  private buildClock(): THREE.Group {
    const g = new THREE.Group();
    const face = this.cyl(0.42, 0.42, 0.16, this.plastic(0x2f3238), 20);
    face.rotation.x = Math.PI / 2;
    face.position.y = 0.46;
    g.add(face);
    const dial = this.cyl(0.34, 0.34, 0.04, this.matte(0xe8e0cc), 20);
    dial.rotation.x = Math.PI / 2;
    dial.position.set(0, 0.46, 0.1);
    dial.castShadow = false;
    g.add(dial);
    const handMat = this.matte(0x2a2320);
    const hour = this.rbox(0.04, 0.17, 0.03, handMat, 0.01);
    hour.position.set(0, 0.53, 0.12);
    hour.castShadow = false;
    g.add(hour);
    const minute = this.rbox(0.22, 0.035, 0.03, handMat, 0.01);
    minute.position.set(0.09, 0.46, 0.12);
    minute.castShadow = false;
    g.add(minute);
    const foot = this.rbox(0.5, 0.16, 0.3, this.plastic(0x2f3238), 0.04);
    foot.position.y = 0.08;
    g.add(foot);
    g.userData.phys = { hx: 0.42, hy: 0.46, hz: 0.2, mass: 0.9 };
    return g;
  }

  private buildPlant(): THREE.Group {
    const g = new THREE.Group();
    const pot = this.cyl(0.44, 0.32, 0.66, this.ceramic(PAL.plantPot));
    pot.position.y = 0.33;
    g.add(pot);
    const soil = this.cyl(0.38, 0.38, 0.06, this.matte(0x2a1f16));
    soil.position.y = 0.66;
    g.add(soil);
    // Foliage lives in its own sub-group (not the physics-synced root) so it can
    // sway on its own when brushed. Leaves: flattened, drooping ellipsoids.
    //
    // The leaves never move relative to EACH OTHER (the sway rotates the whole sub-group),
    // so they are merged into one mesh per colour — two draw calls instead of ten. Each
    // leaf's placement is baked into its vertices, same trick as the Rubik's stickers.
    const foliage = new THREE.Group();
    foliage.position.y = 0.66;
    const lightLeaves: THREE.BufferGeometry[] = [];
    const darkLeaves: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + (i % 2) * 0.3;
      const len = 0.55 + (i % 3) * 0.16;
      const lean = 0.55 + (i % 3) * 0.25;
      const geo = new THREE.SphereGeometry(0.16, 10, 8);
      geo.applyMatrix4(new THREE.Matrix4().compose(
        new THREE.Vector3(Math.cos(a) * (0.3 + len * 0.55), 0.32 + (1 - lean) * 0.3, Math.sin(a) * (0.3 + len * 0.55)),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(lean * 0.55, -a + Math.PI / 2, 0)),
        new THREE.Vector3(0.55, 0.28, len / 0.16)
      ));
      (i % 2 ? lightLeaves : darkLeaves).push(geo);
    }
    // The bud shares the light leaves' material, so it rides in the same merged mesh.
    const budGeo = new THREE.SphereGeometry(0.14, 10, 8);
    budGeo.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(0, 0.46, 0), new THREE.Quaternion(), new THREE.Vector3(1, 1.6, 1)));
    lightLeaves.push(budGeo);
    for (const [geos, colour] of [[lightLeaves, PAL.plant], [darkLeaves, PAL.plantDark]] as const) {
      const merged = mergeGeometries(geos);
      if (!merged) continue;
      for (const geo of geos) geo.dispose();
      foliage.add(this.mesh(merged, this.matte(colour)));
    }
    g.add(foliage);
    this.plantFoliage = foliage;
    g.userData.phys = {
      hx: 0.44, hy: 0.68, hz: 0.44, mass: 2,
      cols: [
        { t: 'cyl', rt: 0.44, rb: 0.32, h: 0.66, y: 0.33, seg: 14 },
        { t: 'sph', r: 0.42, y: 1.05 },
      ],
    };
    return g;
  }

  private buildHeadphones(): THREE.Group {
    const g = new THREE.Group();
    const band = this.mesh(new THREE.TorusGeometry(0.52, 0.08, 10, 24, Math.PI), this.plastic(PAL.head));
    band.position.y = 0.7;
    band.rotation.z = Math.PI;
    band.rotation.x = Math.PI / 2;
    g.add(band);
    for (const sx of [-0.52, 0.52]) {
      const cup = this.cyl(0.3, 0.3, 0.26, this.plastic(PAL.head));
      cup.position.set(sx, 0.42, 0);
      cup.rotation.z = Math.PI / 2;
      g.add(cup);
      const pad = this.cyl(0.32, 0.32, 0.08, this.matte(PAL.headPad));
      pad.position.set(sx > 0 ? sx - 0.14 : sx + 0.14, 0.42, 0);
      pad.rotation.z = Math.PI / 2;
      g.add(pad);
    }
    g.userData.phys = { hx: 0.64, hy: 0.5, hz: 0.55, mass: 1 };
    return g;
  }

  private buildLamp(): THREE.Group {
    const g = new THREE.Group();
    const base = this.cyl(0.52, 0.56, 0.14, this.metal(PAL.lampBody));
    base.position.y = 0.07;
    g.add(base);
    const pole = this.cyl(0.06, 0.06, 1.4, this.metal(PAL.lampMetal));
    pole.position.y = 0.8;
    g.add(pole);
    const shade = this.mesh(new THREE.ConeGeometry(0.5, 0.62, 18, 1, true), new THREE.MeshStandardMaterial({ color: PAL.lampBody, roughness: 0.4, metalness: 0.6, side: THREE.DoubleSide }));
    shade.position.set(0, 1.55, 0.35);
    shade.rotation.x = 0.7;
    g.add(shade);
    const bulbMat = this.glow(PAL.bulb, this.baseBulb);
    this.lampBulbMat = bulbMat;
    const bulb = this.mesh(new THREE.SphereGeometry(0.1, 12, 12), bulbMat, false);
    bulb.position.set(0, 1.42, 0.46);
    g.add(bulb);
    // The hero light. It has to reach across the desk (distance) while still
    // falling off visibly (decay 2) — that visible falloff IS the cosiness.
    const light = new THREE.PointLight(0xffcf9a, this.baseLamp, 11.5, 2);
    light.position.set(0, 1.25, 0.66);
    g.add(light);
    this.lampLight = light;
    g.userData.phys = { hx: 0.55, hy: 0.95, hz: 0.6, mass: 3 };
    return g;
  }

  private buildSpeaker(): THREE.Group {
    const g = new THREE.Group();
    const body = this.rbox(1.0, 1.5, 0.8, this.plastic(0x2e3138), 0.1);
    body.position.y = 0.75;
    g.add(body);
    const grille = this.cyl(0.34, 0.34, 0.05, this.matte(0x17191d), 20);
    grille.rotation.x = Math.PI / 2;
    grille.position.set(0, 0.9, 0.42);
    g.add(grille);
    const tweeter = this.cyl(0.14, 0.14, 0.05, this.matte(0x101114), 16);
    tweeter.rotation.x = Math.PI / 2;
    tweeter.position.set(0, 0.5, 0.42);
    g.add(tweeter);
    this.speakerCones = [grille, tweeter];
    g.userData.phys = { hx: 0.5, hy: 0.75, hz: 0.42, mass: 2 };
    return g;
  }

  // The tissue box used to be a cream cube with a dark stripe on top and a WHITE CUBE
  // sitting on it, which is not what a tissue looks like from any angle. Same footprint
  // (the physics and the layout depend on it), better object:
  //   - a printed band around the carton, so it reads as packaging and not a block,
  //   - a recessed oval mouth built from four rim pieces, so the opening has depth,
  //   - a crumpled tissue: thin, soft-edged sheets pitched at different angles, which is
  //     what actually sells it — a tissue is folds and shadow, never a solid.
  // Four meshes: carton, band, slot, tissue. It was TWELVE, and it looked worse.
  //
  // The old tissue was a stack of five thin slabs, each given a random position and a random
  // rotation on all three axes, on the theory that the jitter would read as crumpled fabric.
  // It did not — a slab is a hard-edged box, and five of them at broken angles read as a fan of
  // white shards jammed in a carton. The randomness also meant it was differently wrong every
  // time. The mouth had four separate rim pieces around it, which just added a chunky lip.
  //
  // A pulled tissue has ONE simple silhouette: gathered to a point where it was grabbed, wide
  // at the slot. That is a cone. Five radial segments keep it faceted so it catches the lamp
  // like paper rather than looking like a smooth plastic spike, and it's squashed on z to sit
  // in the slot's long axis, with a small FIXED lean — not a random one.
  private buildTissue(): THREE.Group {
    const g = new THREE.Group();
    const carton = this.matte(PAL.tissueBox);
    const box = this.rbox(1.4, 0.66, 0.95, carton, 0.07);
    box.position.y = 0.33;
    g.add(box);

    // Printed band. It must be BARELY proud of the carton and share its corner radius — at
    // 1.42 x 0.97 with a tighter radius (0.03 vs the box's 0.07) it stood out past the sides
    // AND had squarer corners, so it read as a ledge and the box looked like a stacked tray.
    const band = this.rbox(1.41, 0.14, 0.96, this.matte(0x6f9c96), 0.05);
    band.position.y = 0.24;
    g.add(band);

    // The mouth: a dark slot, sunk just below the top face so it reads as an opening.
    const slot = this.rbox(0.8, 0.06, 0.32, this.matte(0x2b2e33), 0.02);
    slot.position.y = 0.65;
    g.add(slot);

    // A TRUNCATED cone, squat and leaning — not a full cone.
    //
    // Three things each fixed a different wrong read. It must be WIDER THAN IT IS TALL, or it
    // is a traffic cone. Its top must be CUT FLAT, or the sharp apex makes it a pyramid — paper
    // gathers into a crumpled fold, it doesn't come to a needle point. And it must LEAN, because
    // a tissue pulled out of a box is not standing to attention. Five sides keep it faceted so
    // it catches the lamp like paper instead of a smooth plastic blob.
    const tissue = this.cyl(0.1, 0.34, 0.32, this.matte(0xf4f2ee), 5);
    tissue.scale.z = 0.6;
    tissue.position.set(0.02, 0.76, 0);
    tissue.rotation.set(0.1, 0.6, 0.16);
    g.add(tissue);

    g.userData.phys = { hx: 0.7, hy: 0.42, hz: 0.48, mass: 1 };
    return g;
  }

  private buildBottle(): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.28, 0.3, 1.5, this.plastic(PAL.bottle), 20);
    body.position.y = 0.75;
    g.add(body);
    const cap = this.cyl(0.22, 0.22, 0.32, this.plastic(PAL.bottleCap), 16);
    cap.position.y = 1.62;
    g.add(cap);
    g.userData.phys = {
      hx: 0.3, hy: 0.9, hz: 0.3, mass: 1,
      cols: [
        { t: 'cyl', rt: 0.28, rb: 0.3, h: 1.5, y: 0.75, seg: 14 },
        { t: 'cyl', rt: 0.22, rb: 0.22, h: 0.32, y: 1.62, seg: 12 },
      ],
    };
    return g;
  }

  private buildFrame(): THREE.Group {
    const g = new THREE.Group();
    const frame = this.rbox(1.4, 1.7, 0.12, this.wood(0x6d4c2e), 0.05);
    frame.position.y = 0.9;
    g.add(frame);
    const photo = this.mesh(new THREE.PlaneGeometry(1.1, 1.4), this.matte(0x8fa6c0), false);
    photo.position.set(0, 0.95, 0.07);
    g.add(photo);
    const stand = this.rbox(0.1, 0.9, 0.1, this.wood(0x5a3d24), 0.03);
    stand.position.set(0, 0.5, -0.32);
    stand.rotation.x = -0.4;
    g.add(stand);
    g.userData.phys = { hx: 0.7, hy: 0.85, hz: 0.28, mass: 1.2 };
    return g;
  }

  private buildCanister(): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.4, 0.4, 1.3, this.metal(0x8a8f96), 22);
    body.position.y = 0.65;
    g.add(body);
    const lid = this.cyl(0.42, 0.42, 0.2, this.metal(0x686d74), 22);
    lid.position.y = 1.35;
    g.add(lid);
    g.userData.phys = {
      hx: 0.42, hy: 0.75, hz: 0.42, mass: 1.5,
      cols: [
        { t: 'cyl', rt: 0.4, rb: 0.4, h: 1.3, y: 0.65, seg: 14 },
        { t: 'cyl', rt: 0.42, rb: 0.42, h: 0.2, y: 1.35, seg: 14 },
      ],
    };
    return g;
  }

  private buildCactus(): THREE.Group {
    const g = new THREE.Group();
    const pot = this.cyl(0.34, 0.26, 0.52, this.ceramic(0xc98a5a));
    pot.position.y = 0.26;
    g.add(pot);
    const soil = this.cyl(0.3, 0.3, 0.05, this.matte(0x2a1f16));
    soil.position.y = 0.52;
    g.add(soil);
    const stem = this.mesh(new THREE.SphereGeometry(0.28, 14, 14), this.matte(PAL.plant));
    stem.scale.y = 1.7;
    stem.position.y = 0.9;
    g.add(stem);
    const arm = this.mesh(new THREE.SphereGeometry(0.17, 12, 12), this.matte(PAL.plantDark));
    arm.scale.y = 1.5;
    arm.position.set(0.24, 0.85, 0);
    g.add(arm);
    g.userData.phys = {
      hx: 0.36, hy: 0.6, hz: 0.36, mass: 1.2,
      cols: [
        { t: 'cyl', rt: 0.34, rb: 0.26, h: 0.52, y: 0.26, seg: 12 },
        { t: 'sph', r: 0.3, y: 0.9 },
      ],
    };
    return g;
  }

  private buildPhone(): THREE.Group {
    const g = new THREE.Group();
    const body = this.rbox(0.72, 0.09, 1.45, this.plastic(0x1c1f24), 0.07);
    body.position.y = 0.05;
    g.add(body);
    this.phoneCanvas = document.createElement('canvas');
    this.phoneCanvas.width = 128;
    this.phoneCanvas.height = 256;
    this.phoneTex = new THREE.CanvasTexture(this.phoneCanvas);
    this.phoneTex.colorSpace = THREE.SRGBColorSpace;
    const screenMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: this.phoneTex, emissiveIntensity: 0.3, roughness: 0.3 });
    this.drawPhone(null);
    const screen = this.mesh(new THREE.PlaneGeometry(0.62, 1.32), screenMat, false);
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(0, 0.1, 0);
    g.add(screen);
    g.userData.phys = { hx: 0.38, hy: 0.07, hz: 0.74, mass: 0.5 };
    return g;
  }

  // Draw the phone's lock screen; pass a notification string to show a banner.
  private drawPhone(notif: string | null): void {
    const c = this.phoneCanvas;
    if (!c || !this.phoneTex) return;
    const x = c.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#243048');
    g.addColorStop(1, '#14202f');
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 256);
    x.fillStyle = '#e8eef8';
    x.textAlign = 'center';
    x.font = 'bold 34px "Segoe UI", sans-serif';
    x.fillText('9:41', 64, 54);
    x.font = '12px "Segoe UI", sans-serif';
    x.fillStyle = '#aeb8c8';
    x.fillText('Tuesday, July 11', 64, 74);
    if (notif) {
      x.fillStyle = 'rgba(240,244,250,0.95)';
      this.roundRect(x, 10, 100, 108, 54, 12);
      x.fill();
      x.fillStyle = '#7a5cd0';
      x.beginPath();
      x.arc(28, 118, 10, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#fff';
      x.font = '11px "Segoe UI", sans-serif';
      x.fillText('🐛', 28, 122);
      x.fillStyle = '#2a2f3a';
      x.textAlign = 'left';
      x.font = 'bold 11px "Segoe UI", sans-serif';
      x.fillText('Desklings', 44, 116);
      x.font = '11px "Segoe UI", sans-serif';
      // Wrap the notification to two short lines.
      const words = notif.split(' ');
      let line = '';
      let ly = 132;
      for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        if (x.measureText(test).width > 68 && line) {
          x.fillText(line, 44, ly);
          ly += 13;
          line = w;
        } else {
          line = test;
        }
      }
      if (line) x.fillText(line, 44, ly);
      x.textAlign = 'center';
    }
    this.phoneTex.needsUpdate = true;
  }

  private roundRect(x: CanvasRenderingContext2D, px: number, py: number, w: number, h: number, r: number): void {
    x.beginPath();
    x.moveTo(px + r, py);
    x.arcTo(px + w, py, px + w, py + h, r);
    x.arcTo(px + w, py + h, px, py + h, r);
    x.arcTo(px, py + h, px, py, r);
    x.arcTo(px, py, px + w, py, r);
    x.closePath();
  }

  // `camo` is the colour of the prop it's about to hide on. The body blends
  // partway toward it so the critter reads as part of the clutter instead of a
  // sticker pasted on the desk. Deliberately partial (CAMO_MIX) — a full match
  // would make it invisible rather than hard to see. The eyes/glints below stay
  // untinted and emissive: they're the tell you learn to look for, and they're
  // why turning the lamp OFF is a real tool rather than a gimmick.
  private buildCritter(color: number, shade: number, id = '', camo?: number): THREE.Group {
    const g = new THREE.Group();
    g.userData = { kind: 'critter' };
    const skin = new THREE.Color(color);
    if (camo !== undefined) skin.lerp(new THREE.Color(camo), CAMO_MIX);
    const body = this.mesh(new THREE.SphereGeometry(0.5, 20, 16), new THREE.MeshStandardMaterial({ color: skin, roughness: 0.55 }));
    g.add(body);
    this.critterBody = body;
    this.critterEyes = [];
    for (const ex of [-0.18, 0.18]) {
      const white = this.mesh(new THREE.SphereGeometry(0.15, 14, 14), this.matte(0xffffff), false);
      white.position.set(ex, 0.08, 0.42);
      g.add(white);
      this.critterEyes.push(white);
      const pupil = this.mesh(new THREE.SphereGeometry(0.07, 10, 10), this.matte(0x2a2320), false);
      pupil.position.set(ex, 0.08, 0.54);
      g.add(pupil);
      // Tiny glint so eyes catch the light in shadowy hiding spots.
      const glint = this.mesh(new THREE.SphereGeometry(0.024, 8, 8), this.glow(0xffffff, 1.1), false);
      glint.position.set(ex + 0.025, 0.13, 0.585);
      g.add(glint);
    }
    const antennae = new THREE.Group();
    for (const ax of [-0.16, 0.16]) {
      const stalk = this.cyl(0.03, 0.03, 0.34, this.matte(shade), 6);
      stalk.position.set(ax, 0.62, 0);
      stalk.rotation.z = ax > 0 ? -0.25 : 0.25;
      antennae.add(stalk);
      const tip = this.mesh(new THREE.SphereGeometry(0.08, 10, 10), this.matte(shade), false);
      tip.position.set(ax * 1.4, 0.78, 0);
      antennae.add(tip);
    }
    g.add(antennae);
    this.critterAntennae = antennae;
    for (const fx of [-0.24, 0.24]) {
      const foot = this.mesh(new THREE.SphereGeometry(0.14, 10, 10), this.matte(shade));
      foot.position.set(fx, -0.42, 0.16);
      foot.scale.y = 0.7;
      g.add(foot);
    }
    this.addSpeciesFeatures(g, antennae, color, shade, id);
    const hit = this.mesh(new THREE.SphereGeometry(0.7, 8, 8), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), false);
    g.add(hit);
    return g;
  }

  // Species-specific silhouette features so the Dex reads as different
  // creatures, not palette swaps.
  private addSpeciesFeatures(g: THREE.Group, antennae: THREE.Group, color: number, shade: number, id: string): void {
    if (id === 'dustling') {
      // Fluff bumps all over the crown.
      for (const [bx, by, bz, r] of [[-0.22, 0.38, 0.1, 0.16], [0.16, 0.42, -0.06, 0.19], [0.02, 0.34, 0.3, 0.13], [-0.06, 0.44, -0.28, 0.15]] as const) {
        const bump = this.mesh(new THREE.SphereGeometry(r, 10, 8), this.matte(color));
        bump.position.set(bx, by, bz);
        g.add(bump);
      }
    } else if (id === 'clipling') {
      // Squared-off paperclip-loop ears instead of round antenna tips.
      antennae.visible = false;
      for (const ax of [-0.24, 0.24]) {
        const loop = this.mesh(new THREE.TorusGeometry(0.14, 0.035, 6, 4), this.metal(0xb9c2cc));
        loop.position.set(ax, 0.58, 0);
        loop.rotation.z = ax > 0 ? -0.3 : 0.3;
        loop.rotation.x = 0.15;
        g.add(loop);
      }
    } else if (id === 'crumbz') {
      // Crumb horns + a full round belly.
      for (const [hx, hy] of [[-0.14, 0.5], [0.1, 0.54], [0.3, 0.42]] as const) {
        const crumb = this.mesh(new THREE.ConeGeometry(0.09, 0.2, 5), this.matte(shade));
        crumb.position.set(hx, hy, 0.05);
        crumb.rotation.z = -hx * 1.4;
        g.add(crumb);
      }
      const belly = this.mesh(new THREE.SphereGeometry(0.3, 14, 12), this.matte(0xe8c98a), false);
      belly.position.set(0, -0.18, 0.28);
      belly.scale.z = 0.62;
      g.add(belly);
    } else if (id === 'inkwisp') {
      // A wispy droplet tail, like a running ink blot.
      const tail = this.mesh(new THREE.ConeGeometry(0.2, 0.7, 10), new THREE.MeshStandardMaterial({ color, roughness: 0.35 }));
      tail.position.set(0, 0.28, -0.48);
      tail.rotation.x = -2.3;
      g.add(tail);
      const drip = this.mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshStandardMaterial({ color: shade, roughness: 0.35 }), false);
      drip.position.set(0.12, -0.32, -0.5);
      g.add(drip);
    } else if (id === 'glimmer') {
      // A faintly glowing gem on the forehead.
      const gem = this.mesh(new THREE.OctahedronGeometry(0.12), this.glow(0x9df2e6, 0.9), false);
      gem.position.set(0, 0.42, 0.34);
      gem.rotation.z = 0.4;
      g.add(gem);
    } else if (id === 'ember') {
      // A little flame tuft that never goes out.
      antennae.visible = false;
      const flameO = this.mesh(new THREE.ConeGeometry(0.16, 0.4, 8), this.glow(0xff9a52, 0.8), false);
      flameO.position.set(0, 0.66, 0);
      g.add(flameO);
      const flameI = this.mesh(new THREE.ConeGeometry(0.08, 0.24, 8), this.glow(0xffd98a, 1.2), false);
      flameI.position.set(0, 0.7, 0);
      g.add(flameI);
    } else if (id === 'sparkfly') {
      // Two little glass wings + a crackle of sparks off the antenna tips.
      for (const wx of [-0.52, 0.52]) {
        const wing = this.mesh(new THREE.CircleGeometry(0.24, 12), new THREE.MeshStandardMaterial({ color: 0xbfeeff, emissive: 0x6fd0e6, emissiveIntensity: 0.5, transparent: true, opacity: 0.55, roughness: 0.2, side: THREE.DoubleSide }), false);
        wing.position.set(wx, 0.28, -0.1);
        wing.rotation.y = wx > 0 ? -0.5 : 0.5;
        wing.scale.y = 1.5;
        g.add(wing);
      }
      const spark = this.mesh(new THREE.OctahedronGeometry(0.09), this.glow(0xd8fbff, 1.3), false);
      spark.position.set(0, 0.86, 0);
      g.add(spark);
    } else if (id === 'aurora') {
      // A glowing halo crown — legendary radiance.
      const halo = this.mesh(new THREE.TorusGeometry(0.34, 0.05, 10, 24), this.glow(0x8affc8, 1.1), false);
      halo.position.set(0, 0.5, 0);
      halo.rotation.x = Math.PI / 2 - 0.35;
      g.add(halo);
      const gem = this.mesh(new THREE.OctahedronGeometry(0.13), this.glow(0xd8fff0, 0.9), false);
      gem.position.set(0, 0.44, 0.34);
      g.add(gem);
    } else if (id === 'nocturne') {
      // A pocket of midnight: darker body glow + a few borrowed stars orbiting.
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const star = this.mesh(new THREE.SphereGeometry(0.045, 8, 8), this.glow(0xd8d0ff, 1.4), false);
        star.position.set(Math.cos(a) * 0.6, 0.4 + Math.sin(a * 1.7) * 0.2, Math.sin(a) * 0.5);
        g.add(star);
      }
      const gem = this.mesh(new THREE.OctahedronGeometry(0.12), this.glow(0x9a86e0, 0.9), false);
      gem.position.set(0, 0.42, 0.34);
      g.add(gem);
    } else if (id === 'smudge') {
      // A worn-down eraser nub for a head, with a smeared trail behind it.
      antennae.visible = false;
      const nub = this.mesh(new THREE.BoxGeometry(0.42, 0.22, 0.3), this.matte(0xe8d8ee));
      nub.position.set(0, 0.5, 0.02);
      nub.rotation.z = 0.18;
      g.add(nub);
      for (const [sx, sr] of [[-0.34, 0.12], [-0.56, 0.08], [-0.74, 0.05]] as const) {
        const smear = this.mesh(new THREE.SphereGeometry(sr, 8, 6), this.matte(shade), false);
        smear.position.set(sx, -0.28, -0.2);
        smear.scale.y = 0.4;
        g.add(smear);
      }
    } else if (id === 'sprout') {
      // Two real leaves off the crown instead of antennae.
      antennae.visible = false;
      for (const lx of [-1, 1]) {
        const leaf = this.mesh(new THREE.SphereGeometry(0.2, 10, 8), this.matte(0x86bd72), false);
        leaf.position.set(lx * 0.16, 0.56, -0.02);
        leaf.scale.set(0.42, 1.15, 0.75);
        leaf.rotation.z = lx * -0.55;
        g.add(leaf);
      }
      const stalk = this.cyl(0.03, 0.04, 0.22, this.matte(0x6d9a5c), 6);
      stalk.position.set(0, 0.44, 0);
      g.add(stalk);
    } else if (id === 'staplet') {
      // A stapler's jaw: a hinged metal plate over the brow, plus staple teeth.
      antennae.visible = false;
      const jaw = this.mesh(new THREE.BoxGeometry(0.66, 0.1, 0.34), this.metal(0xd2d9e0));
      jaw.position.set(0, 0.5, 0.06);
      jaw.rotation.x = -0.22;
      g.add(jaw);
      for (const tx of [-0.18, 0, 0.18]) {
        const tooth = this.mesh(new THREE.BoxGeometry(0.05, 0.12, 0.05), this.metal(0xeef2f6), false);
        tooth.position.set(tx, 0.36, 0.2);
        g.add(tooth);
      }
    } else if (id === 'lampmoth') {
      // Broad dusty wings and feathered antennae — it belongs around the bulb.
      for (const wx of [-1, 1]) {
        const wing = this.mesh(new THREE.SphereGeometry(0.3, 10, 8), this.matte(0xdcc99a), false);
        wing.position.set(wx * 0.46, 0.16, -0.16);
        wing.scale.set(0.28, 0.95, 1.25);
        wing.rotation.y = wx * 0.55;
        g.add(wing);
        const spot = this.mesh(new THREE.CircleGeometry(0.07, 10), this.matte(0x7a6a4a), false);
        spot.position.set(wx * 0.58, 0.22, -0.02);
        spot.rotation.y = wx * 0.55;
        g.add(spot);
      }
    } else if (id === 'quill') {
      // A single tall feather, and a bead of ink at the nib.
      antennae.visible = false;
      const shaft = this.cyl(0.02, 0.035, 0.72, this.matte(0xf0e4f4), 6);
      shaft.position.set(0.06, 0.72, -0.04);
      shaft.rotation.z = -0.3;
      g.add(shaft);
      for (let i = 0; i < 5; i++) {
        const vane = this.mesh(new THREE.SphereGeometry(0.1, 8, 6), this.matte(color), false);
        vane.position.set(0.2 + i * 0.05, 0.62 + i * 0.14, -0.04);
        vane.scale.set(0.9, 0.42, 0.32);
        vane.rotation.z = -0.5;
        g.add(vane);
      }
      const ink = this.mesh(new THREE.SphereGeometry(0.07, 8, 8), this.glow(0xb87ad0, 0.7), false);
      ink.position.set(-0.06, 0.38, 0.06);
      g.add(ink);
    } else if (id === 'glitch') {
      // Torn out of the screen: offset scanline slabs that don't quite line up.
      antennae.visible = false;
      for (let i = 0; i < 5; i++) {
        const bar = this.mesh(
          new THREE.BoxGeometry(0.72, 0.07, 0.62),
          this.glow(i % 2 === 0 ? 0x7ce0ff : 0xff5f8f, 0.75),
          false
        );
        // Each slab is nudged sideways — the creature never fully resolves.
        bar.position.set((i % 2 === 0 ? 1 : -1) * (0.06 + i * 0.03), 0.12 + i * 0.16, 0);
        g.add(bar);
      }
    }
  }

  // ---- gameplay ----------------------------------------------------------

  // `carryClock` = this is a RETRY after wrecking the desk. The hearts and the desk
  // reset (you couldn't play on otherwise) and the critter re-hides somewhere new, but
  // the CLOCK AND MOVES KEEP RUNNING.
  //
  // That is the entire cost of losing, and it has to exist: a retry used to reset
  // everything, so wrecking the desk was free and the hearts were decoration. Since the
  // day is ranked on TIME, a carried clock means a wreck ruins your rank — while your
  // streak and your Dex, which are the reasons you came back at all, are never at risk
  // from a physics accident you didn't intend. Punish the leaderboard, not the player.
  // `clue` is passed in rather than derived from the species: the day's clues are picked
  // per day AND deduped across the trio (two same-region species used to print the same
  // sentence), so the species alone no longer determines the line. See shared/daily.ts.
  start(species: Species, clue: string, carryClock = false): void {
    this.species = species;
    this.state = 'searching';
    if (!carryClock) {
      this.elapsed = 0;
      this.moves = 0;
      this.moved.clear();
    }
    // ALWAYS reset — a retry must be playable. Only `elapsed` (the ranked total) carries.
    this.attempt = 0;
    this.lives = START_LIVES;
    this.tweens = [];
    this.grabbed = null;
    this.lastTick = 0;
    this.urgent = false;
    sfx.setUrgent(false);
    sfx.huntStart();
    this.onMoves(this.moves);
    this.onLives(this.lives, START_LIVES);
    this.onStatus('');
    this.clearHint();
    this.drawScreen(clue);

    // A pending re-space (the frame changed shape mid-hunt, or since the last one) lands
    // HERE — before the hiding spot is chosen, so the critter is hidden against the desk
    // the player is about to see, not the one they were looking at a moment ago.
    if (this.layoutApplied !== this.portraitLayout) {
      this.relayout();
      this.fitCamera();
    }

    // Reset every prop to its home resting pose + orientation (from the stored
    // homeRotY, NOT the tumbled group.rotation).
    for (const p of this.props) {
      p.fallen = false;
      p.body.collisionFilterMask = MASK_PENNED; // in case a hunt reset mid-drag
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.wakeUp();
      p.body.velocity.setZero();
      p.body.angularVelocity.setZero();
      // homeY is the prop's BASE height; the body origin is its centre.
      p.body.position.set(p.homeX, p.homeY + p.hy, p.homeZ);
      p.body.quaternion.setFromEuler(0, p.homeRotY, 0);
      // Snap the VISUAL groups home too. update() normally syncs these from the
      // bodies, but the hiding-spot search below raycasts against the meshes and
      // runs before the next frame — without this it would test stale positions.
      p.group.position.set(p.homeX, p.homeY, p.homeZ);
      p.group.rotation.set(0, p.homeRotY, 0);
    }
    this.scene.updateMatrixWorld(true);


    // Reset interactive-item state: lamp back on, mug un-spilled, clear puddles.
    this.lampOn = true;
    this.lightTarget = 1;
    this.mugSpilled = false;
    this.steamT = 0;
    for (const obj of this.ephemera) obj.removeFromParent();
    this.ephemera = [];
    if (this.phoneCanvas) this.drawPhone(null);
    this.typedText = '';
    if (this.plantFoliage) this.plantFoliage.rotation.z = 0;
    for (const cone of this.speakerCones) cone.scale.setScalar(1);
    for (const key of this.keyKeys) key.position.y = 0.25;
    this.syncKeys();

    const diff = DIFF[species.rarity];
    this.critterBaseScale = diff.scale;
    this.limit = diff.limit;

    // Pick the spot BEFORE building the critter — its camouflage tint depends on
    // what it's hiding on. Weighted 70% toward the clue's REGION (not a category:
    // a category only ever held 2-3 props, so naming one gave the answer away).
    // The exact spot stays per-player random, so the shared daily clue can't be
    // spoiled in the comments.
    const hideable = this.props.filter((p) => p.canHide);
    const inRegion = hideable.filter((p) => p.region === species.haunt);
    const pool = inRegion.length && Math.random() < 0.7 ? inRegion : hideable;

    // Then PROVE the spot actually hides it. Sitting "behind a canHide prop" is
    // not the same as being out of sight: a short prop (a crumpled ball, a coaster)
    // leaves the critter in plain view from this low camera, and a hunt that
    // starts with the answer on screen is no hunt.
    //
    // Search in widening rings — preferred region first, then ANY hiding spot on
    // the desk — retrying the jitter a few times per candidate (the random offset
    // can nudge an otherwise-good spot into the open). Only a desk with nowhere to
    // hide at all falls through to the last candidate.
    const shuffled = (list: Prop[]): Prop[] => list.slice().sort(() => Math.random() - 0.5);
    let spot = pool[0]!;
    let at = this.hideSpotFor(spot);
    search: for (const list of [shuffled(pool), shuffled(hideable)]) {
      for (const cand of list) {
        for (let k = 0; k < 4; k++) {
          const pos = this.hideSpotFor(cand);
          if (this.isOccluded(pos)) {
            spot = cand;
            at = pos;
            break search;
          }
        }
      }
    }

    this.critter.removeFromParent();
    this.critter = this.buildCritter(species.color, species.shade, species.id, spot.tint);
    this.critter.scale.setScalar(this.critterBaseScale);
    this.critter.visible = true;
    this.scene.add(this.critter);
    this.critter.position.copy(at);
  }

  // Where the critter would sit if it hid at this prop: tucked in behind it
  // (away from the camera), set back by the prop's own depth so a deep prop hides
  // it deeper. Jittered so the spot isn't identical every time.
  private hideSpotFor(p: Prop): THREE.Vector3 {
    return new THREE.Vector3(
      p.homeX + (Math.random() - 0.5) * 0.4,
      0.38,
      p.homeZ - p.hz - 0.3,
    );
  }

  // Is this point hidden from EVERY camera position the player can reach without
  // moving anything?
  //
  // Testing only the resting camera isn't enough: the view eases toward the cursor
  // (the parallax roam in update()), so a spot that's covered head-on can come into
  // view just by sweeping the mouse — the critter would be findable without a single
  // rummage. So we test the corners of the roam envelope too, and demand the spot be
  // hidden from all of them. Keep these offsets in step with the roam multipliers in
  // update(), or this check quietly stops matching what the player can actually see.
  private isOccluded(pos: THREE.Vector3): boolean {
    const targets: THREE.Object3D[] = this.props.map((p) => p.group);
    for (const [cx, cy] of [[0, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      this.tmpCam.set(this.camBasePos.x + cx * 1.1, this.camBasePos.y - cy * 0.5, this.camBasePos.z);
      this.tmpOff.copy(pos).sub(this.tmpCam);
      const dist = this.tmpOff.length();
      this.raycaster.set(this.tmpCam, this.tmpOff.normalize());
      const hit = this.raycaster.intersectObjects(targets, true)[0];
      if (!hit || hit.distance >= dist - 0.05) return false; // visible from here
    }
    return true;
  }

  private onDown(e: PointerEvent): void {
    if (this.state !== 'searching') return;
    this.setPointer(e);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets: THREE.Object3D[] = this.props.map((p) => p.group);
    targets.push(this.critter);
    if (this.deskOccluder) targets.push(this.deskOccluder);
    const hit = this.raycaster.intersectObjects(targets, true)[0];
    if (!hit) return;
    const owner = this.ownerOf(hit.object);
    if (!owner) return;
    const kind = owner.userData.kind;
    if (kind === 'desk') return; // the desktop only blocks the ray, nothing to grab
    if (kind === 'critter') {
      this.doCatch();
      return;
    }
    const prop = this.props.find((p) => p.group === owner);
    if (!prop) return;
    if (prop.fallen) return; // a prop knocked off the desk stays down — not pickable
    this.grabbed = prop;
    // The held prop stays DYNAMIC and is driven by velocity (see update()). It used
    // to be switched to KINEMATIC, which cannon treats as infinite mass — so a
    // sheet of paper shoved the monitor across the desk exactly as hard as the
    // monitor shoved the paper. Keeping it dynamic means momentum transfer respects
    // the real masses.
    prop.body.wakeUp();
    prop.body.velocity.setZero();
    prop.body.angularVelocity.setZero();
    // Let the thing in your hand cross the edge lips. They exist to stop ordinary
    // rummaging from sweeping props off the desk, but they shouldn't stop you from
    // deliberately carrying one over the side — that choice is the one that costs a
    // life, and being fenced in made the desk edge feel like an invisible wall.
    prop.body.collisionFilterMask = MASK_FREE;
    // Whatever is stacked on this prop must not be mistaken for the surface it
    // rests on, or it climbs its own passengers (see supportHeight/stackedOn).
    this.carried = this.stackedOn(prop);
    this.dragPlane.setFromNormalAndCoplanarPoint(UP, new THREE.Vector3(0, DESK_TOP, 0));
    if (this.rayToPlane(e)) {
      this.grabOffX = prop.body.position.x - this.dragPoint.x;
      this.grabOffZ = prop.body.position.z - this.dragPoint.z;
    }
    this.dragTX = prop.body.position.x;
    this.dragTZ = prop.body.position.z;
    // Defer counting a move until this actually becomes a drag (onMove), so a
    // tap that only "uses" an interactive item doesn't cost a rummage move.
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.dragging = false;
  }

  // ---- interactive items -------------------------------------------------

  // Desk lamp = a light switch. Off → the room dims to moonlight and the
  // critter's emissive eye-glints stand out in the shadows.
  private toggleLamp(): void {
    this.lampOn = !this.lampOn;
    this.lightTarget = this.lampOn ? 1 : 0;
    sfx.click();
  }

  // Tap the phone → it lights up with a (silly) notification and buzzes.
  private buzzPhone(prop: Prop): void {
    const notifs = ['did you eat today?', '1 new deskling nearby 👀', 'Battery: 1% 🔋', 'ur streak misses u', 'Meeting in 2 min', 'wyd', 'Mom: call me back'];
    this.drawPhone(notifs[Math.floor(Math.random() * notifs.length)]!);
    sfx.buzz();
    prop.body.wakeUp();
    prop.body.velocity.set((Math.random() - 0.5) * 1.0, 1.3, (Math.random() - 0.5) * 1.0);
    prop.body.angularVelocity.set(0, (Math.random() - 0.5) * 7, 0);
  }

  // Tap the monitor → the screen flares brighter for a moment, with a blip.
  private tapMonitor(): void {
    this.screenPulse = 0.5;
    sfx.blip();
  }

  // Tap the keyboard → a few keys depress with a clack, and letters appear on
  // the monitor as if you're typing.
  private typeKeyboard(): void {
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const key = this.keyKeys[Math.floor(Math.random() * this.keyKeys.length)];
      if (!key) continue;
      const kx = key.position.x;
      const kz = key.position.z;
      key.position.y = 0.25;
      this.tweens.push({
        target: key.position, fromX: kx, fromY: 0.25, fromZ: kz, toX: kx, toY: 0.19, toZ: kz, t: 0, dur: 0.05, ease: easeOutCubic,
        onDone: () => this.tweens.push({ target: key.position, fromX: kx, fromY: 0.19, fromZ: kz, toX: kx, toY: 0.25, toZ: kz, t: 0, dur: 0.12, ease: easeOutCubic }),
      });
    }
    sfx.clack(0.6);
    const chars = 'asdfghjklqwertyuiop ';
    this.typedText += chars[Math.floor(Math.random() * chars.length)];
    if (this.typedText.length > 20) this.typedText = '';
    this.screenPulse = Math.max(this.screenPulse, 0.18);
    this.drawScreen(this.currentClue);
  }

  // Brush the plant → the foliage sways and rustles.
  private swayPlant(): void {
    const f = this.plantFoliage;
    if (!f) return;
    const rx = f.rotation.x;
    const ry = f.rotation.y;
    this.tweens.push({
      target: f.rotation, fromX: rx, fromY: ry, fromZ: 0, toX: rx, toY: ry, toZ: 0.18, t: 0, dur: 0.12, ease: easeOutCubic,
      onDone: () => this.tweens.push({ target: f.rotation, fromX: rx, fromY: ry, fromZ: 0.18, toX: rx, toY: ry, toZ: 0, t: 0, dur: 0.7, ease: easeOutBack }),
    });
    sfx.rustle();
  }

  // Tap the speaker → the cones pulse with a bass thump.
  private thumpSpeaker(): void {
    for (const c of this.speakerCones) {
      this.tweens.push({
        target: c.scale, fromX: 1, fromY: 1, fromZ: 1, toX: 1.18, toY: 1.18, toZ: 1.18, t: 0, dur: 0.08, ease: easeOutCubic,
        onDone: () => this.tweens.push({ target: c.scale, fromX: 1.18, fromY: 1.18, fromZ: 1.18, toX: 1, toY: 1, toZ: 1, t: 0, dur: 0.22, ease: easeOutBack }),
      });
    }
    sfx.thump();
  }

  // Coffee spills into a spreading puddle when the mug tips over.
  private spillMug(at: THREE.Vector3): void {
    const puddle = this.mesh(new THREE.CircleGeometry(0.75, 24), new THREE.MeshStandardMaterial({ color: PAL.coffee, roughness: 0.15, metalness: 0.1 }), false);
    puddle.rotation.x = -Math.PI / 2;
    puddle.position.set(at.x, DESK_TOP + 0.02, at.z);
    puddle.scale.setScalar(0.1);
    this.scene.add(puddle);
    this.ephemera.push(puddle);
    this.tweens.push({ target: puddle.scale, fromX: 0.1, fromY: 0.1, fromZ: 0.1, toX: 1, toY: 1, toZ: 1, t: 0, dur: 0.7, ease: easeOutCubic });
    sfx.splash();
  }

  // A little wisp of steam rising off the coffee.
  private spawnSteam(at: THREE.Vector3): void {
    const sx = at.x + (Math.random() - 0.5) * 0.24;
    const sz = at.z + (Math.random() - 0.5) * 0.24;
    const puff = this.mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: 0xf4efe6, transparent: true, opacity: 0.16, depthWrite: false }), false);
    puff.position.set(sx, at.y + 0.85, sz);
    this.scene.add(puff);
    this.tweens.push({ target: puff.position, fromX: sx, fromY: at.y + 0.85, fromZ: sz, toX: sx + (Math.random() - 0.5) * 0.3, toY: at.y + 1.9, toZ: sz, t: 0, dur: 1.7, ease: easeOutCubic });
    this.tweens.push({ target: puff.scale, fromX: 1, fromY: 1, fromZ: 1, toX: 0.05, toY: 0.05, toZ: 0.05, t: 0, dur: 1.7, ease: easeOutCubic, onDone: () => this.scene.remove(puff) });
  }

  // The height of the highest surface beneath a held prop — the desk, or the top
  // of another prop (so it can be carried over piles and set down on them).
  //
  // Samples the prop's FOOTPRINT (centre + four corners), not just its centre:
  // a wide prop like a book, dragged half-on a pile, would otherwise balance on
  // whatever single point the centre ray happened to hit and sink through the
  // pile's edge. The max across the samples is the surface it should rest on.
  // The surface height beneath a held prop. Two different questions, two answers:
  //
  //   wide = false (CENTRE ray)      — what should it CLIMB onto?
  //   wide = true  (FOOTPRINT max)   — what must it not SINK THROUGH?
  //
  // They have to differ, and each rule fixes a bug the other one causes:
  //  - Climbing on the footprint max is the levitation bug: a book is 2.6 x 1.8, so
  //    a corner always clips something tall nearby (the canister, the tissue box) and
  //    the book rides up on top of whatever it grazed. Only what's under the MIDDLE
  //    of a thing should hold it up.
  //  - Sinking to the centre ray is the pile-shoving bug: as a book slides off a
  //    stack its centre clears the stack first, so it starts descending while still
  //    overlapping the book below, clips it, and knocks the pile apart. Its FULL
  //    footprint has to be clear before it may drop.
  //
  // Either way it skips the held prop itself, and anything RESTING ON it — otherwise
  // grabbing the bottom book of a stack finds the book on top of it, calls that the
  // floor, and lifts the bottom book onto the pile.
  private supportHeight(prop: Prop, tx: number, tz: number, wide: boolean): number {
    const from = new CANNON.Vec3();
    const to = new CANNON.Vec3();
    const hx = prop.hx * 0.8;
    const hz = prop.hz * 0.8;
    const samples = wide
      ? ([[0, 0], [hx, hz], [-hx, hz], [hx, -hz], [-hx, -hz]] as const)
      : ([[0, 0]] as const);
    let best = DESK_TOP;
    for (const [ox, oz] of samples) {
      from.set(tx + ox, 12, tz + oz);
      to.set(tx + ox, -6, tz + oz);
      // raycastAll, not raycastClosest: the nearest hit from above is the held prop
      // itself, which would mask whatever it's being carried over.
      this.world.raycastAll(from, to, { skipBackfaces: true }, (res: CANNON.RaycastResult) => {
        if (!res.body || res.body === prop.body || this.carried.has(res.body)) return;
        // Anything above MAX_CARRY_Y is scenery you can bump into, not a shelf you can
        // climb — chiefly the monitor's screen housing, which a held prop would
        // otherwise ride all the way up. Ignoring it here lets the prop keep its
        // desk-level support and simply collide with the screen instead.
        const y = res.hitPointWorld.y;
        if (y > MAX_CARRY_Y) return;
        if (y > best) best = y;
      });
    }
    return best;
  }

  // Everything currently stacked on top of `prop` (and on top of those, etc).
  // They must be ignored when working out what the prop is resting on, or the
  // prop tries to climb its own passengers. They aren't attached — once the prop
  // slides out from under them they just fall, which is the point.
  private stackedOn(prop: Prop): Set<CANNON.Body> {
    const out = new Set<CANNON.Body>();
    const queue: Prop[] = [prop];
    while (queue.length) {
      const base = queue.shift()!;
      const baseTop = base.body.position.y + base.hy;
      for (const p of this.props) {
        if (p === prop || out.has(p.body)) continue;
        // Its underside sits at or above our top surface...
        if (p.body.position.y - p.hy < baseTop - 0.12) continue;
        // ...and its footprint overlaps ours, so it's actually on us.
        const ox = base.hx + p.hx - Math.abs(base.body.position.x - p.body.position.x);
        const oz = base.hz + p.hz - Math.abs(base.body.position.z - p.body.position.z);
        if (ox <= 0 || oz <= 0) continue;
        out.add(p.body);
        queue.push(p);
      }
    }
    return out;
  }

  // Body up-axis · world up (1 = upright, <0.4 = tipped over).
  private uprightness(b: CANNON.Body): number {
    const q = b.quaternion;
    return 1 - 2 * (q.x * q.x + q.z * q.z);
  }

  private onMove(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.aimX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    this.aimY = clamp(-(((e.clientY - rect.top) / rect.height) * 2 - 1), -1, 1);

    const prop = this.grabbed;
    if (!prop || this.state !== 'searching') return;
    if (!this.dragging) {
      // Below the threshold it's still a potential tap — don't move it yet.
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) < 7) return;
      this.dragging = true;
      if (!this.moved.has(prop)) {
        this.moved.add(prop);
        this.moves += 1;
        this.onMoves(this.moves);
      }
      sfx.grab();
    }
    if (!this.rayToPlane(e)) return;
    // Allow dragging slightly past the desk edges — release it there and it
    // falls off (costing a life). Normal centre rummaging stays safe. The body
    // itself chases this target in update() at a bounded speed.
    //
    // These bounds come from the LIVE desk (deskHX/deskHZ), never a literal. Hardcoded to
    // the landscape desk they became an invisible wall in portrait: that desk runs to
    // z +7.2, so a clamp at 5.2 stopped every drag two units short of the front edge —
    // carrying a prop off the front, the one deliberate way to spend a life, was
    // impossible — and the -4.4 back bound fenced off the whole rear third where the
    // monitor and the plant live.
    this.dragTX = clamp(this.dragPoint.x + this.grabOffX, -(this.deskHX + OVER_X), this.deskHX + OVER_X);
    this.dragTZ = clamp(this.dragPoint.z + this.grabOffZ, -(this.deskHZ + OVER_BACK), this.deskHZ + OVER_FRONT);
  }

  private onUp(e: PointerEvent): void {
    if (this.grabbed) {
      const prop = this.grabbed;
      this.grabbed = null;
      this.carried.clear();
      // Hand it straight back to physics in whatever pose it's in. Props used to
      // slerp themselves back upright on release, which meant nothing you knocked
      // over ever STAYED over — the mess undid itself and the physics read as
      // fake. A toppled prop now stays toppled for the rest of the hunt.
      prop.body.type = CANNON.Body.DYNAMIC;
      prop.body.wakeUp();
      // The lips contain it again the moment it leaves your hand. If you let go
      // out past the edge, there's now nothing holding it up — it falls, which is
      // the point.
      prop.body.collisionFilterMask = MASK_PENNED;
      if (this.dragging) {
        sfx.drop();
      } else if (prop.interact) {
        // A tap on an interactive item: use it (no move counted).
        prop.interact();
      }
    }
    if (e.pointerType === 'touch') {
      this.aimX = 0;
      this.aimY = 0;
    }
  }

  private doCatch(): void {
    if (this.state !== 'searching') return;
    this.state = 'found';
    this.grabbed = null;
    this.clearHint();
    this.foundT = 0;
    this.critter.getWorldPosition(this.worldPos);
    this.focus.copy(this.worldPos);
    // Reset idle squash so the celebration tweens own the pose.
    if (this.critterBody) this.critterBody.scale.set(1, 1, 1);
    this.confetti(this.worldPos, [this.species.color, this.species.shade, 0xffcf6b, 0xf3ecd8]);
    const s0 = this.critterBaseScale;
    const s1 = s0 + 0.35;
    this.tweens.push({ target: this.critter.scale, fromX: s0, fromY: s0, fromZ: s0, toX: s1, toY: s1, toZ: s1, t: 0, dur: 0.35, ease: easeOutBack });
    // Happy hop: up, then settle.
    const py = this.critter.position.y;
    const px = this.critter.position.x;
    const pz = this.critter.position.z;
    this.tweens.push({
      target: this.critter.position, fromX: px, fromY: py, fromZ: pz, toX: px, toY: py + 0.55, toZ: pz, t: 0, dur: 0.3, ease: easeOutCubic,
      onDone: () => this.tweens.push({ target: this.critter.position, fromX: px, fromY: py + 0.55, fromZ: pz, toX: px, toY: py + 0.1, toZ: pz, t: 0, dur: 0.28, ease: easeOutBack }),
    });
    this.onStatus('Gotcha!');
    sfx.catch();
    window.setTimeout(() => this.onCaught(this.species, this.moves, this.elapsed * 1000), 1650);
  }

  // Out of hearts. SHOW THE PLAYER WHERE IT WAS before handing off to the lose screen.
  //
  // A loss that just says "it got away" teaches nothing and reads as arbitrary — you
  // never learn that it was inside the mug, so you never learn that inside-the-mug is
  // a place to look. Easing the camera onto the spot turns the loss into information,
  // and "it was WHERE?" is a much better feeling than a shrug.
  private revealDefeat(reason: LoseReason): void {
    this.state = 'revealed';
    this.grabbed = null;
    this.clearHint();
    this.foundT = 0;
    // Stop ducking — the hunt is over, there is nothing left to tick.
    this.urgent = false;
    sfx.setUrgent(false);
    // The two defeats sound different because they ARE different: the lose screen names
    // which mistake you made, and the audio shouldn't blur what the copy separates.
    if (reason === 'timeout') sfx.timeout();
    else sfx.fail();
    sfx.reveal();
    this.onStatus(reason === 'timeout' ? "Time's up — there it is…" : 'There it is…');

    this.critter.getWorldPosition(this.worldPos);
    this.focus.copy(this.worldPos);
    this.critter.visible = true;

    // X-RAY IT. Just pointing the camera at the spot reveals nothing — the critter is
    // still behind the prop it was hiding behind, so all the player sees is the same
    // speaker they already stared at. Draw it THROUGH the clutter instead
    // (depthTest off, drawn last), so the answer is unmissable AND still in place:
    // "it was behind the speaker" is the lesson, and you can only learn it by seeing
    // the critter and the speaker at the same time.
    this.critter.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        mat.depthTest = false;
        mat.depthWrite = false;
      }
      o.renderOrder = 999;
    });

    const s0 = this.critter.scale.x;
    const s1 = s0 * 1.5;
    this.tweens.push({ target: this.critter.scale, fromX: s0, fromY: s0, fromZ: s0, toX: s1, toY: s1, toZ: s1, t: 0, dur: 0.4, ease: easeOutBack });
    this.markCritter(true);

    window.setTimeout(() => this.onLose(this.species, reason), 2400);
  }

  // A glowing pin floating over the critter — used both for the anti-frustration hint
  // and for the reveal on defeat. `throughWalls` draws it over the clutter (the reveal
  // wants to be seen; the hint is a nudge and should still respect the scene).
  private markCritter(throughWalls = false): void {
    this.critter.getWorldPosition(this.worldPos);
    const m = this.mesh(new THREE.SphereGeometry(0.14, 10, 10), this.glow(0xffcf6b, 1.2), false);
    m.position.set(this.worldPos.x, this.worldPos.y + 2.4, this.worldPos.z);
    if (throughWalls && !Array.isArray(m.material)) {
      m.material.depthTest = false;
      m.renderOrder = 999;
    }
    this.scene.add(m);
    this.hintMark = m;
  }

  private loseLife(prop: Prop): void {
    // The prop is left where it fell — it stays down on the floor, not
    // respawned. Losing it off the desk just costs a life.
    if (this.grabbed === prop) this.grabbed = null;

    this.lives -= 1;
    this.onLives(this.lives, START_LIVES);
    if (this.lives <= 0) {
      this.revealDefeat('wrecked');
    } else {
      sfx.lose();
      // The last warning names the stake. A generic "careful" on every drop never
      // tells the player how close they are to losing the hunt.
      this.onStatus(this.lives === 1 ? 'One more drop and it escapes!' : 'Careful — keep it on the desk!');
      window.setTimeout(() => {
        if (this.state === 'searching') this.onStatus('');
      }, 1400);
    }
  }

  // ---- helpers -----------------------------------------------------------

  private setPointer(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private ownerOf(obj: THREE.Object3D): THREE.Object3D | null {
    let o: THREE.Object3D | null = obj;
    while (o && !o.userData.kind) o = o.parent;
    return o;
  }

  private rayToPlane(e: PointerEvent): boolean {
    this.setPointer(e);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.ray.intersectPlane(this.dragPlane, this.dragPoint) !== null;
  }

  private puff(at: THREE.Vector3, color = 0xffcf6b): void {
    for (let i = 0; i < 12; i++) {
      const dot = this.mesh(new THREE.SphereGeometry(0.08, 6, 6), new THREE.MeshBasicMaterial({ color }), false);
      dot.position.copy(at);
      this.scene.add(dot);
      const dir = new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 1.5, (Math.random() - 0.5) * 2);
      this.tweens.push({ target: dot.position, fromX: at.x, fromY: at.y, fromZ: at.z, toX: at.x + dir.x, toY: at.y + dir.y, toZ: at.z + dir.z, t: 0, dur: 0.5, ease: easeOutCubic, onDone: () => this.scene.remove(dot) });
    }
  }

  // A proper celebration burst: species-colored flecks thrown up and out.
  private confetti(at: THREE.Vector3, colors: number[]): void {
    for (let i = 0; i < 30; i++) {
      const col = colors[i % colors.length]!;
      const fleck = this.mesh(new THREE.BoxGeometry(0.1, 0.14, 0.02), new THREE.MeshBasicMaterial({ color: col }), false);
      fleck.position.copy(at);
      fleck.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      this.scene.add(fleck);
      const a = Math.random() * Math.PI * 2;
      const r = 0.6 + Math.random() * 1.6;
      const up = 0.7 + Math.random() * 1.5;
      const dur = 0.65 + Math.random() * 0.45;
      this.tweens.push({
        target: fleck.position,
        fromX: at.x, fromY: at.y, fromZ: at.z,
        toX: at.x + Math.cos(a) * r, toY: at.y + up - 1.3, toZ: at.z + Math.sin(a) * r,
        t: 0, dur, ease: easeOutCubic,
        onDone: () => this.scene.remove(fleck),
      });
    }
    this.puff(at);
  }

  private clearHint(): void {
    if (this.hintMark) {
      this.scene.remove(this.hintMark);
      this.hintMark = null;
    }
  }


  // ---- loop --------------------------------------------------------------

  update(dt: number): void {
    // The held prop is a DYNAMIC body steered by velocity toward the cursor — it is
    // NOT teleported onto its target and NOT made kinematic.
    //
    // Both of those were the old design and both made the prop in your hand behave
    // like an immovable wall: cannon gives a kinematic body infinite mass, and the
    // post-step position snap let it pass through anything that resisted. A sheet of
    // paper could therefore bulldoze the monitor. Steering a dynamic body means the
    // solver settles contacts using the REAL masses, so light things skitter off
    // heavy ones and heavy things plough through light ones.
    //
    // The cost is that the held prop lags the cursor when it's pushing against
    // something heavy. That lag IS the weight — don't "fix" it by snapping.
    if (this.grabbed && dt > 0) {
      const b = this.grabbed.body;
      b.wakeUp();
      const dx = this.dragTX - b.position.x;
      const dz = this.dragTZ - b.position.z;
      const dist = Math.hypot(dx, dz);
      const maxD = DRAG_SPEED * dt;
      const s = dist > maxD ? maxD / dist : 1;
      const tx = b.position.x + dx * s;
      const tz = b.position.z + dz * s;
      // Horizontal steering. Vertical is handled separately below, because the two
      // directions want completely different rules.
      b.velocity.x = (tx - b.position.x) / dt;
      b.velocity.z = (tz - b.position.z) / dt;
      const flat = Math.hypot(b.velocity.x, b.velocity.z);
      if (flat > DRAG_SPEED) {
        b.velocity.x *= DRAG_SPEED / flat;
        b.velocity.z *= DRAG_SPEED / flat;
      }

      // Vertical: the prop hovers GRAB_LIFT clear of what's under it. It RISES to
      // climb onto whatever its centre passes over, SINKS only once its whole
      // footprint is clear of what it's leaving, and otherwise HOLDS its height.
      //
      // The three cases are separate on purpose (see supportHeight): rising on the
      // centre stops it levitating onto things it merely grazes, and sinking only on
      // a clear footprint stops it clipping the pile it's being lifted off — which is
      // what knocked stacks apart. Sinking is also speed-clamped, because a forced
      // fast descent rams the prop straight through whatever is beneath it (the solver
      // can't push back against a velocity that's overwritten every frame).
      const riseTo = this.supportHeight(this.grabbed, tx, tz, false) + this.grabbed.hy + GRAB_LIFT;
      const floor = this.supportHeight(this.grabbed, tx, tz, true) + this.grabbed.hy + GRAB_LIFT;
      if (b.position.y < riseTo) {
        b.velocity.y = Math.min((riseTo - b.position.y) / dt, CLIMB_SPEED);
      } else if (b.position.y > floor) {
        b.velocity.y = Math.max((floor - b.position.y) / dt, -DROP_SPEED);
      } else {
        // Hovering over an overhang: hold this height. Cancel gravity rather than
        // zeroing the velocity — cannon adds g*dt inside the step, so a zero here
        // still sags, and the sag is what re-contacts the pile and drags it along.
        b.velocity.y = -this.world.gravity.y * dt;
      }
      b.angularVelocity.setZero();
      // Ease the held prop upright toward its default pose rather than snapping.
      this.tmpQuat.setFromEuler(0, this.grabbed.homeRotY, 0);
      b.quaternion.slerp(this.tmpQuat, Math.min(1, dt * 5), b.quaternion);
    }

    this.world.step(1 / 60, dt, 3);

    // Sync meshes. Render from cannon-es' interpolated pose so tumbling props
    // glide smoothly between fixed physics substeps instead of stepping. A
    // grabbed prop is posed directly above, so read its raw pose.
    for (const p of this.props) {
      const b = p.body;
      const raw = p === this.grabbed;
      const pos = raw ? b.position : b.interpolatedPosition;
      const q = raw ? b.quaternion : b.interpolatedQuaternion;
      p.group.quaternion.set(q.x, q.y, q.z, q.w);
      // The body origin is the prop's centre but the group's origin is its base,
      // so walk back down half a height ALONG THE PROP'S OWN UP AXIS (rotated —
      // a prop lying on its side is offset sideways, not downward).
      this.tmpOff.set(0, -p.hy, 0).applyQuaternion(p.group.quaternion);
      p.group.position.set(pos.x + this.tmpOff.x, pos.y + this.tmpOff.y, pos.z + this.tmpOff.z);
      // Count a fall once — the prop then rests on the floor (stays down).
      if (!p.fallen && b.position.y < FALL_Y && this.state === 'searching') {
        p.fallen = true;
        this.loseLife(p);
      }
    }


    // Lamp switch: ease the room lighting toward the on/off target.
    this.lightLevel += (this.lightTarget - this.lightLevel) * Math.min(1, dt * 6);
    const L = this.lightLevel;
    // The key IS the lamp, so it dies with it (only a sliver left to keep
    // shadow shapes alive). The cool fill/moon barely dims — with the lamp off,
    // moonlight + the monitor are all you have, and the critter's emissive eye
    // glints become the way to find it.
    this.keyLight.intensity = this.baseKey * (0.04 + 0.96 * L);
    this.hemiLight.intensity = this.baseHemi * (0.4 + 0.6 * L);
    this.fillLight.intensity = this.baseFill * (0.7 + 0.3 * L);
    if (this.lampLight) this.lampLight.intensity = this.baseLamp * L;
    if (this.lampBulbMat) this.lampBulbMat.emissiveIntensity = this.baseBulb * L;

    // Monitor tap: a brief brightness flare.
    if (this.screenPulse > 0 && this.screenMat) {
      this.screenPulse = Math.max(0, this.screenPulse - dt);
      this.screenMat.emissiveIntensity = 0.62 + this.screenPulse * 1.4;
    }

    // Mug: spills a coffee puddle when tipped; steams gently while upright.
    if (this.mugProp && this.state === 'searching') {
      const b = this.mugProp.body;
      const up = this.uprightness(b);
      // Spill/steam off the mug's BASE (group origin), not its body origin —
      // the latter is now half a mug up, which would float the steam.
      const at = this.mugProp.group.position;
      if (!this.mugSpilled && up < 0.4) {
        this.mugSpilled = true;
        this.spillMug(at);
      }
      if (!this.mugSpilled && up > 0.8) {
        this.steamT -= dt;
        if (this.steamT <= 0) {
          this.steamT = 0.5;
          this.spawnSteam(at);
        }
      }
    }

    const hadTweens = this.tweens.length > 0;
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i]!;
      tw.t = Math.min(tw.t + dt, tw.dur);
      const k = tw.ease(tw.t / tw.dur);
      tw.target.x = tw.fromX + (tw.toX - tw.fromX) * k;
      tw.target.y = tw.fromY + (tw.toY - tw.fromY) * k;
      tw.target.z = tw.fromZ + (tw.toZ - tw.fromZ) * k;
      if (tw.t >= tw.dur) {
        this.tweens.splice(i, 1);
        tw.onDone?.();
      }
    }
    // A tween may have moved a keycap (typing depresses them). The caps are instances, so
    // their transforms have to be pushed into the instance matrices or the movement is
    // invisible. Only runs while something is actually tweening — not in the idle frame.
    if (hadTweens) this.syncKeys();

    if (this.state === 'searching') {
      this.elapsed += dt;
      this.attempt += dt;
      // The HUD counts DOWN. A count-up timer is a stopwatch; a count-down timer is a
      // threat, and the player has to be able to feel the hunt getting away from them.
      const left = Math.max(0, this.limit - this.attempt);
      this.onTick(left * 1000);

      // Duck the music, then tick once a second over the last ten. With the hint pin gone
      // this IS the anti-frustration channel: it tells you you're running out without
      // telling you where to look, which is the trade the pin got wrong.
      const urgent = left <= URGENT_FROM;
      if (urgent !== this.urgent) {
        this.urgent = urgent;
        sfx.setUrgent(urgent);
      }
      const whole = Math.ceil(left);
      if (whole <= TICK_FROM && whole > 0 && whole !== this.lastTick) {
        this.lastTick = whole;
        sfx.tick(whole);
      }

      if (this.attempt >= this.limit) {
        this.revealDefeat('timeout');
        return;
      }

      // Idle life: breathing squash, antenna sway, the occasional blink.
      // Amplitudes are tiny so nothing telegraphs through cover.
      if (this.critter.visible && this.critterBody) {
        const t = this.elapsed;
        this.critterBody.scale.y = 1 + Math.sin(t * 2.6) * 0.045;
        this.critterBody.scale.x = 1 - Math.sin(t * 2.6) * 0.022;
        if (this.critterAntennae) this.critterAntennae.rotation.z = Math.sin(t * 1.7) * 0.09;
        this.blinkT -= dt;
        const lidScale = this.blinkT < 0.13 ? 0.12 : 1;
        for (const eye of this.critterEyes) eye.scale.y = lidScale;
        if (this.blinkT <= 0) this.blinkT = 2.2 + Math.random() * 3.4;
      }
    }
    if ((this.state === 'found' || this.state === 'revealed') && this.critter.visible) {
      this.critter.rotation.y += dt * 1.2;
      this.foundT = Math.min(1, this.foundT + dt * 1.4);
    }

    // While holding a prop, freeze the camera exactly where it was — don't ease
    // it back toward centre (that read as the view sliding to the middle when
    // you grabbed). It resumes following the cursor on release.
    if (!this.grabbed) {
      const k = Math.min(1, dt * 4);
      this.curX += (this.aimX - this.curX) * k;
      this.curY += (this.aimY - this.curY) * k;
    }
    // The same roamScale the camera fit solved against — if these two ever disagree, props
    // slide off the frame edge exactly where the fit promised they wouldn't.
    const r = this.roamScale;
    this.camera.position.set(this.camBasePos.x + this.curX * ROAM.posX * r, this.camBasePos.y - this.curY * ROAM.posY * r, this.camBasePos.z);
    this.lookMix.set(this.camBaseLook.x + this.curX * ROAM.lookX * r, this.camBaseLook.y + this.curY * ROAM.lookY * r, this.camBaseLook.z);
    if (this.state === 'found' || this.state === 'revealed') {
      // Ease in toward the critter — for the catch celebration, or to show the player
      // the spot they failed to find.
      const f = easeOutCubic(this.foundT);
      this.focusCam.set(this.focus.x * 0.55, this.focus.y + 2.4, this.focus.z + 4.6);
      this.camera.position.lerpVectors(this.camera.position, this.focusCam, f * 0.55);
      this.lookMix.lerpVectors(this.lookMix, this.focus, f * 0.75);
    }
    this.camera.lookAt(this.lookMix);
  }

  render(): void {
    this.composer.render();
  }

  // A prop's REAL collider volumes, in world space, at its home pose.
  //
  // Read off the cannon body rather than from hx/hy/hz, because those are the prop's
  // FOOTPRINT and several props reach outside it by design — the pencils above the pen cup,
  // the mug's handle, the monitor's screen housing. Anything that reasons about props
  // touching each other has to use the shapes, or it is reasoning about a prop that doesn't
  // exist.
  private colliderBoxes(p: Prop): Box[] {
    const out: Box[] = [];
    const yaw = new THREE.Quaternion().setFromAxisAngle(UP, p.homeRotY);
    const origin = new THREE.Vector3(p.homeX, p.homeY + p.hy, p.homeZ); // body origin = centre
    const off = new THREE.Vector3();
    const half = new THREE.Vector3();

    p.body.shapes.forEach((shape, i) => {
      const so = p.body.shapeOffsets[i]!;
      off.set(so.x, so.y, so.z).applyQuaternion(yaw);
      // Half-extents per shape type. Cylinders are Y-axis in cannon-es; take the radius on
      // both horizontal axes. A rotated shape (the speaker's tweeter) is treated as its
      // circumscribing box — conservative on purpose: erring large only adds clearance.
      const s = shape as CANNON.Box & CANNON.Cylinder & CANNON.Sphere;
      if (s.halfExtents) half.set(s.halfExtents.x, s.halfExtents.y, s.halfExtents.z);
      else if (s.radiusTop !== undefined) {
        const r = Math.max(s.radiusTop, s.radiusBottom ?? s.radiusTop);
        half.set(r, (s.height ?? 0) / 2, r);
      } else if (s.radius !== undefined) half.set(s.radius, s.radius, s.radius);
      else half.set(0.2, 0.2, 0.2);

      // Yaw can swing a long shape across the axes, so grow the box to cover the rotation
      // rather than pretending the prop is axis-aligned.
      const c = Math.abs(Math.cos(p.homeRotY));
      const sn = Math.abs(Math.sin(p.homeRotY));
      const hx = half.x * c + half.z * sn;
      const hz = half.x * sn + half.z * c;
      const cx = origin.x + off.x;
      const cy = origin.y + off.y;
      const cz = origin.z + off.z;
      out.push({ minX: cx - hx, maxX: cx + hx, minY: cy - half.y, maxY: cy + half.y, minZ: cz - hz, maxZ: cz + hz });
    });
    return out;
  }

  // Re-space the desk for the current frame shape.
  //
  // A phone frame is TALL and the desk is WIDE. Fitting the width forces the camera so far
  // back that its vertical coverage becomes ~30 world units for a desk barely 2 units tall
  // — so the desk reads as a thin band with empty wall above and empty floor below, and no
  // camera setting can fix that, because the camera is not the problem: the SHAPE of what
  // it has to cover is.
  //
  // So on portrait, change the shape. Squeeze the x-spread and stretch the depth. At this
  // camera angle depth projects onto screen HEIGHT, which is the axis a tall frame has to
  // spare — a narrow, deep desk fills a phone the way a wide, shallow one fills a monitor.
  //
  // The danger is FOOTPRINT OVERLAP: squeezing x pushes neighbours into each other, and two
  // props whose footprints intersect at rest interpenetrate and get violently shoved apart
  // on physics step 1 (it cascades — the whole desk scatters). So the squeeze is followed by
  // a relaxation pass that separates any pair that ends up overlapping.
  private relayout(): void {
    const portrait = this.portraitLayout;
    // The DESK ITSELF changes shape first — the props are re-spaced INTO it, so it has to
    // exist before they are placed. Re-spacing props onto a desk that hasn't been reshaped
    // is how you get a prop hovering over the void where the old desk used to be.
    this.applyDeskShape(portrait);

    // See PORTRAIT_KX / PORTRAIT_KZ: KX is the prop-size dial, KZ is the frame-fill dial,
    // and narrowing KX past its optimum backfires. Both are measured; don't eyeball them.
    const KX = portrait ? PORTRAIT_KX : 1;
    const KZ = portrait ? PORTRAIT_KZ : 1;
    // Stay on the desk. Derived from the LIVE desk (which just changed shape), never
    // hardcoded — a limit that outlives the desk it was written for parks props in mid-air.
    const LIM_X = this.deskHX - 0.3;
    const LIM_Z = this.deskHZ - 0.3;
    const clamp = (v: number, lim: number): number => Math.max(-lim, Math.min(lim, v));

    // Portrait is an AUTHORED layout (PORTRAIT_POS), not a scaled one — a scale preserves the
    // ORDER of the props but not the SENSE of the arrangement: it drops the mouse inside the
    // keyboard's footprint and collapses the whole left column under the monitor. A prop with
    // no entry in the table falls back to the (KX, KZ) scale, so adding one degrades instead
    // of teleporting it to the origin.
    for (const p of this.props) {
      const authored = portrait ? PORTRAIT_POS[p.id] : undefined;
      const wantX = authored ? authored[0] : p.baseX * KX;
      const wantZ = authored ? authored[1] : p.baseZ * KZ;
      p.homeX = clamp(wantX, LIM_X - p.hx);
      p.homeZ = clamp(wantZ, LIM_Z - p.hz);
    }

    // Separate the props that now collide — tested against their REAL COLLIDER SHAPES, not
    // their hx/hz footprint.
    //
    // The footprint is bookkeeping and it LIES about several props: the mug's handle, the
    // pencils standing out of the pen holder, and the monitor's screen housing all reach
    // well outside it (that's exactly why MAX_CARRY_Y and the housing rules exist). Relaxing
    // on footprints alone left real shapes interpenetrating, and the solver ejected them on
    // step 1 — measured: one prop launched 1.2 units sideways, the speaker climbed on top of
    // its neighbour, settle drift 1.37 (healthy is ~0.03).
    //
    // The Y test is equally load-bearing: books and sheets are separate bodies stacked ON
    // each other, so they overlap in x/z BY DESIGN. Relaxing without checking height would
    // treat every stack as a collision and blow the piles apart — destroying the
    // excavate-a-layer-at-a-time hunt the desk is built around.
    const GAP = 0.05;
    const boxes = new Map<Prop, Box[]>();
    const refresh = (p: Prop): void => {
      boxes.set(p, this.colliderBoxes(p));
    };
    for (const p of this.props) refresh(p);

    // WHICH AXIS the relaxation is allowed to spend.
    //
    // The obvious rule — separate along whichever axis is penetrating LEAST, i.e. the
    // smallest correction — is exactly wrong in portrait, and it quietly ate most of the
    // re-space. Squeezing x pushes neighbours into each other side-by-side, so the x overlap
    // is the SHALLOW one, so the relaxation kept resolving in x: it shoved the props straight
    // back out along the one axis the whole squeeze exists to save. Measured: props reached
    // 4.46 in x when the squeeze had asked for 3.63, which is why they came out ~25% smaller
    // than the design predicted — while 0.6 units of depth sat unused. It could not even
    // finish the job (two pairs were still overlapping at rest).
    //
    // So in portrait, PREFER DEPTH: a z correction may be up to Z_BIAS times larger than the x
    // one and still be the better trade, because depth is the axis a tall frame has to spare
    // and x is the axis that sets how big every prop reads. Landscape keeps the plain
    // least-penetration rule (bias 1) — there x is not scarce and the authored layout is worth
    // preserving.
    //
    // **1.6 is a MEASURED optimum with a cliff just past it — do not raise it.** Swept against
    // the real props: bias 1 leaves the props reaching 4.04 in x (the squeeze half-undone);
    // 1.6 reaches 3.63, which is the ideal, with ZERO overlaps. But at 2.5 overlaps appear, and
    // at 3 there are THIRTEEN — pushed hard enough, the relaxation drives props deep into each
    // other in z, spawns new collisions, and oscillates instead of converging. (Bias 3 shipped
    // for exactly one build and was caught by the settle check.)
    const Z_BIAS = portrait ? 1.6 : 1;
    const relax = (): void => {
    for (let iter = 0; iter < 220; iter++) {
      let hits = 0;
      for (let i = 0; i < this.props.length; i++) {
        for (let j = i + 1; j < this.props.length; j++) {
          const a = this.props[i]!;
          const b = this.props[j]!;
          let penX = 0;
          let penZ = 0;
          // Worst overlap across every shape pair. Any single intersecting pair is enough
          // to make the solver fire them apart.
          for (const ba of boxes.get(a)!) {
            for (const bb of boxes.get(b)!) {
              if (ba.maxY <= bb.minY + 0.02 || bb.maxY <= ba.minY + 0.02) continue; // stacked
              const ox = Math.min(ba.maxX, bb.maxX) - Math.max(ba.minX, bb.minX) + GAP;
              const oz = Math.min(ba.maxZ, bb.maxZ) - Math.max(ba.minZ, bb.minZ) + GAP;
              if (ox <= 0 || oz <= 0) continue;
              penX = Math.max(penX, ox);
              penZ = Math.max(penZ, oz);
            }
          }
          if (penX <= 0 || penZ <= 0) continue;
          hits++;
          // Push along the cheaper axis, where "cheap" is weighted by Z_BIAS (see above):
          // in portrait a depth correction is worth up to 3x an x one, because x is what
          // sets the camera distance and therefore how big every prop reads.
          if (penZ <= penX * Z_BIAS) {
            const dir = a.homeZ <= b.homeZ ? -1 : 1;
            a.homeZ = clamp(a.homeZ + dir * penZ * 0.5, LIM_Z - a.hz);
            b.homeZ = clamp(b.homeZ - dir * penZ * 0.5, LIM_Z - b.hz);
          } else {
            const dir = a.homeX <= b.homeX ? -1 : 1;
            a.homeX = clamp(a.homeX + dir * penX * 0.5, LIM_X - a.hx);
            b.homeX = clamp(b.homeX - dir * penX * 0.5, LIM_X - b.hx);
          }
          refresh(a);
          refresh(b);
        }
      }
      if (hits === 0) break;
    }
    };
    relax();

    // No prop may STRADDLE THE EDGE OF THE MAT.
    //
    // The mat is a real 0.06-tall static collider, and `touchesMat` raises anything that
    // overlaps it *at all* onto its top. So a prop the re-space leaves half-on and half-off
    // is balanced on a step, with nothing under its outer half — and a round prop simply
    // rolls off it. (Measured: the bottle sat with its rim 0.04 past the mat's edge, toppled,
    // and rolled 1.2 units across the desk. Everything else settled at 0.03.)
    //
    // So: any straddler gets nudged clear by the CHEAPEST move that resolves it — and in
    // portrait, "cheapest" is not "shortest".
    //
    // The same trap as the relaxation, one layer down, and it cost more: a single prop
    // straddling the mat's LEFT EDGE was escaping sideways (a 1.05 push, versus ~1.9 to back
    // out of the mat in depth) and landing at x -3.75 when the squeeze had asked for -2.70.
    // Every OTHER prop sat exactly where it was put — but the fit has to hold the widest one,
    // so that one prop pushed the camera back and shrank the whole desk. Escaping in depth is
    // the longer move and the cheaper one, because depth is free here and width is not.
    //
    // Unlike the relaxation this is a single pass, not an iterative solve, so a strong
    // preference is safe (it cannot oscillate), and the relax() that follows cleans up any
    // overlap the escape creates.
    const X_ESCAPE_COST = portrait ? 3 : 1;
    const matMinX = this.matCX - this.matHX;
    const matMaxX = this.matCX + this.matHX;
    const matMinZ = this.matCZ - this.matHZ;
    const matMaxZ = this.matCZ + this.matHZ;
    for (const p of this.props) {
      const onX = p.homeX - p.hx >= matMinX && p.homeX + p.hx <= matMaxX;
      const onZ = p.homeZ - p.hz >= matMinZ && p.homeZ + p.hz <= matMaxZ;
      const offX = p.homeX + p.hx <= matMinX || p.homeX - p.hx >= matMaxX;
      const offZ = p.homeZ + p.hz <= matMinZ || p.homeZ - p.hz >= matMaxZ;
      if ((onX && onZ) || offX || offZ) continue; // cleanly on, or cleanly clear

      // Escape off the left edge, off the right edge, or back off in depth — ranked by COST,
      // where a sideways escape is X_ESCAPE_COST times its own length (see above).
      const escapes: [number, number, number][] = [
        [matMinX - p.hx - p.homeX, 0, Math.abs(matMinX - p.hx - p.homeX) * X_ESCAPE_COST],
        [matMaxX + p.hx - p.homeX, 0, Math.abs(matMaxX + p.hx - p.homeX) * X_ESCAPE_COST],
        [0, matMinZ - p.hz - p.homeZ, Math.abs(matMinZ - p.hz - p.homeZ)],
        [0, matMaxZ + p.hz - p.homeZ, Math.abs(matMaxZ + p.hz - p.homeZ)],
      ];
      escapes.sort((a, b) => a[2] - b[2]);
      const [dx, dz] = escapes[0]!;
      p.homeX = clamp(p.homeX + dx, LIM_X - p.hx);
      p.homeZ = clamp(p.homeZ + dz, LIM_Z - p.hz);
      refresh(p);
    }

    // Getting off the mat's edge can push a prop into a neighbour, so relax once more. The
    // two constraints are solved in this order — separate, un-straddle, separate — because
    // a prop pressed against its neighbour is a lesser evil than one balanced on a step: the
    // solver can resolve a small overlap, but nothing stops a bottle rolling off a lip.
    relax();

    // Re-seat every prop on whatever it is now standing on. A prop that moved onto the mat
    // must spawn on TOP of it: spawning at DESK_TOP would bury it 0.06 inside, and the solver
    // fires it out hard enough to scatter its neighbours. The lift is recomputed here — never
    // baked in at authoring time — precisely because the re-space moves props.
    for (const p of this.props) {
      p.homeY = p.deskY + (this.touchesMat(p.homeX, p.homeZ, p.hx, p.hz) ? MAT_TOP - DESK_TOP : 0);
    }

    // Move the props (and their bodies) onto the new homes.
    for (const p of this.props) {
      p.body.velocity.setZero();
      p.body.angularVelocity.setZero();
      p.body.position.set(p.homeX, p.homeY + p.hy, p.homeZ);
      p.body.quaternion.setFromEuler(0, p.homeRotY, 0);
      p.group.position.set(p.homeX, p.homeY, p.homeZ);
      p.group.rotation.set(0, p.homeRotY, 0);
    }
    this.scene.updateMatrixWorld(true);
    this.layoutApplied = portrait;
    this.computeFitPoints();
  }

  // The points the camera fit has to keep in frame: the eight corners of EVERY PROP.
  //
  // Not the corners of one big bounding box around them all — a union box has corners no
  // prop occupies (the far-left prop is not also the front-most and the tallest), and
  // fitting those phantom points shoves the camera back and shrinks the desk for nothing.
  // Fit the real geometry and the desk fills the frame.
  private computeFitPoints(): void {
    this.fitPoints = [];
    for (const prop of this.props) {
      // A prop's group origin is its BASE, so it occupies homeY .. homeY + 2*hy.
      for (const dx of [-prop.hx, prop.hx]) {
        for (const dz of [-prop.hz, prop.hz]) {
          this.fitPoints.push(new THREE.Vector3(prop.homeX + dx, prop.homeY, prop.homeZ + dz));
          this.fitPoints.push(new THREE.Vector3(prop.homeX + dx, prop.homeY + prop.hy * 2, prop.homeZ + dz));
        }
      }
    }
  }

  // Every prop must project INSIDE the frame, at every aspect ratio Reddit hands us.
  // This is not a cosmetic rule: a prop off-frame is a hiding spot the player cannot see
  // or reach, so the critter can be hidden somewhere unwinnable.
  //
  // This used to be hand-tuned multipliers gated on `narrow = max(0, 1 - aspect)`, i.e.
  // they only did anything in PORTRAIT. Every aspect from 1.0 to ~1.7 — which is most
  // desktop embeds — got no compensation at all, and the desk simply overflowed the
  // sides: measured 13 props off-screen at 1:1, NINE of them hiding spots.
  //
  // So don't hand-tune it. Solve it: push the camera back along its OWN view axis until
  // the play box fits, with a margin. The angle never changes (the low camera is what
  // makes tall props occlude, which the hiding depends on) — only the distance does.
  private fitCamera(): void {
    const look = this.camBaseLook;
    // The fixed viewing direction, preserved exactly: we only slide along it.
    const dir = new THREE.Vector3().subVectors(this.camBasePos, look).normalize();
    let dist = this.camBasePos.distanceTo(look);

    // Converge on the distance where the outermost prop corner sits just inside the frame,
    // evaluated across the WHOLE ROAM ENVELOPE (the four extremes of the parallax drift,
    // plus the resting view). Solving only the resting view leaves props that fall off the
    // edge as soon as the pointer moves — i.e. hiding spots that vanish when you look
    // toward them, which is the same unwinnable bug, only harder to notice.
    // Fit tight. Every 0.01 of unused margin is desk the player doesn't get to see; the roam
    // is already accounted for below (that's what the envelope sweep is for), so this only
    // needs to keep the outermost prop off the actual edge.
    const MARGIN = 0.98;
    const v = new THREE.Vector3();
    const lookAt = new THREE.Vector3();
    const corners: [number, number][] = [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];

    for (let i = 0; i < 20; i++) {
      let worst = 0;
      for (const [cx, cy] of corners) {
        const r = this.roamScale;
        this.camera.position.copy(look).addScaledVector(dir, dist);
        this.camera.position.x += cx * ROAM.posX * r;
        this.camera.position.y -= cy * ROAM.posY * r;
        lookAt.set(look.x + cx * ROAM.lookX * r, look.y + cy * ROAM.lookY * r, look.z);
        this.camera.lookAt(lookAt);
        this.camera.updateMatrixWorld(true);
        this.camera.updateProjectionMatrix();
        for (const c of this.fitPoints) {
          v.copy(c).project(this.camera);
          worst = Math.max(worst, Math.abs(v.x), Math.abs(v.y));
        }
      }
      if (Math.abs(worst - MARGIN) < 0.01) break;
      dist *= worst / MARGIN; // too big → back off; too small → come closer
      dist = Math.min(Math.max(dist, 6), 60);
    }
    this.camBasePos.copy(look).addScaledVector(dir, dist);
    this.camera.position.copy(this.camBasePos);
    this.camera.lookAt(look);
    this.camera.updateProjectionMatrix();
  }

  resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    const aspect = w / h;
    this.camera.aspect = aspect;

    // A tall frame showing a wide desk is mostly empty wall and floor: fitting the desk's
    // WIDTH forces the camera so far back that the desk becomes a thin strip (measured:
    // it filled 9% of the height of a 390x844 phone frame).
    //
    // Two levers, both aimed at giving the desk more of the frame:
    //   FOV widens as the frame narrows, so the camera doesn't have to retreat as far.
    //   PITCH steepens as the frame narrows: looking further down maps the desk's DEPTH
    //   onto screen height, and depth is the axis a tall frame has room for. A wide desk
    //   in a tall window wants to be seen more from above.
    // The pitch is capped — go fully top-down and tall props stop occluding, which would
    // gut the hiding the whole game rests on.
    const narrow = Math.max(0, Math.min(1, 1 - aspect));
    this.camera.fov = 44 + narrow * 26;
    this.camBasePos.set(0, 5.8 + narrow * 6.0, 8.4);
    this.camBaseLook.set(0, 0.55 + narrow * 0.7, -1.3 - narrow * 0.6);

    // A tall frame gets the narrow, deep desk (see relayout). Apply it now if we can; if a
    // hunt is running, the critter is hidden relative to a prop, so the re-space has to wait
    // for the next start() rather than yank the cover out from under it.
    this.portraitLayout = aspect < 0.85;
    // Almost no roam on a phone: it is paid for in camera distance, and on the smallest
    // screen the desk needs every unit of that distance back. (There is no hover on touch
    // anyway — the roam only ever follows a finger mid-drag.)
    this.roamScale = this.portraitLayout ? 0.15 : 1;
    if (this.layoutApplied !== this.portraitLayout && this.state !== 'searching') this.relayout();

    // CENTRE THE DESK IN THE FRAME, without re-aiming the camera.
    //
    // The desk sits low: measured on a phone, 27% of the frame was dead wall ABOVE it and only
    // 10% floor below. That reads as a badly cropped photo.
    //
    // The fix is a projection VIEW OFFSET, not a new lookAt. Re-aiming the camera would change
    // its PITCH, and the pitch is load-bearing: a low angle is what makes tall props occlude,
    // and `isOccluded` verifies every hiding spot against the camera's actual pose. Nudging the
    // pitch to tidy up the composition would quietly change which spots are hidden. A view
    // offset slides the frustum instead — the camera does not move, so occlusion is untouched,
    // and `fitCamera` still sees the shift because it projects through this same matrix.
    if (this.portraitLayout) this.camera.setViewOffset(w, h, 0, h * 0.055, w, h);
    else this.camera.clearViewOffset();

    // Now solve the distance so the whole desk is on screen — at ANY aspect, not just
    // portrait. This is what the old multipliers got wrong.
    this.fitCamera();
  }
}

const UP = new THREE.Vector3(0, 1, 0);

// Build a cannon shape from a Collider spec. cannon-es Cylinders are built
// along the local Y axis, which matches how the visual props stand up.
function makeShape(c: Collider): CANNON.Shape {
  if (c.t === 'cyl') return new CANNON.Cylinder(c.rt, c.rb, c.h, c.seg ?? 12);
  if (c.t === 'sph') return new CANNON.Sphere(c.r);
  return new CANNON.Box(new CANNON.Vec3(c.hx, c.hy, c.hz));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
