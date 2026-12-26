/**
 * BeforePaint.js
 * Runs a callback once at the very end of a frame: after every animation frame
 * and resize callback of the page, right before the browser paints. Whatever
 * asks for it during the frame, and however often, it runs once and sees all of
 * it. Asked from a timer or an event, it runs at the end of the frame to come.
 *
 * Browsers deliver resize notifications in that place, and an element that was
 * just observed always gets one. They come in rounds, and each round only takes
 * elements deeper in the tree than the shallowest one of the round before. A
 * page can ask from its own ResizeObserver callback, so the probes hang at the
 * end of a chain deeper than any page. Each reports one round after the other,
 * and the last one runs the callback. That leaves two rounds to the page: enough
 * for an observer that sizes cards and another that places them again.
 */
const DEPTH = 256;
const ROUNDS = 3;

export class BeforePaint {
  constructor(callback) {
    this._callback = callback;
    this._at = -1; // the probe that reports next, or none
    this._running = false;
    this._again = 0; // a request made by the callback itself waits for the next frame
    // Out of reach of the page's styles and queries. Nothing but the probes has a box.
    this._host = document.createElement("gl-flip-probe");
    this._host.style.cssText = "display:contents!important";
    this._host.setAttribute("aria-hidden", "true");
    let end = this._host.attachShadow({ mode: "closed" });
    const extend = (css) => {
      const el = document.createElement("div");
      el.style.cssText = css;
      return (end = end.appendChild(el));
    };
    for (let i = 0; i < DEPTH; i++) extend("display:contents");
    this._probes = Array.from({ length: ROUNDS }, () =>
      extend("position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none"));
    this._observer = new ResizeObserver(() => this._report());
  }

  get pending() {
    return this._at >= 0 || this._again > 0;
  }

  request() {
    if (this._running) {
      this._again ||= requestAnimationFrame(() => {
        this._again = 0;
        this.request();
      });
      return;
    }
    if (!this._host.isConnected) {
      // New, or the page threw it out along with everything else
      document.documentElement.append(this._host);
      this._observer.disconnect();
      this._at = -1;
    }
    if (this._at >= 0) return;
    this._at = 0;
    this._observer.observe(this._probes[0]);
  }

  _report() {
    this._observer.unobserve(this._probes[this._at]);
    if (++this._at < ROUNDS) {
      this._observer.observe(this._probes[this._at]);
      return;
    }
    this._at = -1;
    this._running = true;
    try {
      this._callback();
    } finally {
      this._running = false;
    }
  }

  dispose() {
    this._observer.disconnect();
    cancelAnimationFrame(this._again);
    this._host.remove();
    this.request = () => {};
  }
}
