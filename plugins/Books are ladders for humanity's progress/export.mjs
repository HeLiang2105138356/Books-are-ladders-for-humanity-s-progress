import { findParagraph, paperChat } from './reading.mjs';
import { annotationStyles, highlightColor, highlightColors, textStyles } from './web/highlights.mjs';
import { chatQuotes, figureFields, sameScope } from './web/annotations.mjs';
import { crc32 } from 'node:zlib';

const plain = (value) => value.replace(/[\\*_\[\]<>#]/g, '\\$&');
const inline = (value) => plain(value.replace(/\s+/g, ' ').trim());
const quoted = (value) => value.split(/\r?\n/).map((line) => '> ' + plain(line)).join('\n');

export function markdown(paper, version, options) {
  const sources = new Map(paper.blocks.map((block) => [block.id, block]));
  const used = new Map();
  function references(ids) {
    return ids.filter((id) => sources.has(id)).map((id) => {
      if (!used.has(id)) used.set(id, used.size + 1);
      return '[^' + used.get(id) + ']';
    }).join('');
  }
  const output = ['# ' + inline(version.title), '', '原文　' + inline(paper.name), ''];
  for (const section of version.sections) {
    output.push('## ' + inline(section.title), '');
    for (const paragraph of [section.summary, ...(options.outline ? [] : section.paragraphs)]) {
      const prefix = paragraph.kind === 'inference' ? '**Codex 推断**　' : '';
      output.push(prefix + inline(paragraph.text) + references(paragraph.sourceIds), '');
    }
  }
  const anchors = paper.annotations.filter((entry) => sameScope(entry, { versionId: version.id }));
  output.push(...annotationSections(anchors, options, (entry) =>
    references(findParagraph(version, entry.paragraphId)?.sourceIds ?? [])));
  const chat = options.chat ? paperChat(paper) : [];
  if (chat.length) {
    output.push('## 问答', '');
    for (const message of chat) {
      for (const quote of chatQuotes(message)) output.push(quoted(quote), '');
      output.push('**问**　' + inline(message.question), '',
        '**答**　' + inline(message.text) + references(message.sourceIds), '');
    }
  }
  if (used.size) {
    for (const [id, number] of used) {
      const block = sources.get(id);
      output.push('[^' + number + ']: PDF 第 ' + block.page + ' 页。' + inline(block.text));
    }
    output.push('');
  }
  return output.join('\n');
}

function annotationSections(anchors, options, references = () => '') {
  const output = [];
  for (const [label, enabled, predicate, render] of [
    ['笔记', options.notes, (entry) => entry.note?.trim(), (entry) => quoted(entry.note)],
    ['高亮', options.highlights, highlightColor, (entry) => '**颜色**　' + highlightColors[highlightColor(entry)]],
    ['文字样式', options.styles, (entry) => annotationStyles(entry).length, (entry) =>
      '**样式**　' + annotationStyles(entry).map((style) => textStyles[style]).join('、')],
  ]) {
    const selected = enabled ? anchors.filter(predicate) : [];
    if (!selected.length) continue;
    output.push('## ' + label, '');
    for (const entry of selected) output.push(quoted(entry.quote) + references(entry), '', render(entry), '');
  }
  return output;
}

export function annotationMarkdown(anchors, options) {
  const sections = annotationSections(anchors, options);
  return sections.length ? '\n' + sections.join('\n') : '';
}

export function figureMarkdown(paper, figures) {
  const clean = (value) => value.replace(/[\[\]\r\n]/g, ' ');
  const output = ['# ' + clean(paper.name.replace(/\.pdf$/i, '')) + ' · 图片解析', ''];
  for (const [index, item] of figures.entries()) {
    const title = clean(item.label || '图 ' + (index + 1));
    output.push('## ' + title, '', 'PDF 第 ' + item.page + ' 页', '');
    if (item.thumbnail) output.push('![' + title + '](images/' + item.id + '.jpg)', '');
    if (item.caption) output.push(item.caption, '');
    for (const [key, label] of Object.entries(figureFields)) {
      if (item[key]) output.push('### ' + label, '', item[key], '');
    }
  }
  return output.join('\n');
}

// Store the Markdown and its relative image files in a UTF-8 ZIP.
export function zipArchive(files) {
  const entries = [];
  const directory = [];
  let offset = 0;
  for (const { name, data } of files) {
    const filename = Buffer.from(name);
    const hash = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(hash, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    entries.push(local, filename, data);
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.reduce((size, entry) => size + entry.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, ...directory, end]);
}
