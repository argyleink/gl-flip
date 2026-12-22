/**
 * gl-flip/debug
 * Opt-in telemetry HUD for a GlFlip controller. Importing "gl-flip" does not load it.
 */

import { DebugHUD } from "./core/DebugHUD.js";

/** Show the HUD for `flip`. Returns a function that removes it. */
export function attachDebugHUD(flip) {
  flip.hud?.dispose();
  const hud = new DebugHUD();
  flip.hud = hud;
  hud.report(flip, 0);
  return () => {
    hud.dispose();
    if (flip.hud === hud) flip.hud = null;
  };
}
