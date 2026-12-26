export const CHUNK_LIB: Record<string, Record<string, string>>;
export function resolveChunks(source: string, lib?: Record<string, Record<string, string>>): string;

export interface NodeOptions {
  name?: string;
  scale?: number;
}

export type UniformValue = number | readonly [number, number] | readonly [number, number, number] | readonly [number, number, number, number];

export class GraphNode {
  readonly name: string;
  readonly scale: number;
  connect(inputName: string, sourceNode: GraphNode | MiniNode): this;
  /** Only valid inside `render()`, until the node's last reader has drawn. */
  outputTexture(): WebGLTexture | null;
  dispose(): void;
}

export class SceneNode extends GraphNode {}

export class ShaderNode extends GraphNode {
  setUniform(name: string, value: UniformValue): this;
}

export class FeedbackNode extends ShaderNode {}

export class MiniNode {
  readonly name: string;
  readonly outputNode: GraphNode;
  input(externalName: string, internalNode: GraphNode, internalInput: string): this;
  uniform(externalName: string, internalNode: ShaderNode, internalUniform: string): this;
  connect(externalName: string, sourceNode: GraphNode | MiniNode): this;
  setUniform(externalName: string, value: UniformValue): this;
  dispose(): void;
}

export class RenderGraph {
  constructor(gl: WebGL2RenderingContext);
  readonly vramBytes: number;
  scene(drawFn: (time: number) => void, options?: NodeOptions): SceneNode;
  shader(fragSource: string, uniforms?: Record<string, UniformValue>, options?: NodeOptions): ShaderNode;
  feedback(fragSource: string, uniforms?: Record<string, UniformValue>, options?: NodeOptions): FeedbackNode;
  output(node: GraphNode | MiniNode): this;
  render(time?: number): number;
  /**
   * Call after `render()`. True once rendering the same scene again would draw the
   * same picture, so a loop can stop. Always true without feedback nodes. With
   * them the GPU compares their last two frames, and the answer takes a few
   * frames. Pass true when the scene changed since the last call.
   */
  settled(sceneChanged?: boolean): boolean;
  /** Frees every target and what feedback nodes remember. The next `render()` starts over. */
  release(): void;
  dispose(): void;
}

export function createTrailEffect(graph: RenderGraph, options?: { decay?: number }): MiniNode;
export function createBloomEffect(
  graph: RenderGraph,
  options?: { threshold?: number; intensity?: number; scale?: number }
): MiniNode & { connectScene(scene: GraphNode): MiniNode };
export function createGlobalGooEffect(
  graph: RenderGraph,
  options?: { spread?: number; cutoff?: number }
): MiniNode & { connectScene(scene: GraphNode): MiniNode };
