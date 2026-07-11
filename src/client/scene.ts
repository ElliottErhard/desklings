import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { PAL } from './palette';
import { Category, Species } from './critters';

type Ease = (t: number) => number;
const easeOutBack: Ease = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeOutCubic: Ease = (t) => 1 - Math.pow(1 - t, 3);

type Vec3Like = { x: number; y: number; z: number };
type Tween = { target: Vec3Like; fromX: number; fromY: number; fromZ: number; toX: number; toY: number; toZ: number; t: number; dur: number; ease: Ease; onDone?: (() => void) | undefined };
type PhysSpec = { hx: number; hy: number; hz: number; mass: number };
type SpotKind = 'drawer' | 'clutter';
type Prop = { group: THREE.Group; body: CANNON.Body; homeX: number; homeZ: number; canHide: boolean; category: Category };

const START_LIVES = 3;
const DESK_TOP = 0.25;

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

  private readonly camBasePos = new THREE.Vector3(0, 9.0, 11.4);
  private readonly camBaseLook = new THREE.Vector3(0, -0.3, -0.3);
  private aimX = 0;
  private aimY = 0;
  private curX = 0;
  private curY = 0;

  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, -13, 0) });
  private props: Prop[] = [];
  private grabbed: Prop | null = null;
  private grabOffX = 0;
  private grabOffZ = 0;

  private critter!: THREE.Group;
  private tweens: Tween[] = [];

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
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(PAL.bg);
    this.scene.fog = new THREE.Fog(PAL.bg, 20, 42);

    this.camera = new THREE.PerspectiveCamera(44, 1, 0.1, 100);
    this.camera.position.copy(this.camBasePos);
    this.camera.lookAt(this.camBaseLook);

    this.world.allowSleep = true;
    this.world.defaultContactMaterial.friction = 0.55;
    this.world.defaultContactMaterial.restitution = 0.02;
    const solver = new CANNON.GSSolver();
    solver.iterations = 24;
    this.world.solver = solver;
    const desk = new CANNON.Body({ type: CANNON.Body.STATIC });
    desk.addShape(new CANNON.Box(new CANNON.Vec3(8, 0.25, 3.6)));
    this.world.addBody(desk);
    // Invisible barriers around the desk so nothing can be knocked off.
    const wall = (hx: number, hz: number, x: number, z: number): void => {
      const b = new CANNON.Body({ type: CANNON.Body.STATIC });
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, 2.5, hz)));
      b.position.set(x, 2.5, z);
      this.world.addBody(b);
    };
    wall(0.2, 3.8, -7.9, 0);
    wall(0.2, 3.8, 7.9, 0);
    wall(8, 0.2, 0, -3.7);
    wall(8, 0.2, 0, 3.7);

    this.addLights();
    this.buildDesk();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.4, 0.5, 0.86));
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

  private addLights(): void {
    this.scene.add(new THREE.HemisphereLight(0x9aa6c0, 0x2a2018, 0.6));
    const key = new THREE.DirectionalLight(0xfff2dd, 2.1);
    key.position.set(6, 13, 8);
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
    const fill = new THREE.DirectionalLight(0x8aa0c0, 0.35);
    fill.position.set(-8, 5, 6);
    this.scene.add(fill);
    const screenLight = new THREE.PointLight(0x6fb0d0, 6, 10, 2);
    screenLight.position.set(0, 2.2, 0.5);
    this.scene.add(screenLight);
  }

  // Create a dynamic body for a prop and wire it to its visual group.
  private register(group: THREE.Group, kind: SpotKind, category: Category, canHide: boolean): void {
    const phys = group.userData.phys as PhysSpec;
    const x = group.position.x;
    const z = group.position.z;
    const body = new CANNON.Body({ mass: phys.mass, type: CANNON.Body.DYNAMIC, linearDamping: 0.35, angularDamping: 0.85 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(phys.hx, phys.hy, phys.hz)), new CANNON.Vec3(0, phys.hy, 0));
    body.position.set(x, DESK_TOP, z);
    body.quaternion.setFromEuler(0, group.rotation.y, 0);
    this.world.addBody(body);
    group.userData = { kind, category };
    const prop: Prop = { group, body, homeX: x, homeZ: z, canHide, category };
    this.props.push(prop);
    this.scene.add(group);
  }

  private buildDesk(): void {
    const top = this.rbox(16, 0.5, 7.2, this.wood(PAL.deskTop), 0.14);
    top.castShadow = false;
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
    for (const lx of [-6.9, 6.9]) {
      for (const lz of [-3.0, 3.0]) {
        const leg = this.rbox(0.5, 3.4, 0.5, this.wood(PAL.leg), 0.06);
        leg.position.set(lx, -1.95, lz);
        this.scene.add(leg);
      }
    }

    const place = (g: THREE.Group, x: number, z: number, cat: Category, canHide: boolean, ry = 0) => {
      g.position.set(x, DESK_TOP, z);
      g.rotation.y = ry;
      this.register(g, 'clutter', cat, canHide);
    };
    place(this.buildMonitor(), 0, -2.15, 'tech', true);
    place(this.buildKeyboard(), 0, 1.5, 'tech', false, 0.02);
    place(this.buildMouse(), 3.0, 1.55, 'tech', false, -0.15);
    place(this.buildPhone(), -3.8, 1.7, 'tech', false, 0.2);
    place(this.buildPapers(), 1.3, -0.5, 'paper', false, -0.2);
    place(this.buildPenHolder(), -2.7, 0.5, 'paper', true, 0.1);
    place(this.buildHeadphones(), -1.4, -0.9, 'dark', true, 0.3);
    place(this.buildMug(), 2.8, -0.4, 'warm', true, 0.4);
    place(this.buildBottle(), 4.3, -0.4, 'warm', true);
    place(this.buildTissue(), 5.9, -0.5, 'paper', true, 0.1);
    place(this.buildBooks(), -4.6, -0.7, 'paper', true, 0.15);
    place(this.buildCanister(), -6.6, -0.7, 'dark', true);
    place(this.buildLamp(), -5.7, -1.9, 'warm', true, 0.3);
    place(this.buildFrame(), -3.2, -2.1, 'dark', true, 0.12);
    place(this.buildSpeaker(), 3.0, -2.0, 'tech', true, -0.2);
    place(this.buildPlant(), 4.7, -2.0, 'green', true);
    place(this.buildCactus(), 6.3, -2.0, 'green', true);

    this.critter = this.buildCritter(0xbbbbbb, 0x888888);
    this.critter.visible = false;
    this.scene.add(this.critter);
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
    const screen = this.mesh(new THREE.PlaneGeometry(4.9, 2.7), this.glow(PAL.monitorScreen, 0.75), false);
    screen.position.set(0, 2.35, 0.17);
    g.add(screen);
    // Collider = the stand/base footprint only (narrow), so the wide screen
    // housing doesn't overlap neighbours and explode on the first physics step.
    g.userData.phys = { hx: 1.2, hy: 1.9, hz: 0.6, mass: 12 };
    return g;
  }

  private buildKeyboard(): THREE.Group {
    const g = new THREE.Group();
    const base = this.rbox(4.4, 0.22, 1.5, this.plastic(PAL.keyboardBody), 0.08);
    base.position.y = 0.11;
    g.add(base);
    const cols = 12;
    const rows = 4;
    const kw = 0.28;
    const gap = 0.07;
    const totalW = cols * (kw + gap) - gap;
    const totalD = rows * (kw + gap) - gap;
    const cap = this.plastic(PAL.keycap);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const key = this.rbox(kw, 0.1, kw, cap, 0.03);
        key.position.set(-totalW / 2 + c * (kw + gap) + kw / 2, 0.25, -totalD / 2 + r * (kw + gap) + kw / 2);
        key.castShadow = false;
        g.add(key);
      }
    }
    g.userData.phys = { hx: 2.2, hy: 0.16, hz: 0.75, mass: 2.5 };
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
      const pen = this.cyl(0.045, 0.045, 1.25, this.plastic(c), 8);
      pen.position.set((i - 1.5) * 0.11, 0.95, (i % 2) * 0.08);
      pen.rotation.z = (i - 1.5) * 0.14;
      pen.rotation.x = (i % 2 ? 1 : -1) * 0.1;
      g.add(pen);
    });
    g.userData.phys = { hx: 0.36, hy: 0.42, hz: 0.36, mass: 1.2 };
    return g;
  }

  private buildMug(): THREE.Group {
    const g = new THREE.Group();
    const body = this.cyl(0.4, 0.36, 0.82, this.ceramic(PAL.mug));
    body.position.y = 0.41;
    g.add(body);
    const handle = this.mesh(new THREE.TorusGeometry(0.22, 0.06, 10, 20), this.ceramic(PAL.mug));
    handle.position.set(0.42, 0.42, 0);
    handle.rotation.y = Math.PI / 2;
    g.add(handle);
    const coffee = this.cyl(0.34, 0.34, 0.05, this.matte(PAL.coffee));
    coffee.position.y = 0.8;
    g.add(coffee);
    g.userData.phys = { hx: 0.42, hy: 0.42, hz: 0.42, mass: 1.4 };
    return g;
  }

  private buildBooks(): THREE.Group {
    const g = new THREE.Group();
    [PAL.book2, PAL.book1, PAL.book3].forEach((c, i) => {
      const b = this.rbox(2.6, 0.34, 1.8, this.matte(c), 0.03);
      b.position.y = 0.17 + i * 0.34;
      b.rotation.y = (i - 1) * 0.1;
      g.add(b);
    });
    g.userData.phys = { hx: 1.35, hy: 0.52, hz: 0.95, mass: 5 };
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
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = this.mesh(new THREE.ConeGeometry(0.12, 0.95, 5), i % 2 ? this.matte(PAL.plant) : this.matte(PAL.plantDark));
      leaf.position.set(Math.cos(a) * 0.18, 1.05, Math.sin(a) * 0.18);
      leaf.rotation.z = Math.cos(a) * 0.5;
      leaf.rotation.x = -Math.sin(a) * 0.5;
      g.add(leaf);
    }
    g.userData.phys = { hx: 0.44, hy: 0.68, hz: 0.44, mass: 2 };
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
    const bulb = this.mesh(new THREE.SphereGeometry(0.13, 12, 12), this.glow(PAL.bulb, 0.5), false);
    bulb.position.set(0, 1.42, 0.46);
    g.add(bulb);
    const light = new THREE.PointLight(0xffcf9a, 7, 9, 2);
    light.position.set(0, 1.3, 0.62);
    g.add(light);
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
    g.userData.phys = { hx: 0.5, hy: 0.75, hz: 0.42, mass: 2 };
    return g;
  }

  private buildTissue(): THREE.Group {
    const g = new THREE.Group();
    const box = this.rbox(1.4, 0.7, 0.95, this.matte(0x6fa8c8), 0.08);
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
    const body = this.cyl(0.28, 0.3, 1.5, this.plastic(0x5aa0b6), 20);
    body.position.y = 0.75;
    g.add(body);
    const cap = this.cyl(0.22, 0.22, 0.32, this.plastic(0x2a5566), 16);
    cap.position.y = 1.62;
    g.add(cap);
    g.userData.phys = { hx: 0.3, hy: 0.9, hz: 0.3, mass: 1 };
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
    g.userData.phys = { hx: 0.42, hy: 0.75, hz: 0.42, mass: 1.5 };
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
    g.userData.phys = { hx: 0.36, hy: 0.6, hz: 0.36, mass: 1.2 };
    return g;
  }

  private buildPhone(): THREE.Group {
    const g = new THREE.Group();
    const body = this.rbox(0.72, 0.09, 1.45, this.plastic(0x1c1f24), 0.07);
    body.position.y = 0.05;
    g.add(body);
    const screen = this.mesh(new THREE.PlaneGeometry(0.62, 1.32), this.glow(0x2a3a4a, 0.25), false);
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(0, 0.1, 0);
    g.add(screen);
    g.userData.phys = { hx: 0.38, hy: 0.07, hz: 0.74, mass: 0.5 };
    return g;
  }

  private buildCritter(color: number, shade: number): THREE.Group {
    const g = new THREE.Group();
    g.userData = { kind: 'critter' };
    const body = this.mesh(new THREE.SphereGeometry(0.5, 20, 16), new THREE.MeshStandardMaterial({ color, roughness: 0.55 }));
    g.add(body);
    for (const ex of [-0.18, 0.18]) {
      const white = this.mesh(new THREE.SphereGeometry(0.15, 14, 14), this.matte(0xffffff), false);
      white.position.set(ex, 0.08, 0.42);
      g.add(white);
      const pupil = this.mesh(new THREE.SphereGeometry(0.07, 10, 10), this.matte(0x2a2320), false);
      pupil.position.set(ex, 0.08, 0.54);
      g.add(pupil);
    }
    for (const ax of [-0.16, 0.16]) {
      const stalk = this.cyl(0.03, 0.03, 0.34, this.matte(shade), 6);
      stalk.position.set(ax, 0.62, 0);
      stalk.rotation.z = ax > 0 ? -0.25 : 0.25;
      g.add(stalk);
      const tip = this.mesh(new THREE.SphereGeometry(0.08, 10, 10), this.matte(shade), false);
      tip.position.set(ax * 1.4, 0.78, 0);
      g.add(tip);
    }
    for (const fx of [-0.24, 0.24]) {
      const foot = this.mesh(new THREE.SphereGeometry(0.14, 10, 10), this.matte(shade));
      foot.position.set(fx, -0.42, 0.16);
      foot.scale.y = 0.7;
      g.add(foot);
    }
    const hit = this.mesh(new THREE.SphereGeometry(0.7, 8, 8), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), false);
    g.add(hit);
    return g;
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

    // Reset every prop to its home resting pose.
    for (const p of this.props) {
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.wakeUp();
      p.body.velocity.setZero();
      p.body.angularVelocity.setZero();
      p.body.position.set(p.homeX, DESK_TOP, p.homeZ);
      p.body.quaternion.setFromEuler(0, p.group.rotation.y, 0);
    }

    this.critter.removeFromParent();
    this.critter = this.buildCritter(species.color, species.shade);
    this.critter.scale.setScalar(0.5);
    this.critter.visible = true;
    this.scene.add(this.critter);

    const hideable = this.props.filter((p) => p.canHide);
    const liked = hideable.filter((p) => p.category === species.likes);
    const pool = liked.length && Math.random() < 0.7 ? liked : hideable;
    const spot = pool[Math.floor(Math.random() * pool.length)]!;
    this.critter.position.set(spot.homeX + (Math.random() - 0.5) * 0.4, 0.38, spot.homeZ - 0.62);
  }

  private onDown(e: PointerEvent): void {
    if (this.state !== 'searching') return;
    this.setPointer(e);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = this.props.map((p) => p.group);
    targets.push(this.critter);
    const hit = this.raycaster.intersectObjects(targets, true)[0];
    if (!hit) return;
    const owner = this.ownerOf(hit.object);
    if (!owner) return;
    if (owner.userData.kind === 'critter') {
      this.doCatch();
      return;
    }
    const prop = this.props.find((p) => p.group === owner);
    if (!prop) return;
    this.grabbed = prop;
    prop.body.type = CANNON.Body.KINEMATIC;
    prop.body.wakeUp();
    prop.body.velocity.setZero();
    prop.body.angularVelocity.setZero();
    prop.body.quaternion.setFromEuler(0, prop.group.rotation.y, 0);
    this.dragPlane.setFromNormalAndCoplanarPoint(UP, new THREE.Vector3(0, DESK_TOP, 0));
    if (this.rayToPlane(e)) {
      this.grabOffX = prop.body.position.x - this.dragPoint.x;
      this.grabOffZ = prop.body.position.z - this.dragPoint.z;
    }
    if (!this.moved.has(prop)) {
      this.moved.add(prop);
      this.moves += 1;
      this.onMoves(this.moves);
    }
  }

  private onMove(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.aimX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    this.aimY = clamp(-(((e.clientY - rect.top) / rect.height) * 2 - 1), -1, 1);

    const prop = this.grabbed;
    if (!prop || this.state !== 'searching') return;
    if (!this.rayToPlane(e)) return;
    // Allow dragging slightly past the desk edges — release it there and it
    // falls off (costing a life). Normal centre rummaging stays safe.
    const nx = clamp(this.dragPoint.x + this.grabOffX, -9, 9);
    const nz = clamp(this.dragPoint.z + this.grabOffZ, -4.4, 5.2);
    const b = prop.body;
    b.velocity.set((nx - b.position.x) * 12, 0, (nz - b.position.z) * 12);
    b.position.set(nx, DESK_TOP, nz);
  }

  private onUp(e: PointerEvent): void {
    if (this.grabbed) {
      this.grabbed.body.type = CANNON.Body.DYNAMIC;
      this.grabbed.body.wakeUp();
      this.grabbed = null;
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
    this.critter.getWorldPosition(this.worldPos);
    this.puff(this.worldPos);
    this.tweens.push({ target: this.critter.scale, fromX: 0.5, fromY: 0.5, fromZ: 0.5, toX: 0.8, toY: 0.8, toZ: 0.8, t: 0, dur: 0.3, ease: easeOutBack });
    this.onStatus('Gotcha!');
    window.setTimeout(() => this.onCaught(this.species, this.moves, this.elapsed * 1000), 1050);
  }

  private loseLife(prop: Prop): void {
    // Respawn the fallen prop.
    if (this.grabbed === prop) this.grabbed = null;
    prop.body.type = CANNON.Body.DYNAMIC;
    prop.body.velocity.setZero();
    prop.body.angularVelocity.setZero();
    prop.body.position.set(prop.homeX, DESK_TOP + 0.3, prop.homeZ);
    prop.body.quaternion.setFromEuler(0, prop.group.rotation.y, 0);
    prop.body.wakeUp();

    this.lives -= 1;
    this.onLives(this.lives);
    if (this.lives <= 0) {
      this.state = 'idle';
      this.onStatus('It slipped away! Resetting…');
      window.setTimeout(() => this.start(this.species), 1500);
    } else {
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

  private clearHint(): void {
    if (this.hintMark) {
      this.scene.remove(this.hintMark);
      this.hintMark = null;
    }
  }

  private maybeHint(): void {
    if (this.hintMark || this.elapsed < 35) return;
    this.critter.getWorldPosition(this.worldPos);
    const m = this.mesh(new THREE.SphereGeometry(0.14, 10, 10), this.glow(0xffcf6b, 1.2), false);
    m.position.set(this.worldPos.x, this.worldPos.y + 2.4, this.worldPos.z);
    this.scene.add(m);
    this.hintMark = m;
  }

  // ---- loop --------------------------------------------------------------

  update(dt: number): void {
    this.world.step(1 / 60, dt, 3);

    // Sync meshes, and catch any prop knocked off the desk.
    for (const p of this.props) {
      const b = p.body;
      p.group.position.set(b.position.x, b.position.y, b.position.z);
      p.group.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      if (b.position.y < -1 && this.state === 'searching') this.loseLife(p);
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
    }
    if (this.state === 'found' && this.critter.visible) {
      this.critter.rotation.y += dt * 1.2;
    }

    const mul = this.grabbed ? 0.35 : 1;
    const k = Math.min(1, dt * 4);
    this.curX += (this.aimX * mul - this.curX) * k;
    this.curY += (this.aimY * mul - this.curY) * k;
    this.camera.position.set(this.camBasePos.x + this.curX * 1.8, this.camBasePos.y - this.curY * 0.7, this.camBasePos.z);
    this.camera.lookAt(this.camBaseLook.x + this.curX * 3.4, this.camBaseLook.y + this.curY * 2.0, this.camBaseLook.z);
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
    this.camera.updateProjectionMatrix();
  }
}

const UP = new THREE.Vector3(0, 1, 0);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
