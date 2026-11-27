export const bibliographyFields = ['title', 'authors', 'publication', 'type', 'year'];

export function cleanBibliography(values, includeEmpty = false) {
  const fields = {};
  for (const key of bibliographyFields) {
    if (typeof values?.[key] !== 'string') continue;
    const value = values[key].trim().replace(/\s+/g, ' ').slice(0, 500);
    if (key === 'year' && value && !/^[12]\d{3}$/.test(value)) continue;
    if (value || includeEmpty) fields[key] = value;
  }
  return fields;
}

export function frontMatter(paper) {
  return paper.blocks.filter(({ page }) => page <= 2).map(({ text }) => text).join('\n').slice(0, 12_000);
}

function formValue(lines, label) {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return '';
  const value = lines[index].replace(label, '').replace(/^\s*[：:]\s*/, '').trim();
  return value || lines.slice(index + 1, index + 4).find((line) => !/^[：:]$/.test(line)) || '';
}

export function bibliography(paper) {
  const front = frontMatter(paper);
  const compact = front.replace(/(?<=\p{Script=Han})[^\S\n]+(?=\p{Script=Han})/gu, '');
  const lines = compact.split('\n');
  const thesis = /(?:硕士|博士|研究生)学位论文|\b(?:doctoral dissertation|master's thesis|doctoral thesis)\b/i.test(compact);
  const conference = front.match(/^(?:(?:\d+(?:st|nd|rd|th) )?(?:International )?(?:Conference|Symposium) on [^,\n]{8,150}|Proceedings of [^,\n]{8,150})/im)?.[0];
  const periodical = front.match(/^(?:Published in|Journal|Publication)\s*:\s*([^\n]{3,160})/im)?.[1];
  const title = thesis ? formValue(lines, /^(?:学位)?论文题目/) : '';
  const markedAuthors = [...front.split(/\bAbstract\b/i, 1)[0]
    .matchAll(/^([\p{L}][\p{L}.'’ -]{2,70}?)\s*[∗*†‡].{1,150}@[^\s]+/gmu)].map((match) => match[1].trim());
  const authors = formValue(lines, /^(?:作者姓名|作者[：:]|Authors?[：:])/i) || [...new Set(markedAuthors)].join('、');
  const university = thesis ?
    formValue(lines, /^(?:学位授予单位|授予学位单位)/) ||
      compact.match(/^([\p{Script=Han}]{2,18}大学)(?=\s*(?:$|博士|硕士|学位论文))/mu)?.[1] : '';
  const dated = compact.match(/(?:提交日期|答辩日期|授予日期|published(?:\s+on|\s+in)?\s*[:：])\s*[:：]?[^\d\n]*(?:\n[^\d\n]*)?((?:19|20)\d{2})/i)?.[1];
  const inferred = cleanBibliography({
    title, authors, publication: university || conference || periodical,
    type: thesis ? '学位论文' : conference ? '会议论文' : periodical ? '期刊论文' : /\barXiv:\d/i.test(front) ? '预印本' : '',
    year: dated || conference?.match(/\b(?:19|20)\d{2}\b/)?.[0],
  });
  return { title: paper.name.replace(/\.pdf$/i, ''), authors: '', publication: '', type: '', year: '',
    ...inferred, ...paper.pdfBibliography, ...paper.generatedBibliography, ...paper.metadataOverrides };
}
