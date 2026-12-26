import type { RenderGraph } from "./graph.js";

interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export interface PhysicsConfig extends SpringConfig {
  timeScale?: number;
  x?: SpringConfig;
  y?: SpringConfig;
  w?: SpringConfig;
  h?: SpringConfig;
}

type Preset = Required<SpringConfig> & { timeScale: number };
export const PHYSICS_PRESETS: {
  snappy: Preset;
  fluid: Preset;
  bouncy: Preset;
  heavy: Preset;
  whip: Preset;
  swoop: Record<"x" | "y" | "w" | "h", Required<SpringConfig>> & { timeScale: number };
  debugSlow: Preset;
  reduced: Preset;
};
export type Physics = keyof typeof PHYSICS_PRESETS | PhysicsConfig;

// Applications can register custom GLSL snippets by name.
export const VERTEX_PRESETS: Record<string, string>;
export const FRAGMENT_PRESETS: Record<string, string>;

interface Effects {
  vertexEffect?: string;
  fragmentEffect?: string;
  /** Edge gap in CSS pixels at which the goo vertex effect connects. Default 24. */
  gooDistance?: number;
}

interface ResizeOptions {
  /** Draw children separately on supported HTML-in-Canvas resizes. Default "preserve". */
  contentFit?: "preserve" | "stretch";
  /** Clamp uniform circular px radii at draw time ("auto", default) or at each endpoint. */
  radiusMode?: "auto" | "endpoints";
}

export interface GlFlipOptions extends Effects, ResizeOptions {
  physics?: Physics;
  motionBlur?: number;
  segments?: number;
  maxVramMB?: number;
  htmlInCanvas?: boolean;
  parkIdleMs?: number;
}

interface Point { x: number; y: number }
interface Size { w: number; h: number }
interface Rect extends Point, Size {}
/** `angle`: degrees clockwise about the centre of the box, whose x/y/w/h are measured before the turn. */
interface TurnedRect extends Rect { angle?: number }
interface Velocity { vx: number; vy: number }

export class VelocityTracker {
  constructor(windowMs?: number);
  windowMs: number;
  reset(): void;
  add(x: number, y: number, time?: number): void;
  getVelocity(time?: number): Velocity;
}

type Elements = HTMLElement | readonly HTMLElement[];
export type Snapshot = Map<HTMLElement, {
  rect: TurnedRect & { radius: number; corners?: number[] | null };
  interrupted: boolean;
  fromReady: boolean;
  hadValidCache?: boolean;
}>;

export interface TransitionOptions extends Effects, ResizeOptions, Partial<Velocity> {
  /** Preserve eligible children automatically (true, default), disable (false), or match direct children by CSS selector. */
  children?: boolean | string;
  /** Child position timing from -0.6 to 0.6. Positive leads with x, negative with y. Default 0. */
  axisLead?: number;
  /** Spread child start times over 0 to 0.6 of the motion. Default 0. */
  stagger?: number;
  physics?: Physics;
  contentChanged?: boolean;
  forceUpload?: boolean;
  zIndex?: number;
  keepAlive?: boolean;
  /**
   * Elements that start and land inside the same scroll container (overflow
   * auto/scroll) are clipped to its padding box in flight, like the DOM would.
   * Set false to let them fly over its edges. Default true.
   */
  scrollClip?: boolean;
}

export interface DragOptions<T extends HTMLElement = HTMLElement> extends Effects {
  handle?: string | Element | null;
  onDrop?: (el: T, drop: Point & Velocity) => void;
}

export interface DrivenBody {
  readonly current: TurnedRect & { radius: number; corners?: number[] | null };
  readonly velocity: Velocity;
  readonly mix: { value: number };
  readonly effect?: number;
  step(dt: number): void;
  isResting(): boolean;
  shiftPosition(dx: number, dy: number): void;
  setConfig(config: PhysicsConfig): void;
}

export interface DriveOptions extends Effects {
  zIndex?: number;
  params?: Float32Array | null;
  cull?: boolean;
  keepAlive?: boolean;
  lazy?: boolean;
  upgrade?: boolean;
}

export interface DrivenTrack extends Effects {
  vertexEffect: string;
  fragmentEffect: string;
  readonly el: HTMLElement;
  readonly spring: DrivenBody;
  params: Float32Array | null;
  zIndex: number;
  visible: boolean;
  cull: boolean;
  keepAlive: boolean;
}

export function createGlFlip(options?: GlFlipOptions): GlFlip;

export class GlFlip {
  constructor(options?: GlFlipOptions);
  readonly options: GlFlipOptions;
  readonly reducedMotion: boolean;
  readonly stats: { paints: number; frames: number };
  transition(elements: Elements, mutate: () => void, options?: TransitionOptions): void;
  capture(elements: Elements, options?: TransitionOptions): Snapshot;
  play(snapshot: Snapshot, options?: TransitionOptions): void;
  attachMagnetic(el: HTMLElement, options?: Effects & { strength?: number }): () => void;
  makeDraggable<T extends HTMLElement>(el: T, options?: DragOptions<T>): () => void;
  drive(el: HTMLElement, body: DrivenBody, options?: DriveOptions): DrivenTrack | null;
  release(el: HTMLElement): void;
  forget(el: HTMLElement): void;
  wake(): void;
  /**
   * Draws the whole glass layer through a graph from "gl-flip/graph". `build`
   * returns the graph, with `graph.scene(cards)` as its scene. It runs once now
   * and once more after a lost context. A second graph replaces the first.
   * Returns a function that detaches it.
   */
  attachGraph(build: (gl: WebGL2RenderingContext, cards: (time: number) => void) => RenderGraph): () => void;
  setEffects(effects?: Effects): void;
  setPhysics(physics: Physics): void;
  setMotionBlur(amount: number): void;
  setReducedMotionOverride(enabled: boolean): void;
  dispose(): void;
}

export function supportsHtmlInCanvas(): boolean;

export interface DrawableSurfaceOptions extends Effects {
  physics?: Physics;
  motionBlur?: number;
  forceFallback?: boolean;
}

interface SurfaceItem {
  el: HTMLElement;
  spring: DrivenBody;
  scale: number;
}

export class DrawableSurface {
  constructor(stage: HTMLElement, options?: DrawableSurfaceOptions);
  readonly stage: HTMLElement;
  readonly mode: "html-in-canvas" | "css";
  readonly size: Size;
  readonly resting: boolean;
  readonly reducedMotion: boolean;
  readonly stats: { paints: number; uploads: number; draws: number };
  add(el: HTMLElement): SurfaceItem;
  rectOf(el: HTMLElement): Rect | null;
  moveTo(el: HTMLElement, target: Point & { scale?: number }, impulse?: Partial<Velocity>): void;
  kick(el: HTMLElement, vx: number, vy: number): void;
  setEffects(effects?: Effects): void;
  setPhysics(physics: Physics): void;
  setReducedMotionOverride(enabled: boolean): void;
  dispose(): void;
}

export class Parking {
  constructor(canvas: HTMLCanvasElement, hooks?: { onLost?: (el: HTMLElement) => void });
  readonly canvas: HTMLCanvasElement;
  readonly count: number;
  isParked(el: HTMLElement): boolean;
  canTry(el: HTMLElement): boolean;
  /** Returns the elements that were not parked. */
  parkMany(elements: readonly HTMLElement[]): Set<HTMLElement>;
  slotRect(el: HTMLElement): TurnedRect | null;
  parkedSize(el: HTMLElement): Size | null;
  ghost(el: HTMLElement, rect: TurnedRect): boolean;
  alignGhosts(): void;
  hasGhost(el: HTMLElement): boolean;
  dropGhost(el: HTMLElement): void;
  home(el: HTMLElement): boolean;
  homeAll(): void;
  sweepOrphans(): void;
  dispose(): void;
}
