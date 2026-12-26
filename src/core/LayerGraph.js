/**
 * LayerGraph.js
 * Draws the glass layer as the scene of a render graph the page built (see
 * GlFlip.attachGraph()). It only calls that graph's methods, so "gl-flip" does
 * not import RenderGraph.js.
 */
export class LayerGraph {
  constructor(glass, build) {
    this.glass = glass;
    this._build = build;
    this._graph = null;
    /** Something other than the graph itself asked for the next draw. */
    this.fresh = true;
    /** The picture still changes although the cards do not. */
    this.fading = false;
    this._time = 0;
    this._moved = true; // since settled() was last asked
    this._args = [[]];
    this._draws = 0;
    this._cards = (time) => {
      const [items, blur, goo] = this._args;
      this._draws = glass.renderItems(items, time, blur, goo);
    };
    this._ready(); // so a shader that does not compile throws from attachGraph()
    // Its own listener: with two GlFlips on the page the layer only calls one back
    this._onLost = () => this.drop();
    glass.canvas.addEventListener("webglcontextlost", this._onLost);
  }

  /** The graph, built again for the first frame after a lost context. */
  _ready() {
    const { gl } = this.glass;
    if (!this._graph && gl && !gl.isContextLost()) {
      const graph = this._build(gl, this._cards);
      if (!graph?.render) throw new Error("attachGraph(): the build function must return its RenderGraph");
      this._graph = graph;
    }
    return this._graph;
  }

  /**
   * One frame. `asleep`: no other frame is on its way, so this one has to say
   * whether the graph needs more of them (`fading`).
   */
  draw(items, time, blur, goo, { direct, asleep }) {
    const { glass, fresh } = this;
    this.fresh = false;
    this.fading = false;
    const graph = direct || glass.contextLost ? null : this._ready();
    if (!graph) {
      this._graph?.release(); // or an old trail would come back with the graph
      return glass.renderItems(items, time, blur, goo);
    }
    // The graph sizes its targets from the canvas, before the cards draw
    glass.syncViewport();
    // The cards hold still while a trail fades. So does their time, or a shader
    // that reads it would keep the picture changing for good.
    if (fresh) this._time = time;
    this._args = [items, blur, goo];
    graph.render(this._time);
    this._args = [[]];
    this._moved ||= fresh;
    if (asleep) {
      this.fading = !graph.settled(this._moved);
      this._moved = false;
      // Nothing on the glass and nothing left to fade: an idle page holds no targets
      if (!this.fading && !items.length) graph.release();
    }
    return this._draws;
  }

  get vramBytes() {
    return this._graph?.vramBytes ?? 0;
  }

  /** Lets go of everything on the GPU. The next draw() builds it again. */
  drop() {
    this._graph?.dispose();
    this._graph = null;
    this.fading = false;
  }

  dispose() {
    this.glass.canvas.removeEventListener("webglcontextlost", this._onLost);
    this.drop();
  }
}
