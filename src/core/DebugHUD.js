/**
 * DebugHUD.js
 * Minimal Swiss-style floating telemetry pill. Opt-in through gl-flip/debug.
 */

export class DebugHUD {
  constructor() {
    this.el = document.createElement("div");
    this.el.id = "glflip-debug-hud";
    Object.assign(this.el.style, {
      position: "fixed",
      bottom: "20px",
      right: "20px",
      zIndex: "2147483647",
      padding: "12px 16px",
      borderRadius: "14px",
      background: "rgba(17, 17, 17, 0.9)",
      backdropFilter: "blur(10px)",
      border: "1px solid rgba(255, 255, 255, 0.12)",
      color: "#f5f5f5",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: "11px",
      lineHeight: "1.6",
      pointerEvents: "none",
      minWidth: "230px",
      boxShadow: "0 12px 32px rgba(0, 0, 0, 0.22)",
    });
    document.body.appendChild(this.el);
    this._frames = 0;
    this._fps = 0;
    this._lastFpsTime = performance.now();
  }

  /** GlFlip calls this after each draw and once more when its loop goes to sleep. */
  report({ active, glass, reducedMotion, _sleeping, _graph }, drawCalls) {
    this.update({
      activeCount: active.size,
      drawCalls,
      sleeping: _sleeping && !_graph?.fading,
      graphBytes: _graph?.vramBytes ?? 0,
      parked: glass.parking?.count || 0,
      poolStats: glass.isWebGL2
        ? glass.pool.getStats()
        : { tier: "Tier 3 (CSS FLIP)", vramMB: "0.00", budgetMB: "0", cachedElements: 0 },
      shaderStats: glass.isWebGL2 ? glass.pipeline.getStats() : null,
      reducedMotion,
    });
  }

  update({ activeCount, drawCalls, sleeping, poolStats, shaderStats, reducedMotion, parked = 0, graphBytes = 0 }) {
    this._frames++;
    const now = performance.now();
    if (now - this._lastFpsTime >= 350) {
      this._fps = Math.round((this._frames * 1000) / (now - this._lastFpsTime));
      this._frames = 0;
      this._lastFpsTime = now;
    }

    const dot = sleeping
      ? '<span style="color:#737373">●</span> SLEEPING (0% GPU)'
      : `<span style="color:#4ade80">●</span> ACTIVE (${this._fps} FPS)`;

    const parallel = shaderStats?.parallelCompile ? "KHR Async" : "Sync";

    this.el.innerHTML = `
      <div style="font-weight:700;letter-spacing:0.04em;margin-bottom:4px;color:#fff">GLFLIP // TELEMETRY</div>
      <div>${dot}</div>
      <div>Tier: ${poolStats.tier}</div>
      <div>Springs: ${activeCount} · Draws: ${drawCalls} · Parked: ${parked}</div>
      <div>Shaders: ${shaderStats?.readyPrograms ?? 0}/${shaderStats?.cachedPrograms ?? 0} (${parallel})</div>
      <div>VRAM: ${poolStats.vramMB} / ${poolStats.budgetMB} MB (${poolStats.cachedElements} els)${graphBytes ? ` + ${(graphBytes / 1048576).toFixed(1)} MB graph` : ""}</div>
      <div>Reduced Motion: ${reducedMotion ? "ON" : "OFF"}</div>
    `;
  }

  dispose() {
    this.el.remove();
  }
}
