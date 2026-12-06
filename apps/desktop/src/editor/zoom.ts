export const MIN_EDITOR_ZOOM = 40;
export const MAX_EDITOR_ZOOM = 300;
const WHEEL_ZOOM_STEP = 10;

/** Compute the next document zoom percentage for a Ctrl/Cmd+wheel or pinch gesture. */
export function computeNextZoom(
  currentZoom: number,
  deltaY: number,
  deltaMode = 0,
): number {
  const base = Number.isFinite(currentZoom) ? currentZoom : 100;
  const clampedBase = Math.max(MIN_EDITOR_ZOOM, Math.min(MAX_EDITOR_ZOOM, base));
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return Math.round(clampedBase);
  }
  const discreteWheel = deltaMode !== 0 || Math.abs(deltaY) >= 40;
  let next: number;
  if (discreteWheel) {
    next =
      deltaY < 0
        ? Math.floor(clampedBase / WHEEL_ZOOM_STEP) * WHEEL_ZOOM_STEP + WHEEL_ZOOM_STEP
        : Math.ceil(clampedBase / WHEEL_ZOOM_STEP) * WHEEL_ZOOM_STEP - WHEEL_ZOOM_STEP;
  } else {
    const step = Math.max(1, Math.round(Math.abs(deltaY) * 0.4));
    next = Math.round(clampedBase + (deltaY < 0 ? step : -step));
  }
  return Math.max(MIN_EDITOR_ZOOM, Math.min(MAX_EDITOR_ZOOM, next));
}
