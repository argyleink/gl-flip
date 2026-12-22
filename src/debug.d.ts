import type { GlFlip } from "./index.js";

/** Show the telemetry HUD for `flip`. Returns a function that removes it. `flip.dispose()` removes it too. */
export function attachDebugHUD(flip: GlFlip): () => void;
