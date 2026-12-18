import type { Physics } from "./index.js";

export interface FontAxis {
  tag: string;
  min: number;
  def: number;
  max: number;
}

export interface QuadraticCurve {
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
  p3x: number;
  p3y: number;
}

export interface DecodedGlyph {
  gid: number;
  advance: number;
  contours: QuadraticCurve[][];
  empty: boolean;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface LaidGlyph {
  gid: number;
  x: number;
  y: number;
  size: number;
}

export interface LayoutResult {
  glyphs: LaidGlyph[];
  width: number;
  height: number;
  lines: number;
}

export interface LayoutOptions {
  maxWidth?: number;
  lineHeight?: number;
  align?: "left" | "center" | "right";
}

export interface ParsedTtfFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  readonly capHeight: number;
  readonly numGlyphs: number;
  readonly axes: FontAxis[] | null;
  readonly hasGposKerning: boolean;
  readonly hasLegacyKerning: boolean;
  glyphIdForCodePoint(codePoint: number): number;
  kerning(leftGid: number, rightGid: number): number;
  getGlyph(gid: number): DecodedGlyph;
  measureLine(text: string, fontSize: number): number;
  layoutText(text: string, fontSize: number, options?: LayoutOptions): LayoutResult;
  withAxes(axes: Record<string, number>): ParsedTtfFont;
}

export interface ParseTtfOptions {
  axes?: Record<string, number> | null;
}

export function parseTtf(buffer: ArrayBuffer, options?: ParseTtfOptions): ParsedTtfFont;
export function loadTtf(url: string, options?: ParseTtfOptions): Promise<ParsedTtfFont>;

export type ColorInput = string | readonly [number, number, number] | readonly [number, number, number, number];

export function packRGBA8(r: number, g: number, b: number, a?: number): number;
export function parseColor(input?: ColorInput, fallback?: [number, number, number, number]): [number, number, number, number];

export interface GlyphRange {
  start: number;
  count: number;
}

export class SlugFontAtlas {
  constructor(gl: WebGL2RenderingContext, font: ParsedTtfFont);
  /** Bytes allocated for the curve, band and glyph tables. */
  readonly vramBytes: number;
  readonly stats: { packedGlyphs: number; totalCurves: number; curveTexels: number; bandTexels: number };
  prepackAscii(): void;
  /** Binds the tables to units 0, 1 and 3, uploading the rows that changed. */
  bind(): void;
  dispose(): void;
}

export interface SlugCardRendererOptions {
  /** 0 to 1. Blends coverage toward its square root, for small or light text. */
  opticalWeight?: number;
}

/** Cards and their text as one instanced draw, in the order they were added. */
export class SlugCardRenderer {
  constructor(gl: WebGL2RenderingContext, font: ParsedTtfFont, options?: SlugCardRendererOptions);
  readonly atlas: SlugFontAtlas;
  /** Instances in the stream: shells, glyphs and reserved slots. */
  readonly count: number;
  readonly glyphCount: number;
  readonly cardCount: number;
  readonly activeVramBytes: number;
  readonly vramBytes: number;
  opticalWeight: number;
  /** Empties the stream. Card state is kept. */
  begin(): void;
  /** One card's state for the next draw. Colors are 0 to 1, `stroke` is rgb. */
  setCard(
    index: number, x: number, y: number, w: number, h: number, radius: number,
    fill: readonly number[], stroke: readonly number[], strokeWidth?: number, opacity?: number, scaleX?: number, scaleY?: number
  ): void;
  /** Appends the card's rounded rectangle. Whatever is added after it paints over it. */
  addShell(cardIndex: number): void;
  addLaidText(laid: LayoutResult, localX: number, localY: number, packedColor: number, cardIndex?: number, reserve?: number): GlyphRange;
  /** False when the text needs more slots than the range holds. */
  patchLaidText(range: GlyphRange, laid: LayoutResult, localX: number, localY: number, packedColor: number, cardIndex?: number): boolean;
  draw(cssW: number, cssH: number, pxW: number, pxH: number, options?: { clear?: boolean }): number;
  dispose(): void;
}

export interface SlugTextLine {
  text: string;
  size?: number;
  color?: ColorInput;
  x?: number;
  y?: number;
  maxWidth?: number;
  lineHeight?: number;
  align?: "left" | "center" | "right";
  reserve?: number;
}

export interface SlugCardSpec {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  radius?: number;
  fill?: ColorInput;
  stroke?: ColorInput;
  strokeWidth?: number;
  opacity?: number;
  zIndex?: number;
  lines?: SlugTextLine[];
}

export interface SlugCardHandle {
  readonly baseW: number;
  readonly baseH: number;
  scale: number;
  zIndex: number;
  opacity: number;
}

export interface SlugSurfaceOptions {
  physics?: Physics;
  opticalWeight?: number;
  prepackAscii?: boolean;
}

export class SlugSurface {
  constructor(stage: HTMLElement, font: ParsedTtfFont, options?: SlugSurfaceOptions);
  readonly stage: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly isWebGL2: boolean;
  readonly size: { w: number; h: number };
  readonly resting: boolean;
  readonly reducedMotion: boolean;
  readonly vramBytes: number;
  readonly stats: { frames: number; draws: number; patches: number; rebuilds: number };
  add(spec?: SlugCardSpec): SlugCardHandle;
  remove(card: SlugCardHandle): boolean;
  moveTo(
    card: SlugCardHandle,
    target: { x?: number; y?: number; w?: number; h?: number; scale?: number },
    impulse?: { vx?: number; vy?: number }
  ): void;
  kick(card: SlugCardHandle, vx: number, vy: number): void;
  setText(card: SlugCardHandle, lineIndex: number, text: string): void;
  setStyle(
    card: SlugCardHandle,
    style: { fill?: ColorInput; stroke?: ColorInput; strokeWidth?: number; radius?: number; opacity?: number; zIndex?: number }
  ): void;
  rectOf(card: SlugCardHandle): { x: number; y: number; w: number; h: number } | null;
  hitTest(stageX: number, stageY: number): SlugCardHandle | null;
  setPhysics(preset: Physics): void;
  setOpticalWeight(weight: number): void;
  setReducedMotionOverride(on: boolean): void;
  renderNow(): number;
  dispose(): void;
}
