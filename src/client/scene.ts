import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { PAL } from './palette';
import { Category, clueFor, Rarity, Species } from './critters';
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
type SpotKind = 'drawer' | 'clutter';
type Prop = { group: THREE.Group; body: CANNON.Body; homeX: number; homeY: number; homeZ: number; homeRotY: number; canHide: boolean; category: Category; fallen: boolean; righting: boolean; interact?: () => void };
// A pedestal drawer: a tray that slides forward (+z) on a rail. It holds clutter
// and can hide the critter, which stays fully occluded (by the desktop overhang)
// until the drawer is pulled far enough out to clear the front edge.
type Drawer = { root: THREE.Group; closedZ: number; maxOpen: number; open: number; target: number; counted: boolean; slotY: number; slotZ: number };

const START_LIVES = 3;
const DESK_TOP = 0.25;
// Difficulty by tier: rarer critters are smaller and hint later — harder to spot.
const DIFF: Record<Rarity, { scale: number; hint: number }> = {
  Common: { scale: 0.52, hint: 28 },
  Rare: { scale: 0.46, hint: 42 },
  Legendary: { scale: 0.4, hint: 58 },
};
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
  private aimX = 0;
  private aimY = 0;
  private curX = 0;
  private curY = 0;

  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, -13, 0) });
  private props: Prop[] = [];
  private drawers: Drawer[] = [];
  private deskOccluder: THREE.Mesh | null = null;
  private grabbed: Prop | null = null;
  private readonly tmpQuat = new CANNON.Quaternion();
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
  private stickyCanvas: HTMLCanvasElement | null = null;
  private stickyTex: THREE.CanvasTexture | null = null;
  private screenPulse = 0;
  private mugProp: Prop | null = null;
  private mugSpilled = false;
  private steamT = 0;
  private ephemera: THREE.Object3D[] = [];
  private keyKeys: THREE.Mesh[] = [];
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
  private hintDelay = 35;
  private critterBaseScale = 0.5;
  private readonly focus = new THREE.Vector3();
  private readonly focusCam = new THREE.Vector3();
  private readonly lookMix = new THREE.Vector3();
  private foundT = 0;
  private tweens: Tween[] = [];
  private screenCanvas!: HTMLCanvasElement;
  private screenTex!: THREE.CanvasTexture;

  private species!: Species;
  private state: 'idle' | 'searching' | 'found' = 'idle';
  private elapsed = 0;
  private lives = START_LIVES;
  private hintMark: THREE.Mesh | null = null;
  private moved = new Set<Prop>();
  private moves = 0;

  onTick: (ms: number) => void = () => {};
  onMoves: (n: number) => void = () => {};
  onLives: (n: number) => void = () => {};
  onStatus: (msg: string) => void = () => {};
  onCaught: (species: Species, moves: number, ms: number) => void = () => {};

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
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
    const desk = new CANNON.Body({ type: CANNON.Body.STATIC });
    desk.addShape(new CANNON.Box(new CANNON.Vec3(8, 0.25, 3.6)));
    this.world.addBody(desk);
    // Physics floor at the visual floor height (y=-3.7): props knocked off the
    // desk fall here and stay down instead of dropping into the void.
    const floor = new CANNON.Body({ type: CANNON.Body.STATIC });
    floor.addShape(new CANNON.Box(new CANNON.Vec3(30, 0.5, 22)));
    floor.position.set(0, -4.2, 0);
    this.world.addBody(floor);
    // Edge lips: low enough that a firm shove can still skitter a prop off the
    // desk (costing a life), high enough that ordinary rummaging keeps things
    // on it. The back edge stays tall so nothing vanishes behind the desk.
    const wall = (hx: number, hy: number, hz: number, x: number, z: number): void => {
      const b = new CANNON.Body({ type: CANNON.Body.STATIC });
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
      b.position.set(x, DESK_TOP + hy, z);
      this.world.addBody(b);
    };
    wall(0.2, 0.5, 3.8, -7.9, 0); // left lip
    wall(0.2, 0.5, 3.8, 7.9, 0); // right lip
    wall(8, 0.5, 0.2, 0, 3.7); // front lip (toward camera)
    wall(8, 1.4, 0.2, 0, -3.7); // back wall (tall)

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
    key.shadow.mapSize.set(2048, 2048);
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

  // The monitor "desktop": wallpaper + taskbar + a sticky note with today's
  // clue (diegetic). Redrawn once per hunt — no per-frame cost.
  // The clue sticky note, drawn onto its own texture (separate from the screen).
  private drawSticky(clue: string): void {
    const c = this.stickyCanvas;
    if (!c || !this.stickyTex) return;
    const x = c.getContext('2d')!;
    const W = c.width;
    const H = c.height;
    x.fillStyle = '#f2dd7e';
    x.fillRect(0, 0, W, H);
    x.fillStyle = '#e5c95f';
    x.beginPath();
    x.moveTo(W, H - 44);
    x.lineTo(W, H);
    x.lineTo(W - 44, H);
    x.fill();
    x.fillStyle = '#4a3f22';
    x.font = 'italic 23px Georgia, serif';
    x.textAlign = 'center';
    const words = clue.split(' ');
    let line = '';
    let ly = 46;
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (x.measureText(test).width > W - 28 && line) {
        x.fillText(line, W / 2, ly);
        ly += 30;
        line = word;
      } else {
        line = test;
      }
    }
    if (line) x.fillText(line, W / 2, ly);
    this.stickyTex.needsUpdate = true;
  }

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
    // (The clue sticky note is a separate mesh in front of the screen — see
    // buildMonitor/drawSticky — so the monitor's tap-flare doesn't wash it out.)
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
  private register(group: THREE.Group, kind: SpotKind, category: Category, canHide: boolean, baseY = DESK_TOP): Prop {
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
    const cols: Collider[] = phys.cols ?? [{ t: 'box', hx: phys.hx, hy: phys.hy, hz: phys.hz, y: phys.hy }];
    for (const c of cols) {
      body.addShape(makeShape(c), new CANNON.Vec3(c.x ?? 0, c.y ?? 0, c.z ?? 0));
    }
    body.position.set(x, baseY, z);
    body.quaternion.setFromEuler(0, group.rotation.y, 0);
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
    const prop: Prop = { group, body, homeX: x, homeY: baseY, homeZ: z, homeRotY: group.rotation.y, canHide, category, fallen: false, righting: false };
    this.props.push(prop);
    this.scene.add(group);
    return prop;
  }

  private buildDesk(): void {
    const top = this.rbox(16, 0.5, 7.2, this.wood(PAL.deskTop), 0.14);
    top.castShadow = false;
    // The desktop doubles as a raycast occluder: its front overhang blocks the
    // line of sight into a closed drawer, so a critter tucked inside can't be
    // clicked until the drawer is pulled out past the edge.
    top.userData.kind = 'desk';
    this.deskOccluder = top;
    this.scene.add(top);
    const edge = this.rbox(16, 0.2, 7.3, this.wood(PAL.deskEdge), 0.1);
    edge.position.y = -0.22;
    edge.castShadow = false;
    this.scene.add(edge);
    const mat = this.rbox(6.2, 0.06, 2.8, this.matte(PAL.deskMat), 0.08);
    mat.position.set(0.1, 0.27, 1.35);
    mat.castShadow = false;
    this.scene.add(mat);
    const cabinet = this.rbox(5, 3.4, 5, this.wood(PAL.cabinet), 0.08);
    cabinet.position.set(0, -1.95, 0);
    this.scene.add(cabinet);
    // Left side keeps its legs; the right side becomes a drawer pedestal.
    for (const lz of [-3.0, 3.0]) {
      const leg = this.rbox(0.5, 3.4, 0.5, this.wood(PAL.leg), 0.06);
      leg.position.set(-6.9, -1.95, lz);
      this.scene.add(leg);
    }
    this.buildPedestal();

    const place = (g: THREE.Group, x: number, z: number, cat: Category, canHide: boolean, ry = 0, y = DESK_TOP): Prop => {
      g.position.set(x, y, z);
      g.rotation.y = ry;
      return this.register(g, 'clutter', cat, canHide, y);
    };
    // Staggered depth pockets (not one tidy back row) — better hiding spots.
    // canHide per category: tech=monitor,speaker · dark=frame,headphones,canister
    // · paper=books,penholder,tissue · warm=mug,lamp,bottle · green=plant,cactus.
    //
    // KEEP THE X-SPREAD TIGHT (roughly |x| <= 6.5). The desk is 16 wide but the
    // props must live in a narrower band than that: on a portrait phone the
    // camera has to pull back far enough to fit the WIDEST prop, and every extra
    // unit of spread shrinks the desk on mobile until it's an unreadable strip.
    // Spread the depth (z) for interest instead — it costs nothing.
    const monitor = place(this.buildMonitor(), 0, -2.2, 'tech', true);
    monitor.interact = () => this.tapMonitor();
    const keyboard = place(this.buildKeyboard(), 0, 1.4, 'tech', false, 0.02);
    keyboard.interact = () => this.typeKeyboard();
    this.keyboardBody = keyboard.body;
    // Rotated so the scroll wheel sits at the front (toward the screen).
    place(this.buildMouse(), 2.9, 1.55, 'tech', false, Math.PI - 0.15);
    const phone = place(this.buildPhone(), -3.9, 1.6, 'tech', false, 0.2);
    phone.interact = () => this.buzzPhone(phone);
    // The papers used to sit at z=-0.3 (hz 1.0), overlapping the keyboard's
    // footprint (z=1.4, hz 0.75) by a sliver — physics shoved them apart on step
    // one and it read as clipping. Nudged back and right into the gap between
    // the monitor (ends z=-1.6) and the keyboard (starts z=0.65).
    place(this.buildPapers(), 2.1, -0.7, 'paper', false, -0.2);
    place(this.buildPenHolder(), -2.7, 0.7, 'paper', true, 0.1);
    place(this.buildHeadphones(), -1.7, -1.0, 'dark', true, 0.3);
    this.mugProp = place(this.buildMug(), 3.6, 0.1, 'warm', true, 0.4);
    place(this.buildBottle(), 4.3, 0.7, 'warm', true);
    // Kept OFF the lamp's right-hand corner: a cream box inches from the bulb
    // blew out to pure white. On the shadowed left it stays readable and gives
    // that side a light-toned prop to see by.
    place(this.buildTissue(), -5.8, 1.0, 'paper', true, -0.12);
    // A short pile of books rendered as ONE rigid body — separate stacked
    // dynamic bodies jitter and shove through each other. The whole pile tumbles
    // together when knocked and stays where it lands. It's a hide spot.
    // NB: books are WIDE (hx 1.45) — the canister has to clear that, not just
    // clear the book's centre, or the two start interpenetrating and shove apart.
    place(this.buildBooks(), -4.4, -1.1, 'paper', true, 0.06);
    place(this.buildCanister(), -6.5, -2.2, 'dark', true);
    const lamp = place(this.buildLamp(), 5.9, -2.0, 'warm', true, -0.35);
    lamp.interact = () => this.toggleLamp();
    place(this.buildFrame(), -3.4, -2.4, 'dark', true, 0.12);
    const speaker = place(this.buildSpeaker(), 3.3, -2.4, 'tech', true, -0.2);
    speaker.interact = () => this.thumpSpeaker();
    const plant = place(this.buildPlant(), 4.7, -2.55, 'green', true);
    plant.interact = () => this.swayPlant();
    place(this.buildCactus(), 5.8, 1.5, 'green', true);


    this.critter = this.buildCritter(0xbbbbbb, 0x888888);
    this.critter.visible = false;
    this.scene.add(this.critter);
  }

  // ---- drawer pedestal ---------------------------------------------------

  // A right-hand pedestal (a closed cabinet, open only at the front) housing two
  // drawers. The desktop above overhangs its face, so closed drawers hide their
  // contents completely — natural furniture, and the source of the difficulty.
  private buildPedestal(): void {
    const px = 6.0;
    const pyC = -1.95;
    const ph = 3.3;
    const pDepth = 6.6;
    const pw = 3.4;
    const t = 0.15;
    const shell = this.wood(PAL.cabinet);
    const panel = (w: number, h: number, d: number, x: number, y: number, z: number): void => {
      const m = this.rbox(w, h, d, shell, 0.04);
      m.position.set(x, y, z);
      m.castShadow = false;
      this.scene.add(m);
    };
    panel(pw, ph, t, px, pyC, -3.3 + t / 2); // back
    panel(t, ph, pDepth, px - pw / 2 + t / 2, pyC, 0); // left side
    panel(t, ph, pDepth, px + pw / 2 - t / 2, pyC, 0); // right side
    panel(pw, t, pDepth, px, pyC - ph / 2 + t / 2, 0); // bottom
    panel(pw, t, pDepth, px, pyC + ph / 2 - t / 2, 0); // top
    // Top drawer (shallow) then bottom drawer (deep). closedZ tucks the face just
    // under the desktop's front overhang.
    this.drawers = [
      this.buildDrawer(px, -1.125, 3.0, 1.25, 3.2),
      this.buildDrawer(px, -2.675, 3.0, 1.55, 3.2),
    ];
  }

  private buildDrawer(cx: number, cy: number, w: number, h: number, closedZ: number): Drawer {
    const root = new THREE.Group();
    root.position.set(cx, cy, closedZ);
    root.userData.kind = 'drawer';
    const face = this.wood(PAL.drawerFront);
    const inner = this.matte(PAL.drawerInner);
    const front = this.rbox(w, h - 0.08, 0.14, face, 0.05);
    root.add(front);
    const handle = this.rbox(w * 0.34, 0.13, 0.14, this.metal(PAL.handle), 0.06);
    handle.position.set(0, 0, 0.15);
    root.add(handle);
    // Tray: floor + back + two low sides, open at the top, set behind the face.
    const tw = w - 0.24;
    const depth = 2.5;
    const wall = 0.1;
    const floorY = -h / 2 + 0.12;
    const wallH = h * 0.72;
    const floor = this.rbox(tw, wall, depth, inner, 0.02);
    floor.position.set(0, floorY, -depth / 2 - 0.1);
    floor.castShadow = false;
    root.add(floor);
    const back = this.rbox(tw, wallH, wall, inner, 0.02);
    back.position.set(0, floorY + wallH / 2, -depth - 0.1);
    back.castShadow = false;
    root.add(back);
    for (const sx of [-1, 1]) {
      const side = this.rbox(wall, wallH, depth, inner, 0.02);
      side.position.set((sx * tw) / 2, floorY + wallH / 2, -depth / 2 - 0.1);
      side.castShadow = false;
      root.add(side);
    }
    this.addDrawerClutter(root, tw, floorY);
    this.scene.add(root);
    return { root, closedZ, maxOpen: 2.7, open: 0, target: 0, counted: false, slotY: floorY + 0.3, slotZ: -depth / 2 };
  }

  // Loose stationery resting in a drawer — the "more items" the critter nestles
  // among. These ride with the tray (children of root) and aren't grabbed in v1.
  private addDrawerClutter(root: THREE.Group, tw: number, floorY: number): void {
    for (let i = 0; i < 3; i++) {
      const pen = this.cyl(0.05, 0.05, 1.1, this.plastic(PAL.pen[i % PAL.pen.length]!), 8);
      pen.rotation.z = Math.PI / 2;
      pen.rotation.y = (Math.random() - 0.5) * 0.6;
      pen.position.set((Math.random() - 0.5) * (tw - 0.7), floorY + 0.08, -0.55 - i * 0.32);
      pen.castShadow = false;
      root.add(pen);
    }
    const pad = this.rbox(0.72, 0.14, 0.72, this.matte(0xf2d65a), 0.02);
    pad.position.set(-tw / 2 + 0.5, floorY + 0.1, -1.75);
    pad.rotation.y = 0.3;
    pad.castShadow = false;
    root.add(pad);
    const eraser = this.rbox(0.42, 0.16, 0.24, this.matte(0xd77bb0), 0.04);
    eraser.position.set(tw / 2 - 0.55, floorY + 0.11, -1.5);
    eraser.rotation.y = -0.4;
    eraser.castShadow = false;
    root.add(eraser);
    for (let i = 0; i < 4; i++) {
      const clip = this.mesh(new THREE.TorusGeometry(0.09, 0.02, 6, 10, Math.PI * 1.5), this.metal(0xb9c2cc), false);
      clip.position.set(0.3 + (Math.random() - 0.5) * 0.5, floorY + 0.04, -1.0 + (Math.random() - 0.5) * 0.5);
      clip.rotation.x = Math.PI / 2 + Math.random();
      root.add(clip);
    }
  }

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
    // Clue sticky note: its own mesh in front of the screen with fixed emissive,
    // so the tap-flare never washes it out.
    this.stickyCanvas = document.createElement('canvas');
    this.stickyCanvas.width = 220;
    this.stickyCanvas.height = 200;
    this.stickyTex = new THREE.CanvasTexture(this.stickyCanvas);
    this.stickyTex.colorSpace = THREE.SRGBColorSpace;
    this.drawSticky('Something rustled in here…');
    const sticky = this.mesh(new THREE.PlaneGeometry(1.16, 1.05), new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: this.stickyTex, emissiveIntensity: 0.85, roughness: 0.6 }), false);
    sticky.position.set(1.49, 3.06, 0.19);
    sticky.rotation.z = 0.05;
    g.add(sticky);
    const led = this.mesh(new THREE.CircleGeometry(0.035, 10), this.glow(0x7fd0a0, 1.4), false);
    led.position.set(2.35, 0.95, 0.17);
    g.add(led);
    // Collider = the stand/base footprint only (narrow), so the wide screen
    // housing doesn't overlap neighbours and explode on the first physics step.
    g.userData.phys = { hx: 1.2, hy: 1.9, hz: 0.6, mass: 12 };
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
    const cap = this.plastic(PAL.keycap);
    this.keyKeys = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const key = this.rbox(kw, 0.1, kw, cap, 0.03);
        key.position.set(-totalW / 2 + c * (kw + gap) + kw / 2, 0.25, -totalD / 2 + r * (kw + gap) + kw / 2);
        key.castShadow = false;
        g.add(key);
        this.keyKeys.push(key);
      }
    }
    g.userData.phys = { hx: 1.95, hy: 0.15, hz: 0.68, mass: 2.5 };
    return g;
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
    g.userData.phys = {
      hx: 0.36, hy: 0.42, hz: 0.36, mass: 1.2,
      cols: [{ t: 'cyl', rt: 0.34, rb: 0.3, h: 0.82, y: 0.41, seg: 14 }],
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

  // A settled pile of a few books, flat and slightly askew, welded into one
  // physics body so there's no inter-book jitter or clipping.
  private buildBooks(): THREE.Group {
    const g = new THREE.Group();
    const layers = [
      { c: PAL.book2, y: 0.0, ry: 0.06, dx: 0.0, dz: 0.0 },
      { c: PAL.book1, y: 0.33, ry: -0.1, dx: 0.16, dz: 0.08 },
      { c: PAL.book3, y: 0.66, ry: 0.03, dx: -0.1, dz: -0.1 },
    ];
    for (const l of layers) {
      const book = this.buildBook(l.c);
      book.position.set(l.dx, l.y, l.dz);
      book.rotation.y = l.ry;
      g.add(book);
    }
    g.userData.phys = { hx: 1.45, hy: 0.5, hz: 1.0, mass: 5 };
    return g;
  }

  private buildPapers(): THREE.Group {
    const g = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const sheet = this.rbox(1.5, 0.03, 1.9, this.matte(PAL.paper), 0.02);
      sheet.position.set((Math.random() - 0.5) * 0.2, 0.04 + i * 0.035, (Math.random() - 0.5) * 0.2);
      sheet.rotation.y = (Math.random() - 0.5) * 0.28;
      sheet.castShadow = false;
      g.add(sheet);
    }
    g.userData.phys = { hx: 0.8, hy: 0.1, hz: 1.0, mass: 0.6 };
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
    const foliage = new THREE.Group();
    foliage.position.y = 0.66;
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + (i % 2) * 0.3;
      const len = 0.55 + (i % 3) * 0.16;
      const leaf = this.mesh(new THREE.SphereGeometry(0.16, 10, 8), i % 2 ? this.matte(PAL.plant) : this.matte(PAL.plantDark));
      leaf.scale.set(0.55, 0.28, len / 0.16);
      const lean = 0.55 + (i % 3) * 0.25;
      leaf.position.set(Math.cos(a) * (0.3 + len * 0.55), 0.32 + (1 - lean) * 0.3, Math.sin(a) * (0.3 + len * 0.55));
      leaf.rotation.y = -a + Math.PI / 2;
      leaf.rotation.x = lean * 0.55;
      foliage.add(leaf);
    }
    const bud = this.mesh(new THREE.SphereGeometry(0.14, 10, 8), this.matte(PAL.plant));
    bud.scale.y = 1.6;
    bud.position.y = 0.46;
    foliage.add(bud);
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

  private buildTissue(): THREE.Group {
    const g = new THREE.Group();
    const box = this.rbox(1.4, 0.7, 0.95, this.matte(PAL.tissueBox), 0.08);
    box.position.y = 0.35;
    g.add(box);
    const slit = this.rbox(0.7, 0.06, 0.24, this.matte(0x35383e), 0.02);
    slit.position.y = 0.7;
    g.add(slit);
    const tissue = this.rbox(0.44, 0.28, 0.16, this.matte(0xffffff), 0.06);
    tissue.position.y = 0.82;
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

  private buildCritter(color: number, shade: number, id = ''): THREE.Group {
    const g = new THREE.Group();
    g.userData = { kind: 'critter' };
    const body = this.mesh(new THREE.SphereGeometry(0.5, 20, 16), new THREE.MeshStandardMaterial({ color, roughness: 0.55 }));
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
    }
  }

  // ---- gameplay ----------------------------------------------------------

  start(species: Species): void {
    this.species = species;
    this.state = 'searching';
    this.elapsed = 0;
    this.moves = 0;
    this.lives = START_LIVES;
    this.moved.clear();
    this.tweens = [];
    this.grabbed = null;
    this.onMoves(0);
    this.onLives(this.lives);
    this.onStatus('');
    this.clearHint();
    this.drawScreen(clueFor(species));
    this.drawSticky(clueFor(species));

    // Reset every prop to its home resting pose + orientation (from the stored
    // homeRotY, NOT the tumbled group.rotation).
    for (const p of this.props) {
      p.fallen = false;
      p.righting = false;
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.wakeUp();
      p.body.velocity.setZero();
      p.body.angularVelocity.setZero();
      p.body.position.set(p.homeX, p.homeY, p.homeZ);
      p.body.quaternion.setFromEuler(0, p.homeRotY, 0);
    }

    // Slide every drawer shut for a fresh hunt.
    for (const d of this.drawers) {
      d.open = 0;
      d.target = 0;
      d.counted = false;
      d.root.position.z = d.closedZ;
    }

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

    const diff = DIFF[species.rarity];
    this.critterBaseScale = diff.scale;
    this.hintDelay = diff.hint;
    this.critter.removeFromParent();
    this.critter = this.buildCritter(species.color, species.shade, species.id);
    this.critter.scale.setScalar(this.critterBaseScale);
    this.critter.visible = true;
    this.scene.add(this.critter);

    // Search zones scale with rarity: Common = desktop only; Rare adds the top
    // drawer; Legendary adds both. Rarer critters get more places to be.
    const drawerZones = species.rarity === 'Legendary' ? this.drawers.length : species.rarity === 'Rare' ? 1 : 0;
    if (drawerZones > 0 && Math.random() < 0.5) {
      // Nestle inside a drawer (a child of its root, so it rides the slide). It
      // stays occluded by the desktop overhang until the drawer is pulled out.
      const d = this.drawers[Math.floor(Math.random() * drawerZones)]!;
      this.critter.position.set((Math.random() - 0.5) * 1.2, d.slotY, d.slotZ + (Math.random() - 0.5) * 0.4);
      d.root.add(this.critter);
    } else {
      // Hide behind a tall prop, weighted 70% toward the clue's category.
      const hideable = this.props.filter((p) => p.canHide);
      const liked = hideable.filter((p) => p.category === species.likes);
      const pool = liked.length && Math.random() < 0.7 ? liked : hideable;
      const spot = pool[Math.floor(Math.random() * pool.length)]!;
      this.critter.position.set(spot.homeX + (Math.random() - 0.5) * 0.4, 0.38, spot.homeZ - 0.62);
    }
  }

  private onDown(e: PointerEvent): void {
    if (this.state !== 'searching') return;
    this.setPointer(e);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets: THREE.Object3D[] = this.props.map((p) => p.group);
    targets.push(this.critter);
    for (const d of this.drawers) targets.push(d.root);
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
    if (kind === 'drawer') {
      this.toggleDrawer(owner);
      return;
    }
    const prop = this.props.find((p) => p.group === owner);
    if (!prop) return;
    if (prop.fallen) return; // a prop knocked off the desk stays down — not pickable
    this.grabbed = prop;
    prop.righting = false;
    prop.body.type = CANNON.Body.KINEMATIC;
    prop.body.wakeUp();
    prop.body.velocity.setZero();
    prop.body.angularVelocity.setZero();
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

  // Tap a drawer to slide it open (or shut). Opening one is a rummage move,
  // counted once — the same currency as shoving a prop aside.
  private toggleDrawer(root: THREE.Object3D): void {
    const d = this.drawers.find((x) => x.root === root);
    if (!d) return;
    const opening = d.target < 0.5;
    d.target = opening ? 1 : 0;
    sfx.rustle();
    if (opening && !d.counted) {
      d.counted = true;
      this.moves += 1;
      this.onMoves(this.moves);
    }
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
  private spillMug(at: CANNON.Vec3): void {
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
  private spawnSteam(at: CANNON.Vec3): void {
    const sx = at.x + (Math.random() - 0.5) * 0.24;
    const sz = at.z + (Math.random() - 0.5) * 0.24;
    const puff = this.mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: 0xf4efe6, transparent: true, opacity: 0.16, depthWrite: false }), false);
    puff.position.set(sx, at.y + 0.85, sz);
    this.scene.add(puff);
    this.tweens.push({ target: puff.position, fromX: sx, fromY: at.y + 0.85, fromZ: sz, toX: sx + (Math.random() - 0.5) * 0.3, toY: at.y + 1.9, toZ: sz, t: 0, dur: 1.7, ease: easeOutCubic });
    this.tweens.push({ target: puff.scale, fromX: 1, fromY: 1, fromZ: 1, toX: 0.05, toY: 0.05, toZ: 0.05, t: 0, dur: 1.7, ease: easeOutCubic, onDone: () => this.scene.remove(puff) });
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
    this.dragTX = clamp(this.dragPoint.x + this.grabOffX, -9, 9);
    this.dragTZ = clamp(this.dragPoint.z + this.grabOffZ, -4.4, 5.2);
  }

  private onUp(e: PointerEvent): void {
    if (this.grabbed) {
      const prop = this.grabbed;
      this.grabbed = null;
      // If it isn't back to its upright default yet, keep standing it up on its
      // own (kinematic) until it gets there; otherwise return it to physics.
      this.tmpQuat.setFromEuler(0, prop.homeRotY, 0);
      const q = prop.body.quaternion;
      const dot = Math.abs(q.x * this.tmpQuat.x + q.y * this.tmpQuat.y + q.z * this.tmpQuat.z + q.w * this.tmpQuat.w);
      if (dot < 0.9995 && !prop.fallen) {
        prop.righting = true;
      } else {
        prop.body.type = CANNON.Body.DYNAMIC;
        prop.body.wakeUp();
      }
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

  private loseLife(prop: Prop): void {
    // The prop is left where it fell — it stays down on the floor, not
    // respawned. Losing it off the desk just costs a life.
    if (this.grabbed === prop) this.grabbed = null;

    this.lives -= 1;
    this.onLives(this.lives);
    if (this.lives <= 0) {
      this.state = 'idle';
      sfx.fail();
      this.onStatus('It slipped away! Resetting…');
      window.setTimeout(() => this.start(this.species), 1500);
    } else {
      sfx.lose();
      this.onStatus('Careful — keep it on the desk!');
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

  private maybeHint(): void {
    if (this.hintMark || this.elapsed < this.hintDelay) return;
    this.critter.getWorldPosition(this.worldPos);
    const m = this.mesh(new THREE.SphereGeometry(0.14, 10, 10), this.glow(0xffcf6b, 1.2), false);
    m.position.set(this.worldPos.x, this.worldPos.y + 2.4, this.worldPos.z);
    this.scene.add(m);
    this.hintMark = m;
  }

  // ---- loop --------------------------------------------------------------

  update(dt: number): void {
    // Hybrid grab: prime the held (KINEMATIC) body's velocity so the physics
    // solve transfers real momentum to whatever it strikes — piles scatter with
    // force. Then, after the step, snap it back onto its exact bounded target so
    // the object in your hand renders dead-steady (no shake). Speed is bounded
    // so fast flicks don't tunnel through neighbours.
    let held: { b: CANNON.Body; tx: number; tz: number } | null = null;
    if (this.grabbed && dt > 0) {
      const b = this.grabbed.body;
      const dx = this.dragTX - b.position.x;
      const dz = this.dragTZ - b.position.z;
      const dist = Math.hypot(dx, dz);
      const maxD = 15 * dt;
      const s = dist > maxD ? maxD / dist : 1;
      const tx = b.position.x + dx * s;
      const tz = b.position.z + dz * s;
      b.velocity.set((tx - b.position.x) / dt, 0, (tz - b.position.z) / dt);
      b.angularVelocity.setZero();
      // Ease the held prop upright toward its default pose rather than snapping.
      this.tmpQuat.setFromEuler(0, this.grabbed.homeRotY, 0);
      b.quaternion.slerp(this.tmpQuat, Math.min(1, dt * 5), b.quaternion);
      held = { b, tx, tz };
    }

    this.world.step(1 / 60, dt, 3);

    if (held) {
      held.b.position.set(held.tx, DESK_TOP, held.tz);
      held.b.velocity.setZero();
      held.b.angularVelocity.setZero();
    }

    // Stand up any prop righting itself: ease its pose toward the default upright
    // orientation and desk-top height, then hand it back to physics.
    for (const p of this.props) {
      if (!p.righting) continue;
      const b = p.body;
      this.tmpQuat.setFromEuler(0, p.homeRotY, 0);
      b.quaternion.slerp(this.tmpQuat, Math.min(1, dt * 5), b.quaternion);
      b.position.y += (DESK_TOP - b.position.y) * Math.min(1, dt * 6);
      b.velocity.setZero();
      b.angularVelocity.setZero();
      const q = b.quaternion;
      const dot = Math.abs(q.x * this.tmpQuat.x + q.y * this.tmpQuat.y + q.z * this.tmpQuat.z + q.w * this.tmpQuat.w);
      if (dot > 0.9995) {
        p.righting = false;
        b.type = CANNON.Body.DYNAMIC;
        b.wakeUp();
      }
    }

    // Sync meshes. Render from cannon-es' interpolated pose so tumbling props
    // glide smoothly between fixed physics substeps instead of stepping. A prop
    // that's grabbed or righting is posed directly above, so read its raw pose.
    for (const p of this.props) {
      const b = p.body;
      const raw = p === this.grabbed || p.righting;
      const pos = raw ? b.position : b.interpolatedPosition;
      const q = raw ? b.quaternion : b.interpolatedQuaternion;
      p.group.position.set(pos.x, pos.y, pos.z);
      p.group.quaternion.set(q.x, q.y, q.z, q.w);
      // Count a fall once — the prop then rests on the floor (stays down).
      if (!p.fallen && b.position.y < FALL_Y && this.state === 'searching') {
        p.fallen = true;
        this.loseLife(p);
      }
    }

    // Ease each drawer along its rail toward open/closed. Its contents (and any
    // critter hiding inside) are children of the root, so they slide with it.
    for (const d of this.drawers) {
      d.open += (d.target - d.open) * Math.min(1, dt * 9);
      d.root.position.z = d.closedZ + d.open * d.maxOpen;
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
      if (!this.mugSpilled && up < 0.4) {
        this.mugSpilled = true;
        this.spillMug(b.position);
      }
      if (!this.mugSpilled && up > 0.8) {
        this.steamT -= dt;
        if (this.steamT <= 0) {
          this.steamT = 0.5;
          this.spawnSteam(b.position);
        }
      }
    }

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

    if (this.state === 'searching') {
      this.elapsed += dt;
      this.onTick(this.elapsed * 1000);
      this.maybeHint();
      if (this.hintMark) this.hintMark.position.y += Math.sin(this.elapsed * 4) * dt * 0.6;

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
    if (this.state === 'found' && this.critter.visible) {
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
    this.camera.position.set(this.camBasePos.x + this.curX * 1.1, this.camBasePos.y - this.curY * 0.5, this.camBasePos.z);
    this.lookMix.set(this.camBaseLook.x + this.curX * 2.0, this.camBaseLook.y + this.curY * 1.3, this.camBaseLook.z);
    if (this.state === 'found') {
      // Ease in toward the caught critter for the celebration beat.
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

  resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // Portrait phones: widen the FOV and pull back so the desk stays in frame.
    // Portrait phones must pull back HARD — much further than looks necessary.
    // This isn't cosmetic: any prop pushed off-frame is a hiding spot the player
    // can't see or reach, and with the old pull-back 7 of the 13 hideable props
    // (including BOTH 'green' ones) fell outside a 390x844 frame — so a "green"
    // clue was unwinnable on a phone. These multipliers are solved so every prop
    // projects inside the frame with a margin. If you re-space the desk, re-check
    // it: project each prop and confirm |ndc.x| < 1.
    const narrow = Math.max(0, 1 - this.camera.aspect);
    this.camera.fov = 44 + narrow * 33;
    this.camBasePos.set(0, 5.8 + narrow * 8.5, 8.4 + narrow * 25);
    // Pulling back for portrait leaves a wide desk floating in a tall frame with
    // ~38% of the height wasted on empty floor in front of it. Raising the look
    // target pitches that foreground out of the bottom and fills the top with
    // the wall/poster instead. Landscape is unaffected (narrow = 0).
    this.camBaseLook.set(0, 0.55 + narrow * 5, -1.3);
    this.camera.updateProjectionMatrix();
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
