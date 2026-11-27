export function hasArea([, , width, height]) {
  return width > 0 && height > 0;
}

function bounds(item, viewport, ascent, descent) {
  const [a, b, c, d, x, y] = item.transform;
  const advance = Math.hypot(a, b);
  if (!advance || !Math.hypot(c, d) || !item.width) return null;
  const dx = a / advance * item.width;
  const dy = b / advance * item.width;
  const vertices = [ascent, descent].flatMap((offset) => [
    viewport.convertToViewportPoint(x + c * offset, y + d * offset),
    viewport.convertToViewportPoint(x + c * offset + dx, y + d * offset + dy),
  ]);
  const xs = vertices.map(([px]) => px / viewport.width);
  const ys = vertices.map(([, py]) => py / viewport.height);
  const clamp = (value) => Math.max(0, Math.min(1, value));
  const left = clamp(Math.min(...xs));
  const top = clamp(Math.min(...ys));
  return [left, top, clamp(Math.max(...xs)) - left, clamp(Math.max(...ys)) - top];
}

function fontBounds(style) {
  return [style?.ascent ?? .85, style?.descent ?? -.2];
}

export function textRectangle(item, viewport, style) {
  const [ascent, descent] = fontBounds(style);
  return Number.isFinite(ascent) && Number.isFinite(descent) && ascent > descent ?
    bounds(item, viewport, ascent, descent) : bounds(item, viewport, .85, -.2);
}

export function rectangleKey(rect) {
  return rect.map((value) => Number(value).toFixed(6)).join(':');
}

export function repairTextRectangles(content, viewport) {
  const repairs = new Map();
  for (const item of content.items) {
    if (!item.str?.trim()) continue;
    const style = content.styles[item.fontName];
    const [ascent, descent] = fontBounds(style);
    if (ascent > descent) continue;
    const previous = bounds(item, viewport, ascent, descent);
    const corrected = textRectangle(item, viewport, style);
    if (previous && !hasArea(previous) && corrected && hasArea(corrected)) {
      repairs.set(rectangleKey(previous), corrected);
    }
  }
  return repairs;
}
