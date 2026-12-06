/** Square photo crop maths. The picture sits under a square frame of F pixels; it can be moved and zoomed. */
export const MAX_ZOOM = 5;
export interface CropView { zoom: number; ox: number; oy: number } // ox, oy: picture centre relative to the frame centre, in screen pixels
export interface Rect { originX: number; originY: number; width: number; height: number }

export const baseScale = (w: number, h: number, frame: number) => frame / Math.min(w, h);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keeps the zoom in range and the picture covering the whole frame, so there is never an empty edge. */
export function clampView(v: CropView, w: number, h: number, frame: number): CropView {
  const zoom = clamp(v.zoom, 1, MAX_ZOOM);
  const s = baseScale(w, h, frame) * zoom;
  const mx = Math.max(0, (w * s - frame) / 2), my = Math.max(0, (h * s - frame) / 2);
  return { zoom, ox: clamp(v.ox, -mx, mx), oy: clamp(v.oy, -my, my) };
}
/** Zooms around the frame centre. */
export function zoomBy(v: CropView, factor: number, w: number, h: number, frame: number): CropView {
  const zoom = clamp(v.zoom * factor, 1, MAX_ZOOM);
  const k = zoom / v.zoom;
  return clampView({ zoom, ox: v.ox * k, oy: v.oy * k }, w, h, frame);
}
/** The part of the original picture, in its own pixels, that is inside the frame. */
export function cropRect(v: CropView, w: number, h: number, frame: number): Rect {
  const s = baseScale(w, h, frame) * v.zoom;
  const side = Math.min(frame / s, w, h);
  const cx = w / 2 - v.ox / s, cy = h / 2 - v.oy / s;
  const size = Math.max(1, Math.floor(side));
  return {
    originX: clamp(Math.round(cx - side / 2), 0, w - size),
    originY: clamp(Math.round(cy - side / 2), 0, h - size),
    width: size, height: size,
  };
}
