/**
 * gl-flip/graph
 * Opt-in WebGL2 texture-node render graph for screen-space post layers
 * (motion trails, separable bloom, global metaball goo) with zero-FBO bypass.
 */

export {
  CHUNK_LIB,
  resolveChunks,
  GraphNode,
  SceneNode,
  ShaderNode,
  FeedbackNode,
  MiniNode,
  RenderGraph,
  createTrailEffect,
  createBloomEffect,
  createGlobalGooEffect,
  buildSequentialChain,
} from "./core/RenderGraph.js";
