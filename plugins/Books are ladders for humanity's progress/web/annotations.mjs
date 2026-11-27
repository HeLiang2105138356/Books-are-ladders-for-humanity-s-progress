export const annotationAreas = {
  reading: '全文解析',
  figures: '图片解析',
  translation: '全文翻译',
};

export const figureFields = {
  overview: '图示内容',
  interpretation: '解读与结论',
  limitations: '证据局限',
};

export const maxChatQuotes = 12;
export const maxChatQuoteLength = 2400;

export const annotationArea = (entry) => entry.area ?? 'reading';
export const figureParagraphId = (id, field) => id + '-' + field;
export const translationParagraphId = (page, index) => 'translation-' + page + '-' + index;
export const chatQuotes = (message) => message.quotes ?? (message.quote ? [message.quote] : []);

export function sameScope(first, second) {
  const area = annotationArea(first);
  if (area !== annotationArea(second)) return false;
  if (area === 'reading') return first.versionId === second.versionId;
  if (area === 'translation') return first.language === second.language;
  return true;
}
