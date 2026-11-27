import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { cleanBibliography } from './bibliography.mjs';
import { textRectangle } from './web/pdf-geometry.mjs';

export const pdfRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

export function readLines(content, viewport) {
  const lines = [];
  let text = '';
  let rects = [];
  let previous;
  function flush() {
    if (text.trim()) lines.push({ text: text.trim(), rects });
    text = '';
    rects = [];
    previous = undefined;
  }
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const box = item.str.trim() && textRectangle(item, viewport, content.styles[item.fontName]);
    if (box) {
      const sameLine = previous && Math.abs(previous[1] - box[1]) < Math.max(previous[3], box[3]) * 0.65;
      const horizontalGap = previous && box[0] - previous[0] - previous[2];
      if (previous && (!sameLine || horizontalGap > 0.09 || box[0] < previous[0] - 0.025)) flush();
      if (previous && horizontalGap > 0.004 && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
      rects.push(box);
      previous = box;
    }
    text += item.str;
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

function groupLines(lines, page) {
  const blocks = [];
  let group = [];
  function flush() {
    if (!group.length) return;
    blocks.push({
      id: 'p' + page + 'b' + (blocks.length + 1),
      page,
      text: group.map((line) => line.text).join(' '),
      rects: group.flatMap((line) => line.rects),
    });
    group = [];
  }
  for (const line of lines) {
    const last = group.at(-1)?.rects[0];
    const next = line.rects[0];
    if (last && next) {
      const distance = next[1] - last[1];
      if (distance < 0 || distance > Math.max(last[3], next[3]) * 2 ||
          Math.abs(last[0] - next[0]) > 0.13) flush();
    }
    group.push(line);
    if (group.length >= 4) flush();
  }
  flush();
  return blocks;
}

export function openPdf(bytes) {
  return getDocument({
    data: Uint8Array.from(bytes),
    cMapUrl: join(pdfRoot, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(pdfRoot, 'standard_fonts') + '/',
    wasmUrl: join(pdfRoot, 'wasm') + '/',
    iccUrl: join(pdfRoot, 'iccs') + '/',
    stopAtErrors: true,
    useSystemFonts: true,
  });
}

export async function inspectPdf(bytes) {
  const task = openPdf(bytes);
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 150) throw new Error('第一版支持最多 150 页的可选中文字 PDF。');
    const blocks = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      blocks.push(...groupLines(readLines(content, page.getViewport({ scale: 1 })), number));
      page.cleanup();
    }
    if (blocks.map((block) => block.text).join('').replace(/\s/g, '').length < 30) {
      throw new Error('没有提取到足够的文字。请导入可选中文字的 PDF。');
    }
    const metadata = await pdf.getMetadata().catch(() => null);
    const info = metadata?.info ?? {};
    const xmp = metadata?.metadata;
    const publication = xmp?.get('prism:publicationname');
    const date = xmp?.get('prism:publicationdate') || xmp?.get('prism:coverdate');
    const pdfBibliography = cleanBibliography({ title: info.Title, authors: info.Author,
      publication, year: typeof date === 'string' ? date.match(/^\d{4}/)?.[0] : '' });
    return { pages: pdf.numPages, blocks, pdfBibliography };
  } finally {
    await task.destroy();
  }
}
