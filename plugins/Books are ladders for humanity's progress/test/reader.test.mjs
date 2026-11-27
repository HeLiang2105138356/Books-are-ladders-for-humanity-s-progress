import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createReader } from '../server.mjs';
import { answerPaper, codexLoginMessage } from '../reading.mjs';
import { enclosingPdfRect, pdfLineRects, PdfViewer, rotatePdfRect } from '../web/pdf-viewer.mjs';
import { hasArea, rectangleKey, repairTextRectangles, textRectangle } from '../web/pdf-geometry.mjs';
import { annotationStyles, highlightColor, highlightColors } from '../web/highlights.mjs';
import { figureParagraphId, translationParagraphId } from '../web/annotations.mjs';

function testPdf(text = 'Read the original evidence in the PDF.', drawing = '') {
  const contents = 'BT /F1 14 Tf 45 650 Td (' + text + ') Tj ET\n' + drawing;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 720] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + contents.length + ' >>\nstream\n' + contents + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const startXref = pdf.length;
  return pdf + 'xref\n0 6\n0000000000 65535 f \n' +
    offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + startXref + '\n%%EOF\n';
}

function unpackZip(bytes) {
  const files = new Map();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    const length = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28);
    files.set(name, bytes.subarray(start, start + length));
    offset = start + length;
  }
  return files;
}

test('Chat sends PDF text only when needed and reviews late pages of a long paper', async () => {
  const title = { id: 'p1b1', page: 1, text: 'Originality declaration and contents only.' };
  const body = Array.from({ length: 200 }, (_, index) => ({ id: 'p2b' + (index + 1), page: 2,
    text: 'A general research methods passage. '.repeat(12) + 'Part ' + index }));
  const result = { id: 'p3b1', page: 3, text: 'The reported test set also appears in the training set.' };
  const paper = { pages: 4, blocks: [title, ...body, result] };
  const usage = (input, output, contextWindow) => ({ input_tokens: input, output_tokens: output, contextWindow });
  const explanation = await answerPaper(paper, [], [], 'What is a test set?', async (prompt, schema, _signal, _images, onUsage) => {
    assert.ok(schema.properties.mode);
    assert.doesNotMatch(prompt, /declaration|methods passage|p3b1/);
    onUsage(usage(100, 15, 4000));
    return { mode: 'none', text: 'It is data held out for evaluation.' };
  });
  assert.deepEqual(explanation.pdf, { mode: 'none', batches: 0 });
  assert.equal(explanation.usage.contextWindowTokens, 4000);
  assert.equal(explanation.usage.calls, 1);

  const batches = [];
  const review = await answerPaper(paper, [], [explanation], '这篇论文错误在哪？',
    async (prompt, schema, _signal, _images, onUsage) => {
      if (schema.properties.mode) {
        assert.doesNotMatch(prompt, /Originality declaration|reported test set/);
        onUsage(usage(100, 10, 4000));
        return { mode: 'document', text: '' };
      }
      if (schema.properties.findings) {
        batches.push(prompt);
        onUsage(usage(800, 30, 4000));
        return { findings: prompt.includes(result.text) ?
          [{ text: 'Possible data leakage.', sourceIds: [result.id, 'invented'] }] : [] };
      }
      assert.match(prompt, /3\/4 页/);
      assert.match(prompt, /\[p3b1\] The reported test set/);
      assert.doesNotMatch(prompt, /Originality declaration|invented/);
      onUsage(usage(150, 40, undefined));
      return { text: 'Check for data leakage.', sourceIds: [result.id, title.id] };
    });
  assert.equal(batches.length, 2);
  assert.match(batches[0], /Originality declaration/);
  assert.ok(batches[1].includes(result.text));
  assert.deepEqual(review.pdf, { mode: 'document', pages: 3, totalPages: 4, batches: 2 });
  assert.deepEqual(review.sourceIds, [result.id]);
  assert.deepEqual(review.usage, { calls: 4, reportedCalls: 4, inputTokens: 1850, outputTokens: 110,
    contextWindowTokens: 4000 });

  const selection = await answerPaper(paper, [{ quote: 'test set', paragraph: { sourceIds: [result.id] } }], [],
    'What does this line say?', async (prompt, schema) => {
      if (schema.properties.mode) return { mode: 'selection', text: '' };
      assert.match(prompt, /The reported test set/);
      assert.doesNotMatch(prompt, /methods passage|Originality declaration/);
      return { text: 'The training and test data overlap.', sourceIds: [result.id] };
    });
  assert.equal(selection.pdf.mode, 'selection');
  assert.equal(selection.pdf.pages, 1);
  assert.equal(selection.usage.reportedCalls, 0);
});

test('Repairs stored zero-height citation boxes using the original text position', () => {
  const viewport = { width: 200, height: 100, convertToViewportPoint: (x, y) => [x, 100 - y] };
  const item = { str: 'Evidence', transform: [12, 0, 0, 12, 40, 30], width: 30, fontName: 'f1' };
  const style = { ascent: 0, descent: 0 };
  const corrected = textRectangle(item, viewport, style);
  assert.ok(hasArea(corrected));
  assert.ok(corrected[1] < .7 && corrected[1] + corrected[3] > .7);
  const repairs = repairTextRectangles({ items: [item], styles: { f1: style } }, viewport);
  assert.deepEqual(repairs.get(rectangleKey([.2, .7, .15, 0])), corrected);
});

test('Rotates normalized PDF citation bounds with the displayed page', () => {
  const bounds = [0.125, 0.25, 0.375, 0.0625];
  assert.deepEqual(rotatePdfRect(bounds, 0), bounds);
  assert.deepEqual(rotatePdfRect(bounds, 90), [0.6875, 0.125, 0.0625, 0.375]);
  assert.deepEqual(rotatePdfRect(bounds, 180), [0.5, 0.6875, 0.375, 0.0625]);
  assert.deepEqual(rotatePdfRect(bounds, 270), [0.25, 0.5, 0.0625, 0.375]);
});

test('Merges PDF text fragments on the same line and keeps different lines separate', () => {
  const rects = [
    [.125, .25, .1875, .0625], [.375, .265625, .25, .03125],
    [.125, .375, .375, .0625], [.1875, .5, .125, .0625],
  ];
  const lines = pdfLineRects(rects);
  assert.deepEqual(lines, [[.125, .25, .5, .0625], [.125, .375, .375, .0625], [.1875, .5, .125, .0625]]);
  assert.deepEqual(lines.map((line) => rotatePdfRect(line, 90)),
    [[.6875, .125, .0625, .5], [.5625, .125, .0625, .375], [.4375, .1875, .0625, .125]]);
  assert.deepEqual(enclosingPdfRect(rects), [.125, .25, .5, .3125]);
  assert.deepEqual(pdfLineRects([]), []);
});

test('Control-wheel uses the PDF zoom levels and leaves ordinary scrolling alone', () => {
  const viewer = Object.create(PdfViewer.prototype);
  Object.assign(viewer, { sheets: [{}], spreads: [], activePage: 1, columns: 1, zoom: 'fit-width', scale: .9,
    onChange: () => {} });
  function wheel(ctrlKey, deltaY) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { ctrlKey, deltaY });
    viewer.handleWheel(event);
    return event.defaultPrevented;
  }
  assert.equal(wheel(false, -120), false);
  assert.equal(viewer.zoom, 'fit-width');
  assert.equal(wheel(true, -120), true);
  assert.equal(viewer.zoom, '100');
  assert.equal(wheel(true, 120), true);
  assert.equal(viewer.zoom, '75');
  viewer.setZoom('400');
  assert.equal(wheel(true, -120), true);
  assert.equal(viewer.zoom, '400');
  viewer.setZoom('25');
  assert.equal(wheel(true, 120), true);
  assert.equal(viewer.zoom, '25');
});

test('Reports a missing Codex login on all AI entry points and can retry after sign-in', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'paper-login-test-'));
  const stateFile = join(dataDir, 'login-mode');
  const executable = join(dataDir, 'codex-stub.js');
  const keys = ['PAPER_READER_CODEX', 'CODEX_API_KEY', 'OPENAI_API_KEY'];
  const saved = keys.map((key) => [key, process.env[key]]);
  let server;
  try {
    await writeFile(executable, String.raw`
      const { readFileSync, writeFileSync } = require('node:fs');
      const args = process.argv.slice(2);
      const mode = readFileSync('login-mode', 'utf8');
      if (args[0] === 'login') {
        console.error(mode === 'out' ? 'Not logged in' : 'Logged in using ChatGPT');
        process.exit(mode === 'out' ? 1 : 0);
      }
      if (args[0] === 'debug' && args[1] === 'models') {
        console.log(JSON.stringify({ models: [
          { slug: 'hidden', visibility: 'hide', priority: 0, context_window: 999 },
          { slug: 'second', visibility: 'list', priority: 2, context_window: 8000 },
          { slug: 'first', visibility: 'list', priority: 1, context_window: 4000 },
        ] }));
        process.exit(0);
      }
      if (mode === 'out') writeFileSync('unexpected-model-call', '');
      if (mode !== 'in') process.exit(1);
      const schema = JSON.parse(readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
      const prompt = readFileSync(0, 'utf8');
      const properties = schema.properties;
      let result = { text: 'Answer after sign-in.', sourceIds: ['p1b1'] };
      if (properties.sections) {
        const summary = { text: 'Summary with evidence.', kind: 'paper', sourceIds: ['p1b1'] };
        result = { title: 'Sign-in test', sections: [{ title: 'Example', summary, paragraphs: [] }] };
      } else if (properties.pages) {
        result = { pages: [{ page: 1, figures: [{ label: 'Figure 1', caption: '',
          bounds: { left: 110, top: 185, right: 520, bottom: 370 }, overview: 'Chart', interpretation: 'A comparison.',
          limitations: 'Synthetic figure.' }] }] };
      } else if (properties.entries) {
        result = { entries: JSON.parse(prompt.split('\n论文片段\n')[1]).map(({ id, text }) => ({ id, text })) };
      } else if (properties.mode) {
        result = { mode: 'document', text: '' };
      }
      if (args.includes('--json')) {
        if (args[args.indexOf('--model') + 1] !== 'first') process.exit(1);
        console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 120, cached_input_tokens: 30, output_tokens: 24 } }));
      }
      writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result));
    `);
    process.env.PAPER_READER_CODEX = executable;
    delete process.env.CODEX_API_KEY;
    delete process.env.OPENAI_API_KEY;
    await writeFile(stateFile, 'out');
    server = createReader({ dataDir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const get = async (path) => (await fetch(origin + path)).json();
    const post = (path, body) => fetch(origin + path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    async function waitUntilDone(load) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await load();
        if ((result.analysisStatus ?? result.status) !== 'generating') return result;
        await delay(25);
      }
      assert.fail('Timed out waiting for the test job');
    }
    const imported = await fetch(origin + '/api/papers', { method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-paper-name': 'login-test.pdf' },
      body: testPdf('This synthetic study compares two control groups.', [
        '0 .35 .55 rg 58 465 76 48 re f 150 465 76 71 re f',
        'BT /F1 14 Tf 45 438 Td (Figure 1. Comparison) Tj ET',
      ].join('\n')) });
    assert.equal(imported.status, 201);
    const path = '/api/papers/' + (await imported.json()).id;
    const failed = await waitUntilDone(async () => (await get('/api/library')).papers[0]);
    assert.equal(failed.analysisLoginRequired, true);
    assert.equal(failed.analysisError, codexLoginMessage);
    assert.equal((await get(path)).error, codexLoginMessage);
    assert.equal((await get(path + '/figures')).error, codexLoginMessage);
    assert.equal((await post(path + '/translation', {})).status, 202);
    const translation = await waitUntilDone(() => get(path + '/translation'));
    assert.equal(translation.error, codexLoginMessage);

    await writeFile(stateFile, 'in');
    assert.equal((await post(path + '/analysis', {})).status, 201);
    assert.equal((await get(path + '/figures')).status, 'ready');
    assert.equal((await post(path + '/translation', {})).status, 202);
    assert.equal((await waitUntilDone(() => get(path + '/translation'))).status, 'ready');
    await writeFile(stateFile, 'out');
    const question = { question: 'What do the groups illustrate?', requestId: randomUUID() };
    assert.equal((await (await post(path + '/chat', question)).json()).error, codexLoginMessage);
    await assert.rejects(readFile(join(dataDir, 'unexpected-model-call')), { code: 'ENOENT' });
    await writeFile(stateFile, 'in');
    assert.deepEqual(await get('/api/chat/context-window'), { contextWindowTokens: 4000 });
    const reply = await (await post(path + '/chat', question)).json();
    assert.equal(reply.chat[0].text, 'Answer after sign-in.');
    assert.deepEqual(reply.chat[0].usage, { calls: 2, reportedCalls: 2, inputTokens: 240, outputTokens: 48,
      contextWindowTokens: 4000 });
    assert.deepEqual((await get(path)).chat[0].usage, reply.chat[0].usage);
    await writeFile(stateFile, 'unreachable');
    const problem = await (await post(path + '/chat', { ...question, requestId: randomUUID() })).json();
    assert.match(problem.error, /Codex 调用失败/);
    assert.notEqual(problem.error, codexLoginMessage);
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Retry analyzes only unfinished figures on the same page and keeps completed archives', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'paper-figures-test-'));
  let initialImage;
  let figureRequests = 0;
  let translationRequests = 0;
  let multiQuotePrompt;
  const bars = { interpretation: 'Compare paired bars.', limitations: 'Synthetic example.' };
  const model = async (prompt, schema, _signal, images) => {
    if (schema.properties.mode) return { mode: 'selection', text: '' };
    if (schema.properties.entries) {
      ++translationRequests;
      assert.doesNotMatch(prompt, /Sample Reference Article/);
      assert.match(prompt, /Appendix A/);
      assert.equal(images, undefined);
      const input = JSON.parse(prompt.split('\n论文片段\n')[1]);
      const prefix = prompt.includes('翻译为 English') ? 'Translation: ' : '译文：';
      return { entries: input.map(({ id, text }) => ({ id, text: prefix + text })) };
    }
    if (schema.properties.text) {
      multiQuotePrompt = JSON.parse(prompt.split('\n选区及历史\n')[1].split('\nPDF 原文资料\n')[0]);
      return { text: 'The figure and translated text refer to the same paper.', sourceIds: ['p1b1'] };
    }
    if (schema.properties.sections) {
      const summary = { text: 'Example summary', kind: 'paper', sourceIds: ['p1b1'] };
      return {
        title: 'Example reading', bibliography: {
          title: 'System Test Paper', authors: 'Ari Example', publication: 'Fictional Journal',
          type: 'Journal article', year: '2021',
        }, sections: [{ title: 'Design', summary, paragraphs: [] }],
      };
    }
    ++figureRequests;
    assert.equal(images.length, 1);
    const jpeg = await readFile(images[0]);
    assert.deepEqual(jpeg.subarray(0, 3), Buffer.from([255, 216, 255]));
    if (schema.properties.figures) {
      assert.match(prompt, /Figure 2. Treatment/);
      assert.doesNotMatch(prompt, /Figure 1. Control/);
      assert.ok(jpeg.length < initialImage.length);
      const [target] = JSON.parse(prompt.split('\n待解析列表\n')[1]);
      assert.equal(target.label, 'Figure 2');
      return { figures: [{ id: target.id, bounds: { left: 75, top: 180, right: 480, bottom: 450 },
        overview: 'Visual result 2', ...bars }] };
    }
    assert.match(prompt, /Figure 1. Control/);
    assert.match(prompt, /Figure 2. Treatment/);
    initialImage = jpeg;
    return { pages: [{ page: 1, figures: [{ label: 'Figure 1', caption: '',
      bounds: { left: 90, top: 240, right: 450, bottom: 360 }, overview: 'Visual result 1', ...bars }] }] };
  };
  let server;
  async function start() {
    server = createReader({ dataDir, model });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  async function close() {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  }
  try {
    let origin = await start();
    const load = async (path) => (await fetch(origin + path)).json();
    const post = (path, data) => fetch(origin + path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const bytes = testPdf('A synthetic paper compares control and treatment on the same benchmark.', [
      '0 .35 .55 rg 58 465 76 48 re f 150 465 76 71 re f',
      'BT /F1 14 Tf 45 438 Td (Figure 1. Control) Tj ET',
      '0 .5 .22 rg 58 306 76 52 re f 150 306 76 77 re f',
      'BT /F1 14 Tf 45 279 Td (Figure 2. Treatment) Tj ET',
      'BT /F1 14 Tf 45 217 Td (References) Tj ET',
      'BT /F1 14 Tf 45 181 Td ([1] Sample Reference Article.) Tj ET',
      'BT /F1 14 Tf 45 92 Td (Appendix A. Additional methods.) Tj ET',
    ].join('\n'));
    const imported = await fetch(origin + '/api/papers', { method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-paper-name': 'test-source.pdf' }, body: bytes });
    assert.equal(imported.status, 201);
    const { id } = await imported.json();
    const path = '/api/papers/' + id;
    let paper;
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await fetch(origin + path);
      if (response.ok) { paper = await response.json(); break; }
      await delay(25);
    }
    assert.ok(paper?.version);
    assert.equal(paper.figures.status, 'failed');
    assert.equal((await load(path + '/translation')).status, 'missing');
    assert.equal(translationRequests, 0);
    const missingExport = await fetch(origin + path + '/markdown?content=translation');
    assert.equal(missingExport.status, 409);
    assert.equal((await missingExport.json()).error, '全文翻译尚未生成。');
    const combinedPath = path + '/markdown?content=analysis&content=figures&content=translation&notes=1';
    const incompleteBundle = await fetch(origin + combinedPath);
    assert.equal(incompleteBundle.status, 409);
    assert.deepEqual((await incompleteBundle.json()).missing, ['全文翻译尚未生成。']);
    assert.deepEqual(paper.figures.items.map(({ label }) => label), ['Figure 1', 'Figure 2']);
    const [completed, pending] = paper.figures.items;
    const figurePosition = { area: 'figures', paragraphId: figureParagraphId(completed.id, 'overview'),
      start: 0, end: 6, quote: completed.overview.slice(0, 6) };
    const figureNote = await post(path + '/annotations', { ...figurePosition, note: 'Figure note',
      highlightColor: 'rose', textStyle: { style: 'bold', enabled: true } });
    assert.equal(figureNote.status, 200);
    assert.equal(pending.needsReview, true);
    const thumbnailPath = path + '/figures/' + completed.id + '.jpg';
    const thumbnail = await fetch(origin + thumbnailPath);
    assert.equal(thumbnail.headers.get('content-type'), 'image/jpeg');
    const originalThumbnail = Buffer.from(await thumbnail.arrayBuffer());
    assert.deepEqual(originalThumbnail.subarray(0, 3), Buffer.from([255, 216, 255]));
    const library = await load('/api/library');
    assert.equal(library.papers[0].bibliography.title, 'System Test Paper');
    assert.equal(library.papers[0].bibliography.authors, 'Ari Example');
    const updated = await fetch(origin + path + '/metadata', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ publication: 'Edited Journal' }) });
    assert.equal(updated.status, 200);
    await close();
    origin = await start();
    const reopened = await load(path);
    assert.deepEqual(reopened.figures.items, paper.figures.items);
    assert.equal(reopened.bibliography.publication, 'Edited Journal');
    assert.equal(reopened.bibliography.year, '2021');
    const response = await fetch(origin + path + '/figures', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 202);
    let reviewed;
    for (let attempt = 0; attempt < 100; attempt++) {
      reviewed = await load(path + '/figures');
      if (reviewed.status !== 'generating') break;
      await delay(25);
    }
    assert.equal(reviewed?.status, 'ready');
    assert.deepEqual(reviewed.items[0], completed);
    assert.equal(reviewed.items[1].id, pending.id);
    assert.equal(reviewed.items[1].overview, 'Visual result 2');
    assert.equal(reviewed.items[1].thumbnail, true);
    assert.equal(figureRequests, 2);
    assert.deepEqual(Buffer.from(await (await fetch(origin + thumbnailPath)).arrayBuffer()), originalThumbnail);

    const figureExport = await fetch(origin + path + '/markdown?content=figures');
    assert.equal(figureExport.headers.get('content-type'), 'application/zip');
    const figureFiles = unpackZip(Buffer.from(await figureExport.arrayBuffer()));
    assert.match(figureFiles.get('test-source-图片解析.md').toString(), /Figure 1[\s\S]*Figure 2/);
    assert.doesNotMatch(figureFiles.get('test-source-图片解析.md').toString(), /Figure note/);
    const annotatedFigure = await fetch(origin + path + '/markdown?content=figures&notes=1&highlights=1&styles=1');
    const annotatedFigureText = unpackZip(Buffer.from(await annotatedFigure.arrayBuffer())).get('test-source-图片解析.md').toString();
    assert.match(annotatedFigureText, /## 笔记[\s\S]*Figure note[\s\S]*玫红色[\s\S]*加粗/);
    assert.deepEqual(figureFiles.get('images/' + completed.id + '.jpg'), originalThumbnail);
    const started = await fetch(origin + path + '/translation', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(started.status, 202);
    let translation;
    for (let attempt = 0; attempt < 100; attempt++) {
      translation = await load(path + '/translation');
      if (translation.status !== 'generating') break;
      await delay(25);
    }
    assert.equal(translation?.status, 'ready');
    assert.equal(translationRequests, 1);
    assert.equal(translation.pages[0].images.length, 2);
    const translationPosition = { area: 'translation', language: 'zh-CN', paragraphId: translationParagraphId(1, 0),
      start: 0, end: 10, quote: translation.pages[0].paragraphs[0].slice(0, 10) };
    const translationNote = await post(path + '/annotations', { ...translationPosition, note: 'Translation note',
      highlightColor: 'mint', textStyle: { style: 'italic', enabled: true } });
    assert.equal(translationNote.status, 200);
    assert.equal((await post(path + '/annotations', { ...translationPosition, language: 'en', note: 'wrong archive' })).status, 400);
    const summary = paper.version.sections[0].summary;
    const readingPosition = { area: 'reading', versionId: paper.version.id, paragraphId: summary.id,
      start: 0, end: 7, quote: summary.text.slice(0, 7) };
    const references = [readingPosition, figurePosition, translationPosition];
    const chatRequest = { question: 'How are these passages related?', references, requestId: randomUUID() };
    const chat = await (await post(path + '/chat', chatRequest)).json();
    const quotes = references.map(({ quote }) => quote);
    assert.deepEqual(chat.chat[0].quotes, quotes);
    assert.deepEqual(multiQuotePrompt.references.map(({ quote }) => quote), quotes);
    await close();
    origin = await start();
    const saved = await load(path);
    assert.deepEqual(saved.annotations.map(({ area, note }) => [area, note]),
      [['figures', 'Figure note'], ['translation', 'Translation note']]);
    assert.deepEqual(saved.chat[0].quotes, quotes);
    const translationExport = await fetch(origin + path + '/markdown?content=translation&notes=1&highlights=1&styles=1');
    assert.equal(translationExport.headers.get('content-type'), 'application/zip');
    const translationFiles = unpackZip(Buffer.from(await translationExport.arrayBuffer()));
    const text = translationFiles.get('test-source-全文翻译-zh-CN.md').toString();
    assert.match(text, /译文：A synthetic paper/);
    assert.match(text, /\n\[1\] Sample Reference Article\./);
    assert.match(text, /译文：Appendix A/);
    assert.match(text, /\(images\/page-1-1\.jpg\)/);
    assert.match(text, /## 笔记[\s\S]*Translation note[\s\S]*薄荷绿[\s\S]*斜体/);
    assert.doesNotMatch(text, /Figure note/);
    assert.deepEqual(translationFiles.get('images/page-1-1.jpg').subarray(0, 3), Buffer.from([255, 216, 255]));
    const combinedExport = await fetch(origin + combinedPath);
    assert.equal(combinedExport.headers.get('content-type'), 'application/zip');
    const combined = unpackZip(Buffer.from(await combinedExport.arrayBuffer()));
    assert.match(combined.get('全文解析/test-source-全文解析.md').toString(), /Example summary/);
    assert.match(combined.get('图片解析/test-source-图片解析.md').toString(), /## 笔记[\s\S]*Figure note/);
    assert.match(combined.get('全文翻译/test-source-全文翻译-zh-CN.md').toString(), /## 笔记[\s\S]*Translation note/);
    assert.deepEqual(combined.get('图片解析/images/' + completed.id + '.jpg'), originalThumbnail);
    assert.deepEqual(combined.get('全文翻译/images/page-1-1.jpg'), translationFiles.get('images/page-1-1.jpg'));
    assert.equal((await fetch(origin + path + '/markdown?content=translation&lang=en')).status, 409);
    assert.equal((await post(path + '/translation?lang=en', {})).status, 202);
    for (let attempt = 0; attempt < 100; attempt++) {
      translation = await load(path + '/translation?lang=en');
      if (translation.status !== 'generating') break;
      await delay(25);
    }
    assert.equal(translation.status, 'ready');
    assert.match(translation.pages[0].paragraphs[0], /^Translation:/);
    const englishExport = await fetch(origin + path + '/markdown?content=translation&lang=en&notes=1');
    const englishFiles = unpackZip(Buffer.from(await englishExport.arrayBuffer()));
    assert.doesNotMatch(englishFiles.get('test-source-全文翻译-en.md').toString(), /Translation note/);
  } finally {
    await close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('Library folders, PDF evidence, durable notes and chat, versioned Markdown export', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'paper-reader-test-'));
  const summary = { text: '这是可查阅原文的总结。', kind: 'paper', sourceIds: ['p1b1', 'invented'] };
  const initialAnalysis = Promise.withResolvers();
  const analysisPrompts = [];
  const paperQuestions = [];
  let secondPaperRuns = 0;
  let calls = 0;
  const model = async (prompt, schema) => {
    if (schema.properties.mode) return { mode: 'document', text: '' };
    if (schema.properties.sections) {
      analysisPrompts.push(prompt);
      if (prompt.includes('A second paper') && ++secondPaperRuns === 1) throw new Error('解析生成失败，请重试。');
      await initialAnalysis.promise;
      return { title: '例文', sections: [{ title: '研究问题', summary,
        paragraphs: [{ ...summary, text: '正文解析中的具体证据。' }] }] };
    }
    assert.match(prompt, /Read the original evidence/);
    const context = JSON.parse(prompt.split('\n选区及历史\n')[1].split('\nPDF 原文资料\n')[0]);
    if (context.references) {
      paperQuestions.push(context);
      return { text: '这是文献侧栏的回复。', sourceIds: ['p1b1', 'invented'] };
    }
    if (++calls === 2) assert.match(prompt, /证据在哪里/);
    return { text: '证据在 PDF 第一页。', sourceIds: ['p1b1', 'invented'] };
  };
  let server;
  async function listen() {
    server = createReader({ dataDir, model });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  async function close() {
    if (!server?.listening) return;
    const finished = once(server, 'close');
    server.close();
    await finished;
  }

  try {
    let origin = await listen();
    const markdownAsset = await fetch(origin + '/markdown-it.mjs');
    assert.equal(markdownAsset.status, 200);
    assert.match(markdownAsset.headers.get('content-type'), /^text\/javascript/);
    assert.match(await markdownAsset.text(), /export\s*\{/);
    const load = async (url) => (await fetch(origin + url)).json();
    const postJson = (url, value) => fetch(origin + url, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    const addPdf = (filename, contents, folder = '') => fetch(origin + '/api/papers' + folder, { method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-paper-name': filename }, body: testPdf(contents) });
    async function waitForStatus(id, status) {
      let paper;
      for (let attempt = 0; attempt < 80; attempt++) {
        const library = await load('/api/library');
        paper = library.papers.find((item) => item.id === id);
        if (paper && paper.analysisStatus === status) return paper;
        await delay(20);
      }
      assert.fail('Expected status ' + status + ', last paper: ' + JSON.stringify(paper));
    }
    const promptPath = '/api/settings/analysis-prompt';
    const defaults = await load(promptPath);
    assert.equal(defaults.prompt, defaults.defaultPrompt);
    assert.equal(defaults.showSources, true);
    assert.equal(defaults.citationPrompt, '每条需要证据的内容尽量附 1–3 个出处。');
    assert.ok(!defaults.prompt.includes(defaults.citationPrompt));
    assert.equal((await postJson(promptPath, { prompt: '  ' })).status, 400);
    const saved = await (await postJson(promptPath, { prompt: '关注原文中的验证方法。' + defaults.citationPrompt })).json();
    assert.equal(saved.prompt, '关注原文中的验证方法。');
    assert.equal(saved.showSources, true);
    const imported = await addPdf('fixture.pdf');
    assert.equal(imported.status, 201);
    const { id, url, analysisStatus } = await imported.json();
    assert.equal(new URL(url).searchParams.get('paper'), id);
    assert.equal(analysisStatus, 'generating');
    const path = '/api/papers/' + id;
    const post = (suffix, value) => postJson(path + suffix, value);
    const folderRoute = '/api/library/folders';
    const machine = await (await postJson(folderRoute, { name: '机器学习', parentId: null })).json();
    const deep = await (await postJson(folderRoute, { name: '深度学习', parentId: machine.id })).json();
    assert.equal((await postJson(folderRoute, { name: '机器学习', parentId: null })).status, 409);
    assert.equal((await postJson(folderRoute + '/' + machine.id, { name: '机器学习', parentId: deep.id })).status, 409);
    const renamed = await (await postJson(folderRoute + '/' + deep.id,
      { name: '模型架构' })).json();
    assert.equal(renamed.name, '模型架构');
    assert.equal(renamed.parentId, machine.id);
    const toRoot = await (await postJson(folderRoute + '/' + deep.id, { parentId: null })).json();
    assert.equal(toRoot.name, '模型架构');
    assert.equal(toRoot.parentId, null);
    const movedBack = await (await postJson(folderRoute + '/' + deep.id, { parentId: machine.id })).json();
    assert.deepEqual(movedBack, renamed);
    const addedInFolder = await addPdf('second.pdf', 'A second paper to verify placement on import.', '?folder=' + machine.id);
    assert.equal(addedInFolder.status, 201);
    const { id: secondId, folderId } = await addedInFolder.json();
    assert.equal(folderId, machine.id);
    assert.equal((await waitForStatus(secondId, 'failed')).ready, false);
    assert.equal((await fetch(origin + '/api/papers/' + secondId)).status, 409);
    const duplicate = await addPdf('fixture.pdf', undefined, '?folder=' + deep.id);
    assert.equal((await duplicate.json()).folderId, null);
    assert.match(analysisPrompts[0], /关注原文中的验证方法/);
    assert.equal(analysisPrompts[0].split(defaults.citationPrompt).length, 2);
    assert.equal(analysisPrompts.filter((prompt) => prompt.includes('Read the original evidence')).length, 1);
    assert.equal((await waitForStatus(id, 'generating')).ready, false);
    const blocked = await fetch(origin + path);
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /正在生成解析/);
    assert.equal((await post('/location', { folderId: randomUUID() })).status, 404);
    assert.equal((await postJson(promptPath, { prompt: '强化实验局限。' })).status, 200);
    initialAnalysis.resolve();
    assert.equal((await waitForStatus(id, undefined)).ready, true);
    const readyDuplicate = await addPdf('fixture.pdf');
    assert.equal((await readyDuplicate.json()).ready, true);
    assert.equal(analysisPrompts.filter((prompt) => prompt.includes('Read the original evidence')).length, 1);
    const analysis = await load(path);
    const { version } = analysis;
    assert.equal(analysis.pages, 1);
    assert.deepEqual(version.sections[0].summary.sourceIds, ['p1b1']);
    assert.match(analysis.sources.p1b1.text, /original evidence/);
    assert.ok(analysis.sources.p1b1.rects[0].every((number) => number >= 0 && number <= 1));
    const position = { versionId: version.id, paragraphId: version.sections[0].summary.id, start: 0, end: 6 };
    assert.equal((await post('/annotations', { ...position, end: 200, note: 'invalid' })).status, 400);
    const { entry } = await (await post('/annotations', { ...position, note: '需要核对这处', highlight: true })).json();
    assert.equal(highlightColor({ highlight: true }), 'yellow');
    assert.equal(entry.highlightColor, 'yellow');
    assert.equal((await post('/annotations', { ...position, anchorId: entry.id, highlightColor: 'invalid' })).status, 400);
    const { entry: recolored } = await (await post('/annotations', { ...position, anchorId: entry.id, highlightColor: 'blue' })).json();
    assert.equal(recolored.highlightColor, 'blue');
    assert.equal(Object.keys(highlightColors).length, 11);
    assert.equal((await post('/annotations', { ...position, anchorId: entry.id,
      textStyle: { style: 'unknown', enabled: true } })).status, 400);
    const applyStyle = async (style, enabled) => (await (await post('/annotations', {
      ...position, anchorId: entry.id, textStyle: { style, enabled },
    })).json()).entry;
    for (const style of ['bold', 'italic', 'strike', 'underline', 'wavy']) {
      const styled = await applyStyle(style, true);
      assert.ok(annotationStyles(styled).includes(style));
      assert.equal(styled.note, '需要核对这处');
      assert.equal(styled.highlightColor, 'blue');
    }
    assert.deepEqual(annotationStyles(await applyStyle('italic', false)), ['bold', 'strike', 'underline', 'wavy']);
    const { entry: mint } = await (await post('/annotations', { ...position, anchorId: entry.id, highlightColor: 'mint' })).json();
    assert.equal(highlightColor(mint), 'mint');
    assert.deepEqual(annotationStyles(mint), ['bold', 'strike', 'underline', 'wavy']);
    const question = { ...position, anchorId: entry.id, question: '证据在哪里？', requestId: randomUUID() };
    assert.equal((await post('/ask', question)).status, 200);
    assert.equal((await post('/ask', question)).status, 200);
    assert.equal(calls, 1);
    assert.equal((await (await post('/location', { folderId: deep.id })).json()).folderId, deep.id);
    assert.equal((await post('/removal', { removed: true })).status, 200);
    assert.equal((await fetch(origin + path)).status, 404);
    const folderRemoval = folderRoute + '/' + machine.id + '/removal';
    assert.equal((await postJson(folderRemoval, { removed: true })).status, 200);

    await close();
    origin = await listen();
    assert.equal((await load(promptPath)).prompt, '强化实验局限。');
    const hidden = await (await fetch(origin + '/api/library')).json();
    assert.deepEqual(hidden.folders, []);
    assert.deepEqual(hidden.papers, []);
    assert.deepEqual(hidden.trash.map(({ id, kind }) => ({ id, kind })), [{ id: machine.id, kind: 'folder' }]);
    assert.equal((await post('/removal', { removed: false })).status, 409);
    assert.equal((await postJson(folderRemoval, { removed: false })).status, 200);
    const restoredTree = await (await fetch(origin + '/api/library')).json();
    assert.equal(restoredTree.papers.find((paper) => paper.id === secondId).analysisStatus, 'failed');
    assert.equal((await postJson('/api/papers/' + secondId + '/analysis', { background: true })).status, 202);
    assert.equal((await waitForStatus(secondId, undefined)).ready, true);
    assert.match(analysisPrompts.at(-1), /强化实验局限/);
    assert.deepEqual(restoredTree.trash.map(({ id, kind }) => ({ id, kind })), [{ id, kind: 'paper' }]);
    assert.equal((await post('/removal', { removed: false })).status, 200);
    const library = await (await fetch(origin + '/api/library')).json();
    assert.deepEqual(library.folders.find((folder) => folder.id === deep.id), renamed);
    assert.equal(library.papers.find((paper) => paper.id === id).folderId, deep.id);
    const restored = await (await fetch(origin + path)).json();
    assert.equal(restored.folderId, deep.id);
    assert.equal(restored.annotations[0].note, '需要核对这处');
    assert.equal(restored.annotations[0].highlightColor, 'mint');
    assert.deepEqual(annotationStyles(restored.annotations[0]), ['bold', 'strike', 'underline', 'wavy']);
    assert.equal(restored.annotations[0].messages[0].text, '证据在 PDF 第一页。');
    assert.deepEqual(restored.annotations[0].messages[0].sourceIds, ['p1b1']);
    assert.equal((await post('/ask', { ...question, question: '可以再解释吗？', requestId: randomUUID() })).status, 200);
    assert.equal(calls, 2);
    const { entry: edited } = await (await post('/annotations', { ...position, anchorId: entry.id, note: '复核完毕' })).json();
    assert.equal(edited.note, '复核完毕');
    assert.equal(edited.messages.length, 2);
    const exported = await (await fetch(origin + path + '/markdown?notes=1&chat=1&highlights=1&styles=1')).text();
    assert.match(exported, /## 笔记[\s\S]*复核完毕/);
    assert.match(exported, /## 高亮/);
    assert.match(exported, /\*\*颜色\*\*　薄荷绿/);
    assert.match(exported, /## 文字样式[\s\S]*加粗、删除线、下划线、波浪线/);
    assert.match(exported, /## 问答[\s\S]*证据在哪里/);
    assert.match(exported, /\[\^1\]: PDF 第 1 页/);
    const outline = await (await fetch(origin + path + '/markdown?outline=1')).text();
    assert.doesNotMatch(outline, /复核完毕|正文解析中的具体证据/);
    const { entry: cleared } = await (await post('/annotations', { ...position, anchorId: entry.id, highlightColor: null })).json();
    assert.equal(highlightColor(cleared), null);
    assert.equal(cleared.note, '复核完毕');
    assert.equal(cleared.messages.length, 2);

    const regenerated = await (await post('/analysis', {})).json();
    assert.equal(regenerated.versions.length, 2);
    assert.match(analysisPrompts.at(-1), /强化实验局限/);
    assert.deepEqual(regenerated.annotations, []);
    const prior = await (await fetch(origin + path + '?version=' + version.id)).json();
    assert.equal(prior.annotations[0].note, '复核完毕');
    assert.equal(prior.chat.length, 2);
    assert.equal(regenerated.chat.length, 2);
    const reference = { ...position, quote: '客户端伪造的引用' };
    const chatRequest = { question: '这段话怎样理解？', reference, requestId: randomUUID() };
    assert.equal((await post('/chat', { ...chatRequest, reference: { ...reference, end: 200 } })).status, 400);
    const reply = await (await post('/chat', chatRequest)).json();
    assert.equal(reply.chat.length, 3);
    assert.equal(reply.chat.at(-1).quote, version.sections[0].summary.text.slice(0, 6));
    assert.equal(paperQuestions[0].history[0].question, '证据在哪里？');
    assert.equal(paperQuestions[0].quote, reply.chat.at(-1).quote);
    assert.deepEqual(reply.chat.at(-1).sourceIds, ['p1b1']);
    assert.ok(reply.sources.p1b1);
    assert.equal((await (await post('/chat', chatRequest)).json()).chat.length, 3);
    assert.equal(paperQuestions.length, 1);
    assert.equal((await load('/api/papers/' + secondId)).chat.length, 0);
    await close();
    origin = await listen();
    assert.equal((await load(path)).chat.length, 3);
    const followup = await (await post('/chat', { question: '展开一点？', requestId: randomUUID() })).json();
    assert.equal(followup.chat.length, 4);
    assert.equal(paperQuestions[1].history.at(-1).question, '这段话怎样理解？');
    assert.equal(Object.hasOwn(paperQuestions[1], 'quote'), false);
    const chatExport = await (await fetch(origin + path + '/markdown?chat=1')).text();
    assert.match(chatExport, /## 问答[\s\S]*这段话怎样理解？[\s\S]*展开一点？/);

    assert.equal((await postJson(promptPath, { prompt: '专注于主要实验。', showSources: 'false' })).status, 400);
    const disabled = await (await postJson(promptPath, { prompt: '专注于主要实验。', showSources: false })).json();
    assert.equal(disabled.showSources, false);
    const promptOnly = await (await postJson(promptPath, { prompt: '突出实验设计。' })).json();
    assert.equal(promptOnly.showSources, false);
    const withoutSources = await (await post('/analysis', {})).json();
    assert.match(analysisPrompts.at(-1), /突出实验设计/);
    assert.ok(!analysisPrompts.at(-1).includes(defaults.citationPrompt));
    assert.deepEqual(withoutSources.version.sections[0].summary.sourceIds, []);
    assert.deepEqual((await load(path + '?version=' + version.id)).version.sections[0].summary.sourceIds, ['p1b1']);
    await close();
    origin = await listen();
    assert.equal((await load(promptPath)).showSources, false);
    await postJson(promptPath, { prompt: '突出实验设计。', showSources: true });
    const withSources = await (await post('/analysis', {})).json();
    assert.ok(analysisPrompts.at(-1).includes(defaults.citationPrompt));
    assert.deepEqual(withSources.version.sections[0].summary.sourceIds, ['p1b1']);
  } finally {
    initialAnalysis.resolve();
    await close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
