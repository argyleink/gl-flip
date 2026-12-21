/**
 * How far the browser clamped one scroll axis because the page got shorter:
 * the scroll moved toward 0 and now sits at its limit. Any other change is the
 * author's (scrollTo, a scroll lock let go), and there FLIP's first position is
 * where the element was on screen, so it needs no correction.
 */
export function clampShift(before, now, max) {
  return Math.abs(now) < Math.abs(before) && Math.abs(now) >= max - 1 ? now - before : 0;
}
