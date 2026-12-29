/**
 * Where to put a popover's left edge, in viewport pixels, so that it starts at its
 * term and stays `margin` pixels inside both sides of the viewport. A popover too
 * wide for that starts at the left margin.
 */
export function popoverLeft(termLeft: number, popoverWidth: number, viewportWidth: number, margin = 8): number {
  return Math.max(margin, Math.min(termLeft, viewportWidth - popoverWidth - margin));
}
