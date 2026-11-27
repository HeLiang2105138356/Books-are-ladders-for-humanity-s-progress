export const highlightColors = {
  yellow: '黄色',
  green: '绿色',
  blue: '蓝色',
  pink: '粉色',
  purple: '紫色',
  orange: '橙色',
  cyan: '青色',
  mint: '薄荷绿',
  indigo: '靛蓝色',
  rose: '玫红色',
  gray: '灰色',
};
export const defaultHighlightColor = Object.keys(highlightColors)[0];

export const textStyles = {
  bold: '加粗',
  italic: '斜体',
  strike: '删除线',
  underline: '下划线',
  wavy: '波浪线',
};

export function annotationStyles(entry) {
  if (!Array.isArray(entry?.styles)) return [];
  return Object.keys(textStyles).filter((style) => entry.styles.includes(style));
}

export function highlightColor(entry) {
  if (!entry?.highlight) return null;
  return Object.hasOwn(highlightColors, entry.highlightColor) ? entry.highlightColor : defaultHighlightColor;
}
