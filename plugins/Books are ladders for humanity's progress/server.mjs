import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectPdf, pdfRoot } from './pdf.mjs';
import {
  analysisCitationPrompt, answerPaper, answerSelection, chatContextWindow, codexLoginMessage, codexLoginRequired, defaultAnalysisPrompt,
  findParagraph, generateReading, paperChat, runCodex,
} from './reading.mjs';
import { annotationMarkdown, figureMarkdown, markdown, zipArchive } from './export.mjs';
import { annotationArea, annotationAreas, figureFields, maxChatQuoteLength, maxChatQuotes, sameScope } from './web/annotations.mjs';
import { annotationStyles, highlightColor, highlightColors, textStyles } from './web/highlights.mjs';
import { bibliography, cleanBibliography } from './bibliography.mjs';
import { reviewFigures } from './figures.mjs';
import { translatePaper, translationLanguages } from './translation.mjs';

const appRoot = dirname(fileURLToPath(import.meta.url));
const markdownBrowser = fileURLToPath(import.meta.resolve('markdown-it/browser'));
const runtime = resolve(process.env.PAPER_READER_DATA ?? join(appRoot, '..', '..', '.paper-reader'));
const paperId = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9-]{36}$/;
const generatingMessage = '这篇文献正在生成解析，完成后即可打开。';
const interruptedMessage = '本地阅读服务已重启，请重试生成解析。';
const failedMessage = '解析生成失败，请重试。';
const promptLimit = 8000;
const exportLabels = { analysis: annotationAreas.reading, figures: annotationAreas.figures, translation: annotationAreas.translation };

function editablePrompt(prompt) {
  return prompt.replaceAll(analysisCitationPrompt, '').trim();
}

function analysisSettings(stored) {
  const custom = typeof stored?.prompt === 'string' ? editablePrompt(stored.prompt) : '';
  return { prompt: custom || defaultAnalysisPrompt, defaultPrompt: defaultAnalysisPrompt, limit: promptLimit,
    showSources: stored?.showSources !== false, citationPrompt: analysisCitationPrompt };
}
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function body(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, '文件或请求超过大小限制。');
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      request.resume();
      throw new HttpError(413, '文件或请求超过大小限制。');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function input(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new HttpError(415, '请求必须使用 JSON。');
  }
  const bytes = await body(request, 96_000);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new HttpError(400, '无法读取请求数据。');
  }
}

function json(response, payload, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function writeJson(destination, value) {
  const temp = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(value), 'utf8');
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, destination);
        break;
      } catch (error) {
        // On Windows a read handle can briefly prevent replacement.
        if (process.platform !== 'win32' || attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}

function activeFolderIds(folders) {
  const children = new Map();
  for (const { id, parentId, deletedAt } of folders) {
    if (deletedAt) continue;
    const siblings = children.get(parentId) ?? [];
    siblings.push(id);
    children.set(parentId, siblings);
  }
  const active = new Set([null]);
  for (const id of active) {
    for (const child of children.get(id) ?? []) active.add(child);
  }
  return active;
}

function folderIdIn(active, id) {
  if (active.has(id)) return id;
  throw new HttpError(404, '没有找到这个文件夹。');
}

function checkFolderName(folders, id, parentId, name) {
  if (folders.some((folder) => !folder.deletedAt && folder.id !== id &&
      folder.parentId === parentId && folder.name.toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, '这个位置已有同名文件夹。');
  }
}

function setDeletedAt(item, values) {
  if (typeof values?.removed !== 'boolean') throw new HttpError(400, '无法读取请求数据。');
  if (values.removed === Boolean(item.deletedAt)) return false;
  if (values.removed) item.deletedAt = new Date().toISOString();
  else delete item.deletedAt;
  return true;
}

export function createReader({ dataDir = runtime, model } = {}) {
  const writes = new Map();
  const jobs = new Map();
  const figureJobs = new Map();
  const translationJobs = new Map();
  const complete = model ?? ((prompt, schema, signal, images, onUsage) =>
    runCodex(prompt, schema, { cwd: dataDir, signal, images, onUsage }));
  const root = join(dataDir, 'papers');
  const folderFile = join(dataDir, 'folders.json');
  const promptFile = join(dataDir, 'analysis-prompt.json');
  const readStored = (id) => readFile(join(root, id + '.json'), 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') throw new HttpError(404, '没有找到这篇论文。');
    throw error;
  });

  async function serialized(key, operation) {
    const previous = writes.get(key) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(operation);
    writes.set(key, result);
    try {
      return await result;
    } finally {
      if (writes.get(key) === result) writes.delete(key);
    }
  }

  const save = (paper) => writeJson(join(root, paper.id + '.json'), paper);
  const readFolders = () => readFile(folderFile, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

  async function readPrompt() {
    const stored = await readFile(promptFile, 'utf8').then(JSON.parse).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return analysisSettings(stored);
  }

  async function savePrompt({ prompt, showSources } = {}) {
    if (typeof prompt !== 'string' || !editablePrompt(prompt) || prompt.length > promptLimit) {
      throw new HttpError(400, '请输入 1 到 8000 字符的提示词。');
    }
    if (showSources !== undefined && typeof showSources !== 'boolean') {
      throw new HttpError(400, '无法读取请求数据。');
    }
    return serialized('analysis-prompt', async () => {
      const previous = await readPrompt();
      const settings = { prompt: editablePrompt(prompt), showSources: showSources ?? previous.showSources };
      await mkdir(dataDir, { recursive: true });
      await writeJson(promptFile, settings);
      return analysisSettings(settings);
    });
  }

  function analysisStatus(paper) {
    if (jobs.has(paper.id)) return 'generating';
    if (paper.analysis) return 'failed';
  }

  function analysisError(paper) {
    if (paper.analysis.errorCode === codexLoginRequired) return codexLoginMessage;
    return paper.analysis.failed ? failedMessage : interruptedMessage;
  }

  function paperSummary(paper) {
    const { id, name, pages, createdAt, versions, folderId = null, deletedAt } = paper;
    const status = analysisStatus(paper);
    return { id, name, pages, createdAt, folderId, deletedAt, bibliography: bibliography(paper),
      ready: versions.length > 0, analysisStatus: status,
      analysisError: status === 'failed' ? analysisError(paper) : undefined,
      analysisLoginRequired: status === 'failed' && paper.analysis.errorCode === codexLoginRequired };
  }

  async function saveBibliography(id, values) {
    return serialized(id, async () => {
      const paper = await read(id);
      const cleaned = cleanBibliography(values, true);
      if (typeof values?.year === 'string' && !Object.hasOwn(cleaned, 'year')) {
        throw new HttpError(400, '请输入四位年份。');
      }
      paper.metadataOverrides = { ...paper.metadataOverrides, ...cleaned };
      await save(paper);
      return bibliography(paper);
    });
  }

  async function read(id) {
    const paper = await readStored(id);
    if (paper.deletedAt || (paper.folderId && !activeFolderIds(await readFolders()).has(paper.folderId))) {
      throw new HttpError(404, '这篇文献已移至最近删除。');
    }
    return paper;
  }

  async function readAnalysis(id) {
    const paper = await read(id);
    if (jobs.has(id)) throw new HttpError(409, generatingMessage);
    if (!paper.versions.length && paper.analysis) throw new HttpError(409, analysisError(paper));
    return paper;
  }

  async function listPapers() {
    const names = await readdir(root).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const list = await Promise.all(names.filter((name) => paperId.test(name.slice(0, -5)) && name.endsWith('.json'))
      .map((name) => readStored(name.slice(0, -5)).then(paperSummary)));
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function catalog() {
    const [folders, papers] = await Promise.all([readFolders(), listPapers()]);
    const active = activeFolderIds(folders);
    const trash = [
      ...folders.filter((item) => item.deletedAt && active.has(item.parentId)).map((item) => ({ ...item, kind: 'folder' })),
      ...papers.filter((item) => item.deletedAt && active.has(item.folderId)).map((item) => ({ ...item, kind: 'paper' })),
    ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    return { folders: folders.filter(({ id }) => active.has(id)),
      papers: papers.filter((item) => !item.deletedAt && active.has(item.folderId)), trash };
  }

  async function saveFolder(id, values) {
    return serialized('folders', async () => {
      const folders = await readFolders();
      const active = activeFolderIds(folders);
      const existing = id ? folders.find((folder) => folder.id === id) : null;
      if (id) folderIdIn(active, id);
      const { name: requestedName = existing?.name, parentId: requestedParent = existing?.parentId } = values ?? {};
      const name = typeof requestedName === 'string' ? requestedName.normalize('NFC').trim() : '';
      if (!name || name.length > 80) throw new HttpError(400, '请输入 1 到 80 字符的文件夹名称。');
      const parentId = folderIdIn(active, requestedParent);
      const byId = new Map(folders.map((folder) => [folder.id, folder]));
      for (let ancestor = parentId; ancestor; ancestor = byId.get(ancestor).parentId) {
        if (ancestor === id) throw new HttpError(409, '无法放到该文件夹自身或其子文件夹中。');
      }
      checkFolderName(folders, id, parentId, name);
      const folder = existing ?? { id: randomUUID() };
      Object.assign(folder, { name, parentId });
      if (!existing) folders.push(folder);
      await mkdir(dataDir, { recursive: true });
      await writeJson(folderFile, folders);
      return folder;
    });
  }

  async function changeFolderRemoval(id, values) {
    return serialized('folders', async () => {
      const folders = await readFolders();
      const folder = folders.find((item) => item.id === id);
      if (!folder) throw new HttpError(404, '没有找到这个文件夹。');
      if (!activeFolderIds(folders).has(folder.parentId)) throw new HttpError(409, '请先恢复上级文件夹。');
      if (values?.removed === false && folder.deletedAt) checkFolderName(folders, id, folder.parentId, folder.name);
      if (setDeletedAt(folder, values)) await writeJson(folderFile, folders);
      return { id, removed: Boolean(folder.deletedAt) };
    });
  }

  async function changePaperRemoval(id, values) {
    return serialized(id, async () => {
      const paper = await readStored(id);
      if (paper.folderId && !activeFolderIds(await readFolders()).has(paper.folderId)) {
        throw new HttpError(409, '请先恢复上级文件夹。');
      }
      if (setDeletedAt(paper, values)) await save(paper);
      return { id, removed: Boolean(paper.deletedAt) };
    });
  }

  async function movePaper(id, values) {
    return serialized(id, async () => {
      const folderId = folderIdIn(activeFolderIds(await readFolders()), values?.folderId);
      const paper = await read(id);
      if ((paper.folderId ?? null) !== folderId) {
        paper.folderId = folderId;
        await save(paper);
      }
      return { id, folderId };
    });
  }

  function display(paper, versionId) {
    const version = versionId ? paper.versions.find(({ id }) => id === versionId) : paper.versions.at(-1);
    if (versionId && !version) throw new HttpError(404, '没有找到这版解析。');
    const annotations = paper.annotations.filter((item) =>
      annotationArea(item) !== 'reading' || item.versionId === version?.id);
    const chat = paperChat(paper);
    const ids = new Set(chat.flatMap(({ sourceIds }) => sourceIds));
    for (const section of version?.sections ?? []) {
      for (const paragraph of [section.summary, ...section.paragraphs]) {
        for (const id of paragraph.sourceIds) ids.add(id);
      }
    }
    return { id: paper.id, name: paper.name, pages: paper.pages, folderId: paper.folderId ?? null,
      bibliography: bibliography(paper), figures: figureView(paper), version, annotations, chat,
      versions: paper.versions.map(({ id, createdAt }) => ({ id, createdAt })),
      sources: Object.fromEntries(paper.blocks.filter(({ id }) => ids.has(id)).map((block) => [block.id, block])) };
  }

  async function locate(paper, request) {
    const { paragraphId, start, end, quote } = request ?? {};
    const area = annotationArea(request ?? {});
    let paragraph;
    if (area === 'reading') {
      const version = paper.versions.find(({ id }) => id === request?.versionId);
      paragraph = findParagraph(version, paragraphId);
    } else if (area === 'figures') {
      const match = /^([a-f0-9-]{36})-(\w+)$/.exec(paragraphId);
      if (match) {
        const [, id, field] = match;
        const figure = paper.figures?.items.find((item) => item.id === id);
        if (figure && (field === 'label' || field === 'caption' || Object.hasOwn(figureFields, field))) {
          const pageBlocks = paper.blocks.filter(({ page }) => page === figure.page);
          const caption = figure.caption && pageBlocks.find(({ text }) => text.includes(figure.caption));
          const sourceIds = caption ? [caption.id] : pageBlocks.slice(0, 3).map(({ id }) => id);
          paragraph = { id: paragraphId, text: figure[field], sourceIds };
        }
      }
    } else if (area === 'translation') {
      const language = translationLanguage(request.language);
      const match = /^translation-(\d+)-(\d+)$/.exec(paragraphId);
      if (match) {
        const [, page, index] = match.map(Number);
        const archive = await translationState(translationDirectory(paper.id, language));
        if (archive?.ready) {
          const block = paper.blocks.filter((block) => block.page === page)[index];
          const text = archive.pages[page - 1]?.paragraphs[index];
          paragraph = { id: paragraphId, text, sourceIds: block ? [block.id] : [] };
        }
      }
    }
    if (typeof paragraph?.text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 ||
        end > paragraph.text.length || end <= start || !paragraph.text.slice(start, end).trim() ||
        (quote !== undefined && quote !== paragraph.text.slice(start, end))) {
      throw new HttpError(400, '选区已变化，请重新选中文字。');
    }
    return { paragraph, start, end };
  }

  function getAnchor(paper, request, position) {
    return paper.annotations.find((entry) => sameScope(entry, request) &&
      entry.paragraphId === request.paragraphId && (request.anchorId
        ? entry.id === request.anchorId
        : entry.start === position.start && entry.end === position.end));
  }

  function newAnchor(request, { paragraph, start, end }) {
    const area = annotationArea(request);
    return { id: randomUUID(), area, versionId: area === 'reading' ? request.versionId : undefined,
      language: area === 'translation' ? request.language : undefined, paragraphId: paragraph.id,
      start, end, quote: paragraph.text.slice(start, end), highlight: false, note: '', messages: [] };
  }

  async function importPdf(request, destination) {
    if (request.headers['content-type']?.split(';')[0] !== 'application/pdf') {
      throw new HttpError(415, '请选择 PDF 文件。');
    }
    const bytes = await body(request, 50 * 1024 * 1024);
    if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new HttpError(400, '选择的文件不是有效的 PDF。');
    const id = createHash('sha256').update(bytes).digest('hex');
    const rawName = request.headers['x-paper-name'] || '论文.pdf';
    let name;
    try {
      name = basename(decodeURIComponent(rawName).replaceAll('\\', '/')).slice(0, 180) || '论文.pdf';
    } catch {
      throw new HttpError(400, '无法读取 PDF 文件名。');
    }
    await serialized(id, async () => {
      const active = activeFolderIds(await readFolders());
      const folderId = folderIdIn(active, destination);
      await mkdir(root, { recursive: true });
      const existing = await readStored(id).catch((error) => {
        if (error.status !== 404) throw error;
      });
      if (!existing) {
        let extracted;
        try {
          extracted = await inspectPdf(bytes);
        } catch (error) {
          const supported = /[\u4e00-\u9fff]/.test(error.message);
          throw new HttpError(422, supported ? error.message : '无法读取 PDF。请确认文件可打开且未加密。');
        }
        await writeFile(join(root, id + '.pdf'), bytes);
        await save({ id, name, ...extracted, folderId, createdAt: new Date().toISOString(), versions: [], annotations: [] });
      } else if (existing.deletedAt || !active.has(existing.folderId ?? null)) {
        delete existing.deletedAt;
        existing.folderId = folderId;
        await save(existing);
      }
    });
    const { paper } = await startAnalysis(id, true);
    return { ...paperSummary(paper), url: 'http://' + request.headers.host + '/?paper=' + id };
  }

  async function startAnalysis(id, onlyIfMissing = false) {
    return serialized(id, async () => {
      const paper = await read(id);
      const active = jobs.get(id);
      if (active || (onlyIfMissing && paper.versions.length)) return { paper, completion: active };
      const settings = await readPrompt();
      paper.analysis = {};
      await save(paper);
      const completion = finishAnalysis(paper, settings).finally(() => jobs.delete(id));
      jobs.set(id, completion);
      // Imports and background retries return while the model is still working.
      completion.catch(() => {});
      return { paper, completion };
    });
  }

  async function finishAnalysis(paper, { prompt, showSources }) {
    const { id } = paper;
    try {
      const [reading, figures] = await Promise.allSettled([
        generateReading(paper, complete, prompt, showSources), startFigures(paper, prompt),
      ]);
      if (reading.status === 'rejected') throw reading.reason;
      if (figures.status === 'rejected') throw figures.reason;
      const version = reading.value;
      return await serialized(id, async () => {
        const current = await readStored(id);
        current.generatedBibliography = { ...current.generatedBibliography, ...version.bibliography };
        current.versions.push(version);
        delete current.analysis;
        await save(current);
        return display(current);
      });
    } catch (error) {
      await serialized(id, async () => {
        const current = await readStored(id);
        current.analysis = { failed: true, errorCode: error.code === codexLoginRequired ? error.code : undefined };
        await save(current);
      });
      throw error;
    }
  }

  function figureDirectory(id) {
    return join(root, id + '-figures');
  }

  function figureView(paper) {
    const figures = paper.figures;
    const status = figureJobs.has(paper.id) ? 'generating' : !figures ? 'missing' :
      figures.scanFailed || figures.failedPages.length ? 'failed' : 'ready';
    return { items: figures?.items ?? [], failedPages: figures?.failedPages ?? [], status,
      error: status === 'failed' && figures.errorCode === codexLoginRequired ? codexLoginMessage : undefined };
  }

  function startFigures(paper, prompt) {
    const { id } = paper;
    const active = figureJobs.get(id);
    if (active) return active;
    if (figureView(paper).status === 'ready') return Promise.resolve();
    const job = finishFigures(paper, prompt).finally(() => figureJobs.delete(id));
    figureJobs.set(id, job);
    job.catch(() => {});
    return job;
  }

  async function finishFigures(paper, prompt) {
    const { id } = paper;
    let loginError;
    async function analyze(...args) {
      if (loginError) throw loginError;
      try {
        return await complete(...args);
      } catch (error) {
        if (error.code === codexLoginRequired) loginError = error;
        throw error;
      }
    }
    let result;
    try {
      const bytes = await readFile(join(root, id + '.pdf'));
      result = await reviewFigures(paper, bytes, figureDirectory(id), analyze, prompt);
    } catch (error) {
      console.error('Failed to review PDF figures:', error.code ?? error.name);
      result = { items: [], failedPages: [], ...paper.figures, scanFailed: true };
    }
    await serialized(id, async () => {
      const current = await readStored(id);
      current.figures = { ...result, errorCode: loginError?.code };
      await save(current);
    });
  }

  function translationDirectory(id, language) {
    return join(root, id + '-translation', language);
  }

  function translationLanguage(value) {
    if (!Object.hasOwn(translationLanguages, value)) throw new HttpError(400, '请选择翻译语言。');
    return value;
  }

  async function translationState(directory) {
    return readFile(join(directory, 'state.json'), 'utf8').then(JSON.parse).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  function translationView(id, language, archive) {
    const status = translationJobs.has(id + ':' + language) ? 'generating' :
      archive?.ready ? 'ready' : archive ? 'failed' : 'missing';
    return { status, completed: archive?.completed ?? 0, total: archive?.total ?? 0, pages: archive?.pages ?? [],
      error: status === 'failed' && archive.errorCode === codexLoginRequired ? codexLoginMessage : undefined };
  }

  function startTranslation(paper, language, archive) {
    const { id } = paper;
    const key = id + ':' + language;
    if (archive?.ready || translationJobs.has(key)) return;
    const directory = translationDirectory(id, language);
    const job = readFile(join(root, id + '.pdf')).then((bytes) =>
      translatePaper(paper, bytes, language, directory, complete, archive, (result) => writeJson(join(directory, 'state.json'), result)))
      .finally(() => translationJobs.delete(key));
    translationJobs.set(key, job);
    job.catch((error) => console.error('Translation failed:', error.code ?? error.name));
  }

  function download(response, name, type, bytes) {
    response.writeHead(200, { 'content-type': type,
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", '%27') });
    return response.end(bytes);
  }

  async function prepareMarkdown(paper, kind, base, versionId, language, options) {
    const title = exportLabels[kind];
    if (kind === 'analysis') {
      const version = display(paper, versionId).version;
      if (!version) throw new HttpError(409, '全文解析尚未生成。');
      return { name: base + '-' + (options.outline ? '大纲' : title), content: Buffer.from(markdown(paper, version, options)),
        images: [] };
    }
    let name;
    let content;
    let images;
    let directory;
    if (kind === 'figures') {
      const items = (paper.figures?.items ?? []).filter(({ overview }) => overview);
      if (!items.length) throw new HttpError(409, '图片解析尚未生成。');
      name = base + '-' + title;
      content = figureMarkdown(paper, items);
      images = items.filter(({ thumbnail }) => thumbnail).map(({ id }) => id + '.jpg');
      directory = figureDirectory(paper.id);
    } else {
      const archiveDirectory = translationDirectory(paper.id, language);
      const archive = await translationState(archiveDirectory);
      if (!archive?.ready) throw new HttpError(409, '全文翻译尚未生成。');
      name = base + '-' + title + '-' + language;
      content = await readFile(join(archiveDirectory, 'document.md'), 'utf8');
      images = archive.pages.flatMap(({ images }) => images.map(({ name }) => name));
      directory = join(archiveDirectory, 'images');
    }
    const anchors = paper.annotations.filter((entry) => sameScope(entry, { area: kind, language }));
    return { name, images, directory, content: Buffer.from(content + annotationMarkdown(anchors, options)) };
  }

  async function exportMarkdown(response, paper, params) {
    const kinds = [...new Set(params.getAll('content'))];
    if (!kinds.length) kinds.push('analysis');
    if (kinds.some((kind) => !Object.hasOwn(exportLabels, kind))) throw new HttpError(400, '请选择导出内容。');
    const language = kinds.includes('translation') ? translationLanguage(params.get('lang') ?? 'zh-CN') : undefined;
    const options = Object.fromEntries(['outline', 'notes', 'highlights', 'styles', 'chat'].map((key) =>
      [key, params.get(key) === '1']));
    const base = paper.name.replace(/\.pdf$/i, '');
    const outputs = await Promise.all(kinds.map(async (kind) => {
      try {
        return await prepareMarkdown(paper, kind, base, params.get('version'), language, options);
      } catch (error) {
        if (error.status !== 409) throw error;
        return { missing: error.message };
      }
    }));
    const missing = outputs.filter((item) => item.missing).map((item) => item.missing);
    if (missing.length) return json(response, { error: missing[0], missing }, 409);
    const combined = outputs.length > 1;
    const first = outputs[0];
    if (!combined && !first.images.length) {
      return download(response, first.name + '.md', 'text/markdown; charset=utf-8', first.content);
    }
    const files = [];
    for (const [index, { name, content, images, directory }] of outputs.entries()) {
      const prefix = combined ? exportLabels[kinds[index]] + '/' : '';
      files.push({ name: prefix + name + '.md', data: content });
      for (const image of images) {
        files.push({ name: prefix + 'images/' + image, data: await readFile(join(directory, image)) });
      }
    }
    return download(response, (combined ? base + '-Markdown' : first.name) + '.zip', 'application/zip', zipArchive(files));
  }

  async function mark(id, request) {
    return serialized(id, async () => {
      const paper = await read(id);
      const position = await locate(paper, request);
      const existing = getAnchor(paper, request, position);
      if (request.anchorId && !existing) throw new HttpError(404, '这个标记已变更。');
      const entry = existing ?? newAnchor(request, position);
      if (Object.hasOwn(request, 'textStyle')) {
        const { style, enabled } = request.textStyle ?? {};
        if (typeof style !== 'string' || !Object.hasOwn(textStyles, style) || typeof enabled !== 'boolean') {
          throw new HttpError(400, '请选择可用的文字样式。');
        }
        const styles = new Set(annotationStyles(entry));
        if (enabled) styles.add(style);
        else styles.delete(style);
        entry.styles = [...styles];
      }
      if (Object.hasOwn(request, 'highlightColor')) {
        const color = request.highlightColor;
        if (color !== null && (typeof color !== 'string' || !Object.hasOwn(highlightColors, color))) {
          throw new HttpError(400, '请选择可用的高亮颜色。');
        }
        entry.highlight = color !== null;
        entry.highlightColor = color;
      } else if (typeof request.highlight === 'boolean') {
        const color = highlightColor(entry);
        entry.highlight = request.highlight;
        entry.highlightColor = request.highlight ? color ?? 'yellow' : null;
      }
      if (typeof request.note === 'string') entry.note = request.note.trim().slice(0, 8000);
      if (!existing) paper.annotations.push(entry);
      await save(paper);
      return { entry, paper: display(paper, request.versionId) };
    });
  }

  async function ask(id, request) {
    const question = readQuestion(request);
    const key = id + ':question:' + (request.anchorId ?? [request.versionId, request.paragraphId, request.start, request.end].join(':'));
    return serialized(key, async () => {
      const paper = await read(id);
      const position = await locate(paper, request);
      const existing = getAnchor(paper, request, position);
      if (request.anchorId && !existing) throw new HttpError(404, '这个标记已变更。');
      const entry = existing ?? newAnchor(request, position);
      if (entry.messages.some(({ requestId }) => requestId === request.requestId)) {
        return { entry, paper: display(paper, request.versionId) };
      }
      const answer = await answerSelection(paper, position.paragraph, entry, question, complete);
      return serialized(id, async () => {
        const latest = await read(id);
        const current = getAnchor(latest, request, position) ?? entry;
        if (!latest.annotations.includes(current)) latest.annotations.push(current);
        if (!current.messages.some(({ requestId }) => requestId === request.requestId)) {
          current.messages.push({ ...answer, requestId: request.requestId });
          await save(latest);
        }
        return { entry: current, paper: display(latest, request.versionId) };
      });
    });
  }

  function readQuestion(request) {
    const question = typeof request?.question === 'string' ? request.question.trim() : '';
    if (!question || question.length > 2400 || !uuid.test(request?.requestId ?? '')) {
      throw new HttpError(400, '请输入不超过 2400 字的有效问题。');
    }
    return question;
  }

  function chatData(paper) {
    const chat = paperChat(paper);
    const ids = new Set(chat.flatMap(({ sourceIds }) => sourceIds));
    const sources = Object.fromEntries(paper.blocks.filter(({ id }) => ids.has(id)).map((block) => [block.id, block]));
    return { chat, sources };
  }

  async function askPaper(id, request) {
    const question = readQuestion(request);
    return serialized(id + ':chat', async () => {
      const paper = await readAnalysis(id);
      const history = paperChat(paper);
      if (history.some(({ requestId }) => requestId === request.requestId)) return chatData(paper);
      const legacy = request.reference;
      const references = request.references ?? (legacy == null ? [] : [{ ...legacy, quote: undefined }]);
      if (!Array.isArray(references) || references.length > maxChatQuotes) {
        throw new HttpError(400, '引用段落数量超过限制，请移除部分引用。');
      }
      const positions = await Promise.all(references.map(async (reference) => {
        const { paragraph, start, end } = await locate(paper, reference);
        return { paragraph, quote: paragraph.text.slice(start, end) };
      }));
      if (positions.some(({ quote }) => quote.length > maxChatQuoteLength)) {
        throw new HttpError(400, '单段引用超过长度限制，请缩短选区。');
      }
      const answer = await answerPaper(paper, positions, history, question, complete);
      return serialized(id, async () => {
        const latest = await read(id);
        latest.chat ??= [];
        latest.chat.push({ ...answer, requestId: request.requestId });
        await save(latest);
        return chatData(latest);
      });
    });
  }

  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? '')) {
      throw new HttpError(403, '请使用服务提供的本地 127.0.0.1 地址。');
    }
    if (request.method === 'POST' && request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
      throw new HttpError(403, '请从阅读器页面发起请求。');
    }
    const url = new URL(request.url, 'http://' + request.headers.host);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/api/health') return json(response, { service: 'codex-paper-reader' });
    if (request.method === 'GET' && path === '/api/chat/context-window') {
      return json(response, { contextWindowTokens: await chatContextWindow(dataDir) });
    }
    if (request.method === 'GET' && path === '/api/library') return json(response, await catalog());
    if (path === '/api/settings/analysis-prompt') {
      if (request.method === 'GET') return json(response, await readPrompt());
      if (request.method === 'POST') return json(response, await savePrompt(await input(request) ?? {}));
    }
    const folderRoute = path.match(/^\/api\/library\/folders(?:\/([a-f0-9-]{36})(\/removal)?)?$/);
    if (request.method === 'POST' && folderRoute) {
      const [, id, removal] = folderRoute;
      if (removal) return json(response, await changeFolderRemoval(id, await input(request)));
      return json(response, await saveFolder(id, await input(request)), id ? 200 : 201);
    }
    if (path === '/api/papers') {
      if (request.method === 'POST') return json(response, await importPdf(request, url.searchParams.get('folder')), 201);
      if (request.method === 'GET') return json(response, (await catalog()).papers);
    }
    const translated = path.match(/^\/api\/papers\/([a-f0-9]{64})\/translation(?:\/images\/(page-\d+-\d+\.jpg))?$/);
    if (translated && (request.method === 'GET' || request.method === 'POST' && !translated[2])) {
      const [, id, image] = translated;
      const paper = await read(id);
      const language = translationLanguage(url.searchParams.get('lang') ?? 'zh-CN');
      const directory = translationDirectory(id, language);
      const archive = await translationState(directory);
      if (request.method === 'POST') {
        await input(request);
        startTranslation(paper, language, archive);
        return json(response, translationView(id, language, archive), 202);
      }
      if (image) {
        if (!archive?.ready || !archive.pages.some(({ images }) => images.some(({ name }) => name === image))) {
          throw new HttpError(404, '未找到这张图。');
        }
        const bytes = await readFile(join(directory, 'images', image));
        response.writeHead(200, { 'content-type': 'image/jpeg' });
        return response.end(bytes);
      }
      return json(response, translationView(id, language, archive));
    }
    const thumbnail = path.match(/^\/api\/papers\/([a-f0-9]{64})\/figures\/([a-f0-9-]{36})\.jpg$/);
    if (request.method === 'GET' && thumbnail) {
      const [, id, figureId] = thumbnail;
      const paper = await read(id);
      if (!paper.figures?.items.some((figure) => figure.id === figureId && figure.thumbnail)) {
        throw new HttpError(404, '未找到这张图。');
      }
      const bytes = await readFile(join(figureDirectory(id), figureId + '.jpg'))
        .catch(() => { throw new HttpError(404, '未找到这张图。'); });
      response.writeHead(200, { 'content-type': 'image/jpeg' });
      return response.end(bytes);
    }
    const route = path.match(/^\/api\/papers\/([a-f0-9]{64})(?:\/(pdf|analysis|annotations|ask|chat|markdown|location|removal|metadata|figures))?$/);
    if (route) {
      const [, id, action] = route;
      const version = url.searchParams.get('version');
      if (request.method === 'GET') {
        if (!action) return json(response, display(await readAnalysis(id), version));
        if (action === 'figures') return json(response, figureView(await read(id)));
        if (action === 'pdf') {
          await read(id);
          const bytes = await readFile(join(root, id + '.pdf')).catch(() => { throw new HttpError(404, '原文 PDF 不存在。'); });
          response.writeHead(200, { 'content-type': types['.pdf'] });
          return response.end(bytes);
        }
        if (action === 'markdown') return exportMarkdown(response, await read(id), url.searchParams);
      }
      if (request.method === 'POST') {
        if (action === 'metadata') return json(response, await saveBibliography(id, await input(request)));
        if (action === 'figures') {
          await input(request);
          const figures = await serialized(id, async () => {
            const paper = await read(id);
            const { prompt } = await readPrompt();
            startFigures(paper, prompt);
            return figureView(paper);
          });
          return json(response, figures, 202);
        }
        if (action === 'analysis') {
          const options = await input(request);
          const { paper, completion } = await startAnalysis(id);
          if (options?.background === true) return json(response, paperSummary(paper), 202);
          return json(response, await completion, 201);
        }
        if (action === 'annotations') return json(response, await mark(id, await input(request)));
        if (action === 'ask') return json(response, await ask(id, await input(request)));
        if (action === 'chat') return json(response, await askPaper(id, await input(request)));
        if (action === 'location') return json(response, await movePaper(id, await input(request)));
        if (action === 'removal') return json(response, await changePaperRemoval(id, await input(request)));
      }
    }
    if (request.method !== 'GET') throw new HttpError(404, '地址不存在。');
    const assets = { '/': 'index.html', '/app.mjs': 'app.mjs', '/style.css': 'style.css', '/icon.svg': 'icon.svg',
      '/annotations.mjs': 'annotations.mjs', '/highlights.mjs': 'highlights.mjs',
      '/i18n.mjs': 'i18n.mjs', '/pdf-viewer.mjs': 'pdf-viewer.mjs', '/pdf-geometry.mjs': 'pdf-geometry.mjs',
      '/pane-layout.mjs': 'pane-layout.mjs' };
    const asset = assets[path] && join(appRoot, 'web', assets[path]);
    const vendor = path.match(/^\/pdfjs\/((?:build\/pdf(?:\.worker)?\.mjs|(?:cmaps|standard_fonts|wasm|iccs)\/[\w.-]+))$/);
    const file = path === '/markdown-it.mjs' ? markdownBrowser : asset || (vendor && join(pdfRoot, vendor[1]));
    if (!file || !(await stat(file).catch(() => null))?.isFile()) throw new HttpError(404, '地址不存在。');
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; " +
      "frame-ancestors 'none'; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:");
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    return response.end(await readFile(file));
  }

  return createServer((request, response) => handle(request, response).catch((error) => {
    if (response.headersSent) return response.destroy();
    if (!error.status) console.error(error.message);
    return json(response, { error: error.status ? error.message : error.message || '阅读器发生错误。' }, error.status ?? 500);
  }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PAPER_READER_PORT ?? 47328);
  const server = createReader();
  server.listen(port, '127.0.0.1', () => console.log("Books are ladders for humanity's progress  http://127.0.0.1:" + server.address().port + '/'));
}
