import { annotationStyles, defaultHighlightColor, highlightColor, highlightColors, textStyles } from '/highlights.mjs';
import {
  annotationArea, annotationAreas, chatQuotes, figureFields, figureParagraphId,
  maxChatQuoteLength, maxChatQuotes, sameScope, translationParagraphId,
} from '/annotations.mjs';
import { defaultLanguage, languages, translate } from '/i18n.mjs';
import { PdfViewer, pdfZoomLevels } from '/pdf-viewer.mjs';
import { bindPaneLayout } from '/pane-layout.mjs';
import MarkdownIt from '/markdown-it.mjs';

const $ = (id) => document.getElementById(id);
const state = { paper: null, folderId: null, mode: 'reading', pdfOpen: false, chatOpen: false, selected: null };
const chatDrafts = new Map();
const collapsedNoteGroups = new Set();
const narrowPanels = matchMedia('(max-width: 760px)');
const expandedFolders = new Set();
const staticText = [...document.querySelectorAll('[data-i18n]')].map((node) => [node, node.textContent]);
const staticLabels = [...document.querySelectorAll('[data-i18n-label]')].map((node) => [node, node.getAttribute('aria-label')]);
const languageKey = 'paper-reader-language';
let language = defaultLanguage;
try {
  const savedLanguage = localStorage.getItem(languageKey);
  if (languages.has(savedLanguage)) language = savedLanguage;
} catch {
  // The reader remains usable when persistent browser storage is unavailable.
}
const t = (message, values) => translate(language, message, values);
const pdfViewer = new PdfViewer({
  scroll: $('pdf-scroll'), stack: $('pdf-pages'), status: $('pdf-status'), translate: t, onChange: renderPdfControls,
});
const pdfViewOptions = $('pdf-view-options');
const languageSelect = $('language-select');
const actionTooltip = $('action-tooltip');
const libraryContextMenu = $('library-context-menu');
const sourceBox = $('source-popover');
const notePreview = $('note-preview');
const selectionBox = $('selection-popover');
const chatPane = $('chat-pane');
const chatLog = $('chat-log');
const chatInput = $('chat-input');
const chatForm = $('chat-form');
const chatMarkdown = new MarkdownIt({ html: false, breaks: true }).disable('image');
chatMarkdown.validateLink = (url) => /^https?:\/\//i.test(url);
const readingBody = $('reading-body');
const exportChoices = [...$('export-contents').querySelectorAll('input')];
const refreshPaneLayout = bindPaneLayout($('reader'), () => {
  closeSelection();
  closeSource();
  closeNotePreview();
  hideActionTooltip();
});
const paperPath = () => '/api/papers/' + state.paper.id;
let toastTimer;
let navigation = 0;
let sourceTimer;
let sourceAnchor;
let notePreviewAnchor;
let highlightControl;
let libraryItems = [];
let libraryFolders = new Map();
let libraryTrash = [];
let libraryLoaded = false;
let librarySnapshot;
let libraryRevision = 0;
let libraryEdit;
let bibliographyPaperId;
let figureTimer;
let translationTimer;
let translation;
let pendingNoteJump;
let tooltipTarget;
let contextTarget;
let importing = false;
let chatWindow;
let defaultPrompt;
let showAnalysisSources = true;
const promptPath = '/api/settings/analysis-prompt';

const actionIcons = {
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6m-6 4h6',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  upload: 'M12 16V4m-4 4 4-4 4 4M4 16v4h16v-4',
  'folder-plus': 'M3 7V5h6l2 2h10v12H3z M12 10v6m-3-3h6',
  'folder-open': 'M3 17V5h6l2 2h9v3M3 19l3-9h16l-3 9z',
  edit: 'm4 16 12-12 4 4L8 20H4z M14 6l4 4',
  move: 'M3 11V5h6l2 2h10v12H3m2-5h11m-4-4 4 4-4 4',
  check: 'm5 12 4 4 10-10',
  close: 'm6 6 12 12M18 6 6 18',
  back: 'M20 12H4m6-6-6 6 6 6',
  previous: 'm14 6-6 6 6 6',
  next: 'm10 6 6 6-6 6',
  minus: 'M6 12h12',
  plus: 'M6 12h12m-6-6v12',
  view: 'M3 5h18v14H3z M8 5v14m3-10h7m-7 4h7',
  copy: 'M9 9h11v11H9z M15 5V4H4v11h1',
  chat: 'M4 5h16v12H9l-5 4z M8 9h8m-8 4h6',
  note: 'M5 3h14v18H5z M8 8h8m-8 4h8m-8 4h5',
  highlight: 'm5 13 9-9 5 5-9 9zm-1 7h8m-7-7-1 5 5-1',
  typography: 'm3 18 5-12 5 12M5 14h6M21 18v-5a3 3 0 0 0-6 0v5m0-3h6',
  send: 'm3 4 18 8-18 8 4-8zm4 8h14',
  source: 'M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1m2 6a4 4 0 0 0-6 0l-3 3a4 4 0 1 0 6 6l1-1',
  generate: 'M12 3l2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7z',
  trash: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7',
  restore: 'M5 11a7 7 0 1 1 2 6M5 5v6h6',
  settings: 'M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m8 4v6',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
};
const styleTags = { bold: 'strong', italic: 'em', strike: 's', underline: 'u', wavy: 'span' };

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, className, onClick) {
  const control = element('button', className, label);
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

function actionGraphic(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.7');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', actionIcons[name]);
  icon.append(path);
  return icon;
}

function decorateAction(control, name, label) {
  control.classList.add('icon-action');
  control.dataset.tooltip = label;
  control.setAttribute('aria-label', label);
  control.replaceChildren(actionGraphic(name));
}

function actionButton(icon, label, className, onClick) {
  const control = button('', className, onClick);
  decorateAction(control, icon, label);
  return control;
}

function hideActionTooltip() {
  actionTooltip.hidden = true;
  tooltipTarget = null;
}

function showActionTooltip(control) {
  tooltipTarget = control;
  const layer = control.closest('dialog[open]') ?? document.body;
  if (actionTooltip.parentElement !== layer) layer.append(actionTooltip);
  actionTooltip.textContent = control.dataset.tooltip;
  actionTooltip.hidden = false;
  const rect = control.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = actionTooltip;
  const left = rect.left + (rect.width - width) / 2;
  actionTooltip.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + 'px';
  actionTooltip.style.top = (rect.bottom + height + 8 < window.innerHeight ? rect.bottom + 6 :
    Math.max(8, rect.top - height - 6)) + 'px';
}

function notify(message, values) {
  clearTimeout(toastTimer);
  $('toast').textContent = t(message, values);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5300);
}

function renderLanguage() {
  hideActionTooltip();
  document.documentElement.lang = language;
  for (const [node, message] of staticText) {
    if (node.dataset.icon) decorateAction(node, node.dataset.icon, t(message));
    else node.textContent = t(message);
  }
  for (const [node, message] of staticLabels) {
    if (node.dataset.icon) decorateAction(node, node.dataset.icon, t(message));
    else node.setAttribute('aria-label', t(message));
  }
  languageSelect.value = language;
}

function switchLanguage(nextLanguage) {
  if (!languages.has(nextLanguage) || nextLanguage === language) return;
  language = nextLanguage;
  translation = undefined;
  pendingNoteJump = undefined;
  clearTimeout(translationTimer);
  if (state.mode === 'translation') closeSelection();
  try {
    localStorage.setItem(languageKey, language);
  } catch {
    // The current page still switches languages.
  }
  renderLanguage();
  closeSource();
  $('toast').hidden = true;
  if (state.paper) {
    const pane = $('reading-pane');
    const scrollTop = pane.scrollTop;
    renderPaper();
    pane.scrollTo({ top: scrollTop, behavior: 'instant' });
    renderSelection();
    pdfViewer.updateLanguage();
  } else {
    renderLibrary();
  }
}

async function request(path, data, init) {
  const response = await fetch(path, init ?? (data === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })).catch(() => { throw new Error('无法连接本地阅读服务。'); });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '请求失败，请重试。');
  return response.json();
}

function updateAddress(id, version) {
  const params = new URLSearchParams();
  if (id) params.set('paper', id);
  if (version) params.set('version', version);
  if (!id && state.folderId) params.set('folder', state.folderId);
  history.replaceState(null, '', '/' + (params.size ? '?' + params : ''));
}

async function showLibrary(folderId = state.folderId) {
  ++navigation;
  closeSelection();
  closeNotePreview();
  pendingNoteJump = undefined;
  closeSource();
  clearTimeout(translationTimer);
  togglePdf(false);
  toggleChat(false);
  pdfViewer.reset();
  state.paper = null;
  state.folderId = folderId;
  $('library').hidden = false;
  $('reader').hidden = true;
  for (const id of ['pdf-toggle', 'chat-toggle', 'export-button', 'library-button']) $(id).hidden = true;
  updateAddress();
  renderLibrary();
  try {
    await refreshLibrary();
  } catch (error) {
    notify(error.message);
  }
}

async function refreshLibrary(passive = false) {
  const current = navigation;
  const revision = ++libraryRevision;
  const result = await request('/api/library');
  if (current !== navigation || revision !== libraryRevision) return;
  const snapshot = JSON.stringify(result);
  if (passive && (snapshot === librarySnapshot || contextTarget || $('library-dialog').open)) return;
  librarySnapshot = snapshot;
  const { papers, folders, trash = [] } = result;
  const previousPath = folderPath(state.folderId);
  libraryItems = papers;
  libraryFolders = new Map(folders.map((folder) => [folder.id, folder]));
  for (const id of expandedFolders) {
    if (!libraryFolders.has(id)) expandedFolders.delete(id);
  }
  libraryTrash = trash;
  libraryLoaded = true;
  const destination = libraryFolders.has(state.folderId) ? state.folderId :
    previousPath.findLast((folder) => libraryFolders.has(folder.id))?.id ?? null;
  openFolder(destination);
  if ($('trash-dialog').open) renderTrash();
}

async function watchLibrary() {
  if (!state.paper && !document.hidden) await refreshLibrary(true).catch(() => {});
  const generating = libraryItems.some((paper) => paper.analysisStatus === 'generating');
  setTimeout(watchLibrary, generating ? 1800 : 6000);
}

function folderPath(id) {
  const path = [];
  for (let folder = libraryFolders.get(id); folder; folder = libraryFolders.get(folder.parentId)) {
    path.unshift(folder);
  }
  return path;
}

function expandFolderPath(id) {
  for (const folder of folderPath(id)) expandedFolders.add(folder.id);
}

function openFolder(id) {
  state.folderId = id;
  expandFolderPath(id);
  updateAddress();
  renderLibrary();
}

function toggleFolder(folder) {
  if (!expandedFolders.delete(folder.id)) openFolder(folder.id);
  else if (folderPath(state.folderId).some(({ id }) => id === folder.id)) openFolder(folder.parentId);
  else renderLibrary();
  $('folder-toggle-' + folder.id)?.focus({ preventScroll: true });
}

function renderLibrary() {
  closeLibraryMenu();
  const folder = libraryFolders.get(state.folderId);
  const destination = $('import-destination');
  destination.hidden = !folder;
  if (folder) destination.textContent = t('导入至 {folder}', { folder: folder.name });

  const entries = $('library-entries');
  entries.replaceChildren();
  const generatingByFolder = new Map();
  for (const paper of libraryItems) {
    if (paper.analysisStatus !== 'generating') continue;
    for (const { id } of folderPath(paper.folderId)) {
      generatingByFolder.set(id, (generatingByFolder.get(id) ?? 0) + 1);
    }
  }
  appendLibraryEntries(entries, null, generatingByFolder);
  $('library-empty').hidden = !libraryLoaded || entries.childElementCount > 0;
  $('show-trash').hidden = !libraryTrash.length;
}

function appendLibraryEntries(entries, parentId, generatingByFolder) {
  const subfolders = [...libraryFolders.values()].filter((folder) => folder.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, language));
  for (const folder of subfolders) {
    const isExpanded = expandedFolders.has(folder.id);
    const branch = element('div', 'library-branch');
    const row = element('div', 'library-entry');
    const children = element('div', 'folder-children');
    children.id = 'folder-children-' + folder.id;
    children.hidden = !isExpanded;
    const enter = button('', 'library-item', () => toggleFolder(folder));
    enter.id = 'folder-toggle-' + folder.id;
    enter.setAttribute('aria-expanded', String(isExpanded));
    enter.setAttribute('aria-controls', children.id);
    enter.classList.toggle('current-folder', folder.id === state.folderId);
    enter.append(element('span', 'folder-caret'), element('span', 'folder-icon'), element('span', '', folder.name));
    const count = generatingByFolder.get(folder.id);
    if (!isExpanded && count) enter.append(generatingStatus(t('{count} 篇正在生成', { count })));
    bindLibraryMenu(row, enter, 'folder', folder);
    row.append(enter);
    branch.append(row, children);
    entries.append(branch);
    if (isExpanded) {
      appendLibraryEntries(children, folder.id, generatingByFolder);
      if (!children.childElementCount) children.append(element('p', 'subtext', t('此文件夹为空。')));
    }
  }
  for (const paper of libraryItems.filter((item) => item.folderId === parentId)) {
    const row = element('div', 'library-entry');
    const open = button('', 'library-item', () => loadPaper(paper.id));
    const metadata = paper.bibliography ?? {};
    const description = element('span', 'library-paper');
    description.append(element('span', 'library-paper-title', metadata.title || paper.name));
    const details = element('span', 'library-paper-details');
    for (const [key, label] of [['authors', '作者'], ['publication', '出版物'], ['type', '作品类目'], ['year', '年份']]) {
      const field = element('span');
      const value = metadata[key];
      field.append(element('b', '', t(label)), document.createTextNode(value ? t(value) : t('未注明')));
      details.append(field);
    }
    description.append(details);
    const generating = paper.analysisStatus === 'generating';
    const failed = paper.analysisStatus === 'failed';
    const status = t(generating || failed ? 'PDF {pages} 页' : 'PDF {pages} 页 · {status}',
      { pages: paper.pages, status: t(paper.ready ? '继续阅读' : '待生成解析') });
    description.append(element('small', '', status));
    if (paper.analysisLoginRequired) description.append(element('small', 'analysis-login-error', t(paper.analysisError)));
    open.append(description);
    if (generating) open.append(generatingStatus(t('正在生成解析')));
    if (failed) open.append(element('span', 'analysis-failed', t('解析生成失败')));
    bindLibraryMenu(row, open, 'paper', paper);
    row.append(open);
    if (failed) row.append(actionButton('restore', t('重试生成解析'), 'button subtle analysis-retry',
      (event) => generateAnalysis(paper.id, event.currentTarget)));
    entries.append(row);
  }
}

function generatingStatus(label, className = 'analysis-status') {
  const status = element('span', 'inline-progress ' + className);
  const spinner = element('span', 'progress-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  status.append(spinner, element('span', '', label));
  return status;
}

function bindLibraryMenu(row, control, kind, entry) {
  control.setAttribute('aria-keyshortcuts', 'Shift+F10');
  row.addEventListener('contextmenu', (event) => showLibraryMenu(event, kind, entry, control));
  control.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      showLibraryMenu(event, kind, entry, control);
    }
  });
}

function closeLibraryMenu(restoreFocus = false) {
  const target = contextTarget;
  contextTarget = null;
  libraryContextMenu.hidden = true;
  if (restoreFocus) target?.focus({ preventScroll: true });
}

function showLibraryMenu(event, kind, entry, control) {
  event.preventDefault();
  hideActionTooltip();
  closeLibraryMenu();
  const folder = kind === 'folder';
  const actions = [
    [folder ? 'folder-open' : 'file', '打开', () => {
      if (!folder) return loadPaper(entry.id);
      openFolder(entry.id);
      $('folder-toggle-' + entry.id)?.focus({ preventScroll: true });
    }],
    ...(folder ? [['edit', '重命名', () => openLibraryDialog('rename', entry)]] : []),
    ...(!folder ? [['edit', '编辑文献信息', () => openBibliographyDialog(entry)]] : []),
    ['move', folder ? '移动至…' : '移动到…', () => openLibraryDialog(folder ? 'move-folder' : 'move', entry)],
    ['trash', '删除', () => changeLibraryRemoval(kind, entry, true)],
  ];
  const items = actions.map(([icon, label, run]) => {
    const item = button('', 'library-context-action', () => {
      closeLibraryMenu(true);
      run();
    });
    item.classList.toggle('danger', icon === 'trash');
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    item.append(actionGraphic(icon), element('span', '', t(label)));
    return item;
  });
  libraryContextMenu.replaceChildren(...items);
  contextTarget = control;
  libraryContextMenu.setAttribute('aria-label', t(folder ? '文件夹操作' : '文献操作'));
  libraryContextMenu.hidden = false;
  const rect = control.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = libraryContextMenu;
  const x = event.clientX || rect.left;
  const y = event.clientY || rect.bottom;
  libraryContextMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - width - 8)) + 'px';
  libraryContextMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - height - 8)) + 'px';
  items[0].focus({ preventScroll: true });
}

function renderTrash() {
  $('trash-empty').hidden = Boolean(libraryTrash.length);
  $('trash-items').replaceChildren(...libraryTrash.map((item) => {
    const row = element('div', 'trash-entry');
    const name = element('span', '', item.name);
    const restore = actionButton('restore', t('恢复 {name}', item), 'button subtle', () => {
      restore.disabled = true;
      changeLibraryRemoval(item.kind, item, false).finally(() => { restore.disabled = false; });
    });
    row.append(name, restore);
    return row;
  }));
}

function openBibliographyDialog(paper) {
  bibliographyPaperId = paper.id;
  for (const input of $('bibliography-form').querySelectorAll('input')) {
    input.value = paper.bibliography?.[input.name] ?? '';
  }
  $('bibliography-error').hidden = true;
  $('bibliography-dialog').showModal();
  $('bibliography-form').elements.title.focus();
}

async function saveBibliographyDialog(event) {
  event.preventDefault();
  const save = $('bibliography-save');
  const cancel = $('bibliography-cancel');
  const error = $('bibliography-error');
  save.disabled = cancel.disabled = true;
  error.hidden = true;
  try {
    const values = Object.fromEntries(new FormData(event.currentTarget));
    await request('/api/papers/' + bibliographyPaperId + '/metadata', values);
    $('bibliography-dialog').close();
    notify('文献信息已保存');
    await refreshLibrary();
  } catch (failure) {
    error.textContent = t(failure.message);
    error.hidden = false;
    if (!$('bibliography-dialog').open) notify(failure.message);
  } finally {
    save.disabled = cancel.disabled = false;
  }
}

async function changeLibraryRemoval(kind, entry, removed) {
  const path = kind === 'folder' ? '/api/library/folders/' : '/api/papers/';
  const errorBox = $('trash-error');
  errorBox.hidden = true;
  try {
    await request(path + entry.id + '/removal', { removed });
    await refreshLibrary();
    notify(removed ? '已移至最近删除' : '已恢复');
  } catch (error) {
    if ($('trash-dialog').open) {
      errorBox.textContent = t(error.message);
      errorBox.hidden = false;
    } else notify(error.message);
  }
}

function openLibraryDialog(action, item) {
  libraryEdit = { action, item, currentFolder: state.folderId };
  const movingFolder = action === 'move-folder';
  const moving = action === 'move' || movingFolder;
  const creating = action === 'create';
  $('library-dialog-title').textContent = t(movingFolder ? '移动文件夹' :
    moving ? '移动文献' : creating ? '新建文件夹' : '重命名');
  const subject = $('library-subject');
  subject.hidden = !moving;
  subject.textContent = moving ? item.name : '';
  const name = $('folder-name');
  name.value = moving ? '' : item?.name ?? '';
  name.required = !moving;
  $('folder-name-label').hidden = moving;
  const destination = $('folder-parent');
  $('folder-parent-label').hidden = !moving;
  const root = element('option', '', t('文献库'));
  root.value = '';
  destination.replaceChildren(root);
  if (moving) {
    const targets = [...libraryFolders.keys()].map(folderPath)
      .filter((path) => !movingFolder || !path.some((folder) => folder.id === item.id))
      .map((path) => ({ id: path.at(-1).id, label: path.map((folder) => folder.name).join(' / ') }))
      .sort((a, b) => a.label.localeCompare(b.label, language));
    for (const target of targets) {
      const option = element('option', '', target.label);
      option.value = target.id;
      destination.append(option);
    }
    destination.value = (movingFolder ? item.parentId : item.folderId) ?? '';
  }
  $('library-save').disabled = false;
  $('library-cancel').disabled = false;
  $('library-error').hidden = true;
  $('library-dialog').showModal();
  (moving ? destination : name).focus();
}

async function saveLibraryDialog(event) {
  event.preventDefault();
  if (!libraryEdit || $('library-save').disabled) return;
  const { action, item, currentFolder } = libraryEdit;
  const destination = $('folder-parent').value || null;
  const save = $('library-save');
  const cancel = $('library-cancel');
  const errorBox = $('library-error');
  save.disabled = cancel.disabled = true;
  errorBox.hidden = true;
  try {
    if (action === 'move') {
      const location = await request('/api/papers/' + item.id + '/location', { folderId: destination });
      libraryItems = libraryItems.map((paper) => paper.id === location.id ? { ...paper, ...location } : paper);
      notify('文献已移动');
    } else {
      const creating = action === 'create';
      const moving = action === 'move-folder';
      const values = moving ? { parentId: destination } : { name: $('folder-name').value };
      if (creating) values.parentId = currentFolder;
      const folder = await request('/api/library/folders' + (creating ? '' : '/' + item.id), values);
      libraryFolders.set(folder.id, folder);
      if (moving) expandFolderPath(folder.parentId);
      notify(moving ? '文件夹已移动' : creating ? '文件夹已创建' : '文件夹已更新');
    }
    $('library-dialog').close();
    renderLibrary();
  } catch (error) {
    errorBox.textContent = t(error.message);
    errorBox.hidden = false;
  } finally {
    save.disabled = cancel.disabled = false;
  }
}

async function loadPaper(id, version = '') {
  const current = ++navigation;
  try {
    const paper = await request('/api/papers/' + id + (version ? '?version=' + encodeURIComponent(version) : ''));
    if (current !== navigation) return;
    presentPaper(paper, version);
  } catch (error) {
    if (current !== navigation) return;
    if (!state.paper && !libraryLoaded) await showLibrary();
    notify(error.message);
  }
}

function presentPaper(paper, version = '') {
  const changedPaper = state.paper?.id !== paper.id;
  if (changedPaper) {
    togglePdf(false);
    pdfViewer.reset();
    state.mode = 'reading';
    translation = undefined;
    pendingNoteJump = undefined;
    collapsedNoteGroups.clear();
    $('chat-usage-disclosure').open = false;
    clearTimeout(translationTimer);
    state.chatOpen = !narrowPanels.matches;
  }
  state.paper = paper;
  state.folderId = paper.folderId ?? null;
  closeSelection();
  closeSource();
  updateAddress(paper.id, version);
  $('reading-pane').scrollTo({ top: 0, behavior: 'instant' });
  renderPaper();
}

async function upload(file) {
  if (importing) return;
  if (!file || !/\.pdf$/i.test(file.name)) {
    if (file) notify('请选择 PDF 文件。');
    return;
  }
  const destination = state.folderId;
  importing = true;
  $('file-input').disabled = true;
  $('import-progress').hidden = false;
  if (state.paper) showLibrary();
  try {
    const target = destination ? '?folder=' + encodeURIComponent(destination) : '';
    const paper = await request('/api/papers' + target, undefined, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-paper-name': encodeURIComponent(file.name) },
      body: file,
    });
    if (!state.paper) await refreshLibrary();
    if (destination !== paper.folderId) {
      notify('此 PDF 已在文献库中，可右键选择「移动到…」。');
    }
  } catch (error) {
    notify(error.message);
  } finally {
    importing = false;
    $('file-input').disabled = false;
    $('import-progress').hidden = true;
  }
}

function analysisButton(label, className) {
  return actionButton('generate', t(label), className, (event) =>
    generateAnalysis(state.paper.id, event.currentTarget));
}

async function generateAnalysis(id, control) {
  control.disabled = true;
  try {
    await request('/api/papers/' + id + '/analysis', { background: true });
    if (state.paper?.id === id) await showLibrary();
    else if (!state.paper) await refreshLibrary();
  } catch (error) {
    notify(error.message);
  } finally {
    control.disabled = false;
  }
}

async function openPromptDialog() {
  const settings = $('analysis-settings');
  settings.disabled = true;
  hideActionTooltip();
  try {
    const { prompt, defaultPrompt: initial, limit, showSources, citationPrompt } = await request(promptPath);
    defaultPrompt = initial;
    const field = $('analysis-prompt');
    field.value = prompt;
    field.maxLength = limit;
    $('analysis-show-sources').checked = showSources !== false;
    $('source-prompt').textContent = citationPrompt ?? '';
    $('prompt-error').hidden = true;
    $('prompt-dialog').showModal();
    field.focus();
  } catch (error) {
    notify(error.message);
  } finally {
    settings.disabled = false;
  }
}

async function savePromptDialog(event) {
  event.preventDefault();
  const field = $('analysis-prompt');
  const sources = $('analysis-show-sources');
  const controls = [field, sources, $('prompt-save'), $('prompt-reset'), $('prompt-close')];
  const errorBox = $('prompt-error');
  const prompt = field.value;
  for (const control of controls) control.disabled = true;
  errorBox.hidden = true;
  try {
    const settings = await request(promptPath, { prompt, showSources: sources.checked });
    const showSources = settings.showSources !== false;
    const changed = showAnalysisSources !== showSources;
    showAnalysisSources = showSources;
    $('prompt-dialog').close();
    if (changed && state.paper && state.mode === 'reading') {
      closeSource();
      closeSelection();
      const pane = $('reading-pane');
      const scrollTop = pane.scrollTop;
      renderReading();
      pane.scrollTo({ top: scrollTop, behavior: 'instant' });
    }
    notify('设置已保存');
  } catch (error) {
    errorBox.textContent = t(error.message);
    errorBox.hidden = false;
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

function renderPaper() {
  const { paper } = state;
  const { version } = paper;
  $('library').hidden = true;
  $('reader').hidden = false;
  $('paper-meta').textContent = t(paper.pages === 1 ? '1 页 · {name}' : '{pages} 页 · {name}', paper);
  $('paper-title').textContent = version?.title || paper.name.replace(/\.pdf$/i, '');
  $('mode-bar').hidden = false;
  $('export-button').hidden = false;
  $('library-button').hidden = false;
  $('pdf-toggle').hidden = false;
  $('chat-toggle').hidden = false;
  $('versions-label').hidden = paper.versions.length < 2;
  $('versions').replaceChildren(...[...paper.versions].reverse().map(({ id, createdAt }, index) => {
    const option = element('option', '', (index === 0 ? t('最新') + ' · ' : '') + new Date(createdAt).toLocaleString(language));
    option.value = id;
    option.selected = version?.id === id;
    return option;
  }));
  renderReading();
  toggleChat(state.chatOpen);
}

function changeMode(mode) {
  state.mode = mode;
  closeSelection();
  pendingNoteJump = undefined;
  clearTimeout(translationTimer);
  closeSource();
  renderReading();
  $('reading-pane').scrollTop = 0;
}

function retained(entry) {
  return entry.highlight || entry.note || annotationStyles(entry).length;
}

function selectionScope() {
  if (state.mode === 'reading') return { area: 'reading', versionId: state.paper.version?.id };
  if (state.mode === 'translation') return { area: 'translation', language };
  return { area: state.mode };
}

function styledText(text, styles) {
  let node = document.createTextNode(text);
  for (const style of styles) {
    const wrapper = element(styleTags[style], 'text-mark-' + style);
    wrapper.append(node);
    node = wrapper;
  }
  return node;
}

function renderReading() {
  closeNotePreview();
  const { version, annotations, figures } = state.paper;
  const entries = annotations.filter(retained);
  $('note-count').textContent = entries.length ? String(entries.length) : '';
  $('mode-bar').querySelectorAll('button').forEach((control) =>
    control.setAttribute('aria-pressed', String(control.dataset.mode === state.mode)));
  const index = state.mode === 'translation' ? (translation?.pages ?? []).map(({ page }) =>
    button(t('PDF 第 {page} 页', { page }), '', () => $('translation-page-' + page)?.scrollIntoView({ block: 'start' }))) :
    state.mode === 'figures' ?
    (figures?.items ?? []).map((figure, order) => button(figureTitle(figure, order), '', () =>
      $('figure-' + figure.id)?.scrollIntoView({ block: 'start' }))) :
    (version?.sections ?? []).map((section) => button(section.title, '', () => {
      if (state.mode === 'notes') changeMode('reading');
      $('section-' + section.id)?.scrollIntoView({ block: 'start' });
    }));
  $('section-list').replaceChildren(...index);
  readingBody.replaceChildren();
  if (state.mode === 'translation') {
    renderTranslation();
    return;
  }
  if (state.mode === 'figures') {
    renderFigures(figures);
    return;
  }
  if (state.mode === 'notes') {
    renderNotes(entries);
    return;
  }
  if (!version) {
    const panel = element('div', 'empty-state');
    panel.append(element('p', '', t('PDF 已导入。生成时，Codex 将读取提取出的论文文字。')),
      analysisButton('生成大纲与解析', 'button primary'));
    readingBody.append(panel);
    return;
  }
  const readingEntries = entries.filter((entry) => annotationArea(entry) === 'reading');
  for (const section of version.sections) {
    const item = element('section', 'section');
    item.id = 'section-' + section.id;
    item.append(element('h2', '', section.title), renderParagraph(section.summary, readingEntries));
    for (const paragraph of section.paragraphs) item.append(renderParagraph(paragraph, readingEntries));
    readingBody.append(item);
  }
  readingBody.append(analysisButton('重新生成解析', 'button subtle small-action'));
}

function renderNotes(entries) {
  for (const [area, title] of Object.entries(annotationAreas)) {
    const group = element('details', 'note-group');
    group.open = !collapsedNoteGroups.has(area);
    group.addEventListener('toggle', () => {
      if (!group.isConnected) return;
      if (group.open) collapsedNoteGroups.delete(area);
      else collapsedNoteGroups.add(area);
    });
    group.append(element('summary', '', t(title)));
    const items = entries.filter((entry) => annotationArea(entry) === area)
      .sort((a, b) => Number(Boolean(b.note)) - Number(Boolean(a.note)));
    if (!items.some((entry) => entry.note)) group.append(element('p', 'subtext', t('无笔记内容')));
    for (const entry of items) {
      const row = button(entry.quote, 'note-card', () => jumpTo(entry));
      const color = highlightColor(entry);
      const detail = entry.note || [
        ...(color ? [t('{color}高亮', { color: t(highlightColors[color]) })] : []),
        ...annotationStyles(entry).map((style) => t(textStyles[style])),
      ].join(' · ');
      const locale = area === 'translation' ? languages.get(entry.language)?.label : '';
      row.append(element('small', '', [locale, detail].filter(Boolean).join(' · ')));
      group.append(row);
    }
    readingBody.append(group);
  }
}

function figureTitle(figure, order) {
  return figure.label || t('图片 {number}', { number: order + 1 });
}

function renderFigures(figures) {
  clearTimeout(figureTimer);
  const items = figures?.items ?? [];
  const status = figures?.status ?? 'missing';
  const annotations = state.paper.annotations.filter((entry) => sameScope(entry, { area: 'figures' }) && retained(entry));
  if (status === 'generating') {
    readingBody.append(generatingStatus(t('正在生成图片解析')));
    figureTimer = setTimeout(refreshFigures, 2000);
  } else if (status === 'missing' || status === 'failed') {
    const panel = element('div', items.length ? 'figure-generate' : 'figure-generate figure-empty');
    const label = status === 'missing' ? '生成图片解析' : '重试图片解析';
    if (status === 'failed') {
      panel.append(element('p', figures.error ? 'error' : 'subtext', t(figures.error ?? '部分图片解析未完成。重试只补未完成的图。')));
    }
    panel.append(button(t(label), 'button primary', (event) => startFigureAnalysis(event.currentTarget)));
    readingBody.append(panel);
  } else if (!items.length) {
    readingBody.append(element('p', 'subtext', t('未识别到可解析的论文图片。')));
  }
  for (const [order, figure] of items.entries()) {
    const title = figureTitle(figure, order);
    const card = element('section', 'figure-card');
    card.id = 'figure-' + figure.id;
    const header = element('header');
    const source = { page: figure.page, rects: figure.bounds ? [figure.bounds] : [] };
    const view = button(t('PDF 第 {page} 页', { page: figure.page }), 'source-button', () => revealSource(source, view));
    bindSourceHighlight(view, [source]);
    header.append(figure.label ? renderAnnotatedText(figureParagraphId(figure.id, 'label'), title, annotations, 'h2') :
      element('h2', '', title), view);
    card.append(header);
    if (figure.thumbnail) {
      const image = element('img', 'figure-image');
      image.alt = title;
      image.loading = 'lazy';
      image.src = paperPath() + '/figures/' + figure.id + '.jpg';
      card.append(image);
    }
    if (figure.caption) {
      card.append(renderAnnotatedText(figureParagraphId(figure.id, 'caption'), figure.caption, annotations, 'p', 'figure-caption'));
    }
    if (figure.needsReview) card.append(element('p', 'subtext', t('图注已识别，图版内容待核对。')));
    for (const [key, label] of Object.entries(figureFields)) {
      if (!figure[key]) continue;
      const paragraph = renderAnnotatedText(figureParagraphId(figure.id, key), figure[key], annotations, 'p');
      paragraph.prepend(element('strong', 'figure-label', t(label)));
      card.append(paragraph);
    }
    readingBody.append(card);
  }
}

async function startFigureAnalysis(control) {
  const paperId = state.paper.id;
  control.disabled = true;
  try {
    const figures = await request(paperPath() + '/figures', {});
    if (state.paper?.id === paperId) {
      state.paper.figures = figures;
      if (state.mode === 'figures') renderReading();
    }
  } catch (error) {
    notify(error.message);
  } finally {
    control.disabled = false;
  }
}

async function refreshFigures() {
  if (!state.paper || state.mode !== 'figures') return;
  const paperId = state.paper.id;
  try {
    const figures = await request(paperPath() + '/figures');
    if (state.paper?.id !== paperId || state.mode !== 'figures') return;
    if (figures.status !== state.paper.figures?.status) {
      state.paper.figures = figures;
      renderReading();
      return;
    }
  } catch {
    if (state.paper?.id !== paperId || state.mode !== 'figures') return;
  }
  figureTimer = setTimeout(refreshFigures, 2000);
}

function renderTranslation() {
  clearTimeout(translationTimer);
  const row = element('div', 'translation-controls');
  readingBody.append(row);

  const status = translation?.status;
  if (!status || status === 'generating') {
    row.classList.add('translation-empty');
    const done = translation?.completed ?? 0;
    const total = translation?.total ?? 0;
    row.append(generatingStatus(t(total ? '正在翻译（{done}/{total} 段）' : '正在读取翻译状态…', { done, total }), ''));
    translationTimer = setTimeout(() => updateTranslation(), status ? 2200 : 0);
    return;
  }
  if (status === 'missing' || status === 'failed') {
    row.classList.add('translation-empty');
    const label = status === 'failed' ? '继续翻译' : '翻译全文';
    if (status === 'failed') {
      row.append(element('p', translation.error ? 'error' : 'subtext', t(translation.error ?? '翻译未完成，可从已保存的进度继续。')));
    }
    row.append(button(t(label), 'button primary', async (event) => {
      event.currentTarget.disabled = true;
      await updateTranslation(true);
    }));
    return;
  }
  row.append(button(t('下载 Markdown'), 'button', () => showExport('translation')));
  const annotations = state.paper.annotations.filter((entry) => sameScope(entry, selectionScope()) && retained(entry));
  for (const { page, paragraphs, images } of translation.pages) {
    const section = element('section', 'translation-page');
    section.id = 'translation-page-' + page;
    section.append(element('h2', '', t('PDF 第 {page} 页', { page })));
    for (const [index, paragraph] of paragraphs.entries()) {
      section.append(renderAnnotatedText(translationParagraphId(page, index), paragraph, annotations, 'p'));
    }
    for (const asset of images) {
      const figure = element('figure', 'translation-image');
      const image = element('img');
      image.src = paperPath() + '/translation/images/' + asset.name + '?lang=' + language;
      image.alt = asset.label || t('PDF 第 {page} 页原图', { page });
      image.loading = 'lazy';
      figure.append(image, element('figcaption', '', image.alt));
      section.append(figure);
    }
    readingBody.append(section);
  }
}

async function updateTranslation(start = false) {
  if (!state.paper || state.mode !== 'translation') return;
  const id = state.paper.id;
  const target = language;
  const visible = () => state.paper?.id === id && state.mode === 'translation' && language === target;
  try {
    const result = await request(paperPath() + '/translation?lang=' + target, start ? {} : undefined);
    if (!visible()) return;
    translation = result;
    renderReading();
    if (pendingNoteJump && result.status !== 'generating') {
      const entry = pendingNoteJump;
      pendingNoteJump = undefined;
      revealAnnotation(entry);
    }
  } catch (error) {
    if (!visible()) return;
    translation = { status: 'failed' };
    renderReading();
    notify(error.message);
  }
}

function selectedExports() {
  return exportChoices.filter((input) => input.checked).map((input) => input.value);
}

function exportOptions() {
  const kinds = selectedExports();
  $('export-save').disabled = !kinds.length;
  const hint = $('export-bundle-hint');
  hint.hidden = !kinds.some((kind) => kind !== 'analysis');
  hint.textContent = t(kinds.length > 1
    ? '所选内容及图片将打包为一个 ZIP。'
    : '包含图片时，会同时下载 Markdown 和图片。');
  $('export-error').hidden = true;
}

function showExport(content) {
  for (const input of exportChoices) input.checked = input.value === content;
  exportOptions();
  $('export-dialog').showModal();
}

async function downloadMarkdown(params) {
  const response = await fetch(paperPath() + '/markdown?' + params).catch(() => {
    throw new Error('无法连接本地阅读服务。');
  });
  if (!response.ok) {
    const { error, missing } = await response.json().catch(() => ({}));
    throw new Error((missing ?? [error || '请求失败，请重试。']).join('\n'));
  }
  const name = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''(.+)$/i)?.[1];
  const href = URL.createObjectURL(await response.blob());
  const link = element('a');
  link.href = href;
  link.download = name ? decodeURIComponent(name) : 'document.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function renderAnnotatedText(id, value, annotations, tag = 'div', className = '') {
  const row = element(tag, 'paragraph ' + className);
  row.id = 'paragraph-' + id;
  const text = element('span', 'paragraph-text');
  text.dataset.id = id;
  const entries = annotations.filter((entry) => entry.paragraphId === id && value.slice(entry.start, entry.end) === entry.quote);
  const edges = [...new Set([0, ...entries.flatMap(({ start, end }) => [start, end]), value.length])]
    .sort((a, b) => a - b);
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1];
    const end = edges[i];
    const substring = value.slice(start, end);
    const covering = entries.filter((entry) => entry.start < end && entry.end > start);
    if (!covering.length) {
      text.append(substring);
      continue;
    }
    const notes = covering.filter(({ note }) => note);
    const markedText = element('mark', notes.length ? 'has-note' : '');
    markedText.dataset.annotations = covering.map(({ id }) => id).join(' ');
    const styles = new Set(covering.flatMap(annotationStyles));
    markedText.append(styledText(substring, styles));
    const color = highlightColor(covering.findLast((entry) => entry.highlight)) ?? (notes.length ? defaultHighlightColor : null);
    if (color) markedText.dataset.highlight = color;
    if (notes.length) bindNotePreview(markedText, notes);
    text.append(markedText);
  }
  row.append(text);
  for (const entry of entries) {
    if (entry.note) continue;
    const name = t(entry.highlight ? '高亮' : '文字样式');
    row.append(button(name, 'marker', (event) => selectEntry(entry, event.currentTarget.getBoundingClientRect())));
  }
  return row;
}

function renderParagraph(paragraph, annotations) {
  const row = renderAnnotatedText(paragraph.id, paragraph.text, annotations);
  row.prepend(element('span', 'label', t(paragraph.kind === 'inference' ? 'Codex 推断' : '论文内容')));
  const marker = row.querySelector('.marker');
  const sources = showAnalysisSources ? paragraph.sourceIds.map((id) => state.paper.sources[id]).filter(Boolean) : [];
  if (sources.length) {
    const pages = [...new Set(sources.map(({ page }) => page))].join(languages.get(language).pageSeparator);
    const ref = button(t('出处 {pages}', { pages }), 'source-button',
      () => clickSource(sources, ref));
    ref.setAttribute('aria-label', t('原文出处，第 {pages} 页', { pages }));
    bindSourcePreview(ref, sources);
    row.insertBefore(ref, marker);
    row.addEventListener('pointerenter', () => {
      if (!state.pdfOpen) scheduleSourcePreview(sources, ref);
    });
    row.addEventListener('pointerleave', () => {
      if (!state.pdfOpen) scheduleSourceClose();
    });
  } else if (showAnalysisSources) {
    row.insertBefore(element('span', 'no-source', t('暂无直接出处')), marker);
  }
  return row;
}

function jumpTo(entry) {
  const area = annotationArea(entry);
  if (area === 'translation' && entry.language !== language) switchLanguage(entry.language);
  changeMode(area);
  if (area === 'translation' && (!translation || translation.status === 'generating')) {
    pendingNoteJump = entry;
  } else {
    revealAnnotation(entry);
  }
}

function revealAnnotation(entry) {
  const mark = $('paragraph-' + entry.paragraphId)?.querySelector('mark[data-annotations~="' + entry.id + '"]');
  if (!mark) {
    notify('选区已变化，请重新选中文字。');
    return;
  }
  mark.closest('.paragraph').classList.add('jump');
  mark.scrollIntoView({ behavior: 'instant', block: 'center' });
  selectEntry(entry, mark.getBoundingClientRect());
}

function positionBox(box, rect, bounds) {
  if (!rect) return;
  const left = bounds?.left ?? 0;
  const right = bounds?.right ?? window.innerWidth;
  const top = bounds?.top ?? 0;
  const bottom = bounds?.bottom ?? window.innerHeight;
  box.style.maxWidth = bounds ? Math.max(0, right - left - 16) + 'px' : '';
  box.style.left = Math.max(left + 8, Math.min(rect.left, right - box.offsetWidth - 8)) + 'px';
  const below = rect.bottom + 6;
  const above = rect.top - box.offsetHeight - 6;
  box.style.top = Math.max(top + 8, Math.min(below + box.offsetHeight > bottom - 8 && above >= top + 8 ? above : below,
    bottom - box.offsetHeight - 8)) + 'px';
}

function closeNotePreview(mark) {
  if (mark && mark !== notePreviewAnchor) return;
  notePreviewAnchor = undefined;
  notePreview.hidden = true;
}

function bindNotePreview(mark, notes) {
  function show() {
    if (!selectionBox.hidden || window.getSelection()?.toString()) return;
    closeSource();
    notePreviewAnchor = mark;
    notePreview.replaceChildren(...notes.map(({ note }) => element('p', 'excerpt', note)));
    notePreview.hidden = false;
    positionBox(notePreview, mark.getBoundingClientRect(), $('reading-pane').getBoundingClientRect());
  }
  function open() {
    if (window.getSelection()?.toString()) return;
    selectEntry(notes.at(-1), mark.getBoundingClientRect());
  }
  mark.tabIndex = 0;
  mark.setAttribute('role', 'button');
  mark.setAttribute('aria-label', t('打开笔记') + ' · ' + mark.textContent.slice(0, 50));
  mark.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'touch' && !event.buttons) show();
  });
  mark.addEventListener('pointerleave', () => closeNotePreview(mark));
  mark.addEventListener('focus', () => { if (mark.matches(':focus-visible')) show(); });
  mark.addEventListener('blur', () => closeNotePreview(mark));
  mark.addEventListener('click', open);
  mark.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  });
}

function closeSource() {
  clearTimeout(sourceTimer);
  sourceAnchor = undefined;
  sourceBox.hidden = true;
  clearSourceHighlight();
}

function scheduleSourceClose() {
  clearTimeout(sourceTimer);
  sourceTimer = setTimeout(closeSource, 330);
}

function scheduleSourcePreview(sources, control, fromAnswer) {
  clearTimeout(sourceTimer);
  if (notePreview.hidden && (selectionBox.hidden || fromAnswer) && !window.getSelection()?.toString()) {
    sourceTimer = setTimeout(() => showSource(sources, control, fromAnswer), 280);
  }
}

function bindSourcePreview(control, sources, fromAnswer = false) {
  control.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'touch') scheduleSourcePreview(sources, control, fromAnswer);
  });
  control.addEventListener('pointerleave', () => {
    if (state.pdfOpen || fromAnswer) scheduleSourceClose();
  });
  control.addEventListener('focus', () => {
    if (control.matches(':focus-visible')) showSource(sources, control, fromAnswer);
  });
  control.addEventListener('blur', (event) => {
    if (!sourceBox.contains(event.relatedTarget) && !control.matches(':hover')) scheduleSourceClose();
  });
  bindSourceHighlight(control, sources);
}

function bindSourceHighlight(control, sources) {
  function highlight() {
    if (!state.pdfOpen) return;
    highlightControl = control;
    pdfViewer.highlight(sources);
  }
  control.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'touch') highlight();
  });
  control.addEventListener('focus', () => {
    if (control.matches(':focus-visible')) highlight();
  });
  control.addEventListener('pointerleave', () => clearSourceHighlight(control));
  control.addEventListener('blur', () => clearSourceHighlight(control));
}

function clearSourceHighlight(control) {
  if (control && highlightControl !== control) return;
  highlightControl = undefined;
  pdfViewer.clearHighlight();
}

function clickSource(sources, control, fromAnswer = false) {
  showSource(sources, control, fromAnswer);
  if (state.pdfOpen) revealSource(sources[0], control);
}

function revealSource(source, control) {
  if (!state.pdfOpen) togglePdf(true);
  highlightControl = control;
  pdfViewer.reveal(source);
}

function positionSource() {
  if (sourceBox.hidden) return;
  if (!sourceAnchor?.isConnected) return closeSource();
  const bounds = chatPane.contains(sourceAnchor) ? chatPane.getBoundingClientRect() :
    state.pdfOpen || state.chatOpen ? $('reading-pane').getBoundingClientRect() : undefined;
  const anchor = sourceAnchor.getBoundingClientRect();
  const above = anchor.top - (bounds?.top ?? 0) - 14;
  const below = (bounds?.bottom ?? window.innerHeight) - anchor.bottom - 14;
  sourceBox.style.maxHeight = 'min(64vh, 540px, ' + Math.floor(Math.max(0, above, below)) + 'px)';
  positionBox(sourceBox, anchor, bounds);
}

function showSource(sources, control, fromAnswer = false) {
  if (!control.isConnected) return;
  if (!selectionBox.hidden && !fromAnswer) return;
  closeNotePreview();
  clearTimeout(sourceTimer);
  if (sourceAnchor === control && !sourceBox.hidden) return positionSource();
  hideActionTooltip();
  if (highlightControl !== control) clearSourceHighlight();
  sourceAnchor = control;
  const heading = element('div', 'popover-head');
  heading.append(element('h2', '', t('原文出处')), actionButton('close', t('关闭出处'), 'icon-button', closeSource));
  sourceBox.replaceChildren(heading);
  for (const source of sources) {
    const row = element('div', 'source-preview');
    const view = actionButton('file', t('查看原文'), 'button subtle', () => revealSource(source, view));
    bindSourceHighlight(view, [source]);
    row.append(element('small', '', t('PDF 第 {page} 页', { page: source.page })),
      element('blockquote', 'excerpt', source.text), view);
    sourceBox.append(row);
  }
  sourceBox.hidden = false;
  positionSource();
}

function closeSelection() {
  state.selected = null;
  selectionBox.hidden = true;
}

function setSelection(position, rect, entry, mode = 'menu') {
  closeSource();
  closeNotePreview();
  state.selected = { position, rect, entry, mode };
  renderSelection();
}

function selectEntry(entry, rect) {
  const { paragraphId, start, end, quote, versionId, language } = entry;
  setSelection({ area: annotationArea(entry), paragraphId, start, end, quote, versionId, language },
    rect, entry, entry.note ? 'note' : 'menu');
}

function selectedText() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  const paragraph = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.paragraph');
  const row = paragraph(range.startContainer);
  if (!row || row !== paragraph(range.endContainer) || !readingBody.contains(row)) return;
  const text = row.querySelector('.paragraph-text');
  if (!range.intersectsNode(text)) return;
  const bounds = document.createRange();
  bounds.selectNodeContents(text);
  if (range.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) range.setStart(text, 0);
  if (range.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) range.setEnd(text, text.childNodes.length);
  const prefix = document.createRange();
  prefix.selectNodeContents(text);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  const quote = range.toString();
  const end = start + quote.length;
  if (!quote.trim()) return;
  const paragraphId = text.dataset.id;
  const position = { ...selectionScope(), paragraphId, start, end, quote };
  const entry = state.paper.annotations.find((item) => sameScope(item, position) &&
    item.paragraphId === paragraphId && item.start === start && item.end === end && item.quote === quote);
  setSelection(position, range.getBoundingClientRect(), entry);
}

async function copySelection(selected) {
  try {
    await navigator.clipboard.writeText(selected.position.quote);
  } catch {
    const field = element('textarea', 'clipboard-field');
    const previousFocus = document.activeElement;
    field.value = selected.position.quote;
    field.readOnly = true;
    document.body.append(field);
    let copied;
    try {
      field.select();
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      field.remove();
      previousFocus?.focus({ preventScroll: true });
    }
    if (!copied) {
      notify('无法复制，请使用 Ctrl+C。');
      return;
    }
  }
  if (state.selected === selected) {
    window.getSelection()?.removeAllRanges();
    closeSelection();
  }
  notify('已复制所选文字');
}

function changeSelectionMode(selected, mode) {
  selected.mode = mode;
  selected.palette = null;
  selected.error = '';
  renderSelection();
  selectionBox.querySelector(mode === 'menu' ? '.selection-action' : 'textarea')?.focus({ preventScroll: true });
}

function paletteOption(selected, content, pressed, apply) {
  const option = button('', 'palette-option', apply);
  option.setAttribute('aria-pressed', String(pressed));
  option.disabled = Boolean(selected.pending);
  const check = element('span', 'palette-check', '✓');
  check.setAttribute('aria-hidden', 'true');
  option.append(content, check);
  return option;
}

function renderSelectionMenu(selected) {
  const actions = element('div', 'selection-toolbar');
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', t('选区操作'));
  const palettes = [
    ['highlight', '高亮显示', '高亮颜色', 'highlight'],
    ['styles', '文字样式', '文字样式', 'typography'],
  ].map(([kind, label, group, icon]) => {
    const panel = element('div', 'selection-palette ' + kind + '-palette');
    panel.id = kind + '-palette';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', t(group));
    panel.hidden = selected.palette !== kind;
    const trigger = actionButton(icon, t(label), 'selection-action ' + kind + '-toggle', () => {
      selected.palette = selected.palette === kind ? null : kind;
      for (const menu of palettes) {
        menu.panel.hidden = selected.palette !== menu.kind;
        menu.trigger.setAttribute('aria-expanded', String(!menu.panel.hidden));
      }
      positionBox(selectionBox, selected.rect);
    });
    trigger.setAttribute('aria-controls', panel.id);
    trigger.setAttribute('aria-expanded', String(!panel.hidden));
    trigger.append(element('span', 'palette-arrow'));
    return { kind, panel, trigger };
  });
  const [colors, styles] = palettes.map(({ panel }) => panel);
  const explicitColor = highlightColor(selected.entry);
  const currentColor = explicitColor ?? (selected.entry?.note ? defaultHighlightColor : null);
  for (const [color, label] of Object.entries(highlightColors)) {
    const option = paletteOption(selected, t(label), color === currentColor, () =>
      saveAnnotation(selected, { highlightColor: color }));
    const swatch = element('span', 'color-swatch');
    swatch.dataset.highlight = color;
    option.prepend(swatch);
    colors.append(option);
  }
  if (explicitColor) {
    const remove = button(t(selected.entry.note ? '恢复默认高亮' : '取消高亮'), 'palette-option clear-highlight', () =>
      saveAnnotation(selected, { highlightColor: null }));
    remove.disabled = Boolean(selected.pending);
    colors.append(remove);
  }
  const appliedStyles = annotationStyles(selected.entry);
  for (const [style, label] of Object.entries(textStyles)) {
    const enabled = appliedStyles.includes(style);
    const option = paletteOption(selected, styledText(t(label), [style]), enabled, () =>
      saveAnnotation(selected, { textStyle: { style, enabled: !enabled } }));
    option.dataset.textStyle = style;
    styles.append(option);
  }
  actions.append(
    actionButton('copy', t('复制'), 'selection-action', () => copySelection(selected)),
    actionButton('chat', t('引用选中文字'), 'selection-action', () => attachChatSelection(selected.position)),
    actionButton('note', t('添加笔记'), 'selection-action', () => changeSelectionMode(selected, 'note')),
    ...palettes.map(({ trigger }) => trigger),
  );
  selectionBox.replaceChildren(actions, colors, styles);
  if (selected.error) selectionBox.append(element('p', 'error selection-menu-error', t(selected.error)));
}

function renderSelection() {
  const selected = state.selected;
  if (!selected) return;
  selectionBox.classList.toggle('selection-menu', selected.mode === 'menu');
  if (selected.mode === 'menu') {
    renderSelectionMenu(selected);
    selectionBox.hidden = false;
    positionBox(selectionBox, selected.rect);
    return;
  }
  const { position, entry } = selected;
  const heading = element('div', 'popover-head');
  const title = element('div', 'selection-heading-title');
  const back = actionButton('back', t('返回选区操作'), 'button subtle selection-back', () => changeSelectionMode(selected, 'menu'));
  title.append(back, element('h2', '', t('划线笔记')));
  const close = actionButton('close', t('关闭选区小窗'), 'icon-button', closeSelection);
  heading.append(title, close);
  selectionBox.replaceChildren(heading, element('blockquote', 'excerpt', position.quote));
  const related = state.paper.annotations.filter((item) => sameScope(item, position) &&
    item.id !== entry?.id && item.paragraphId === position.paragraphId &&
    item.start < position.end && item.end > position.start && retained(item));
  for (const item of related) {
    const label = t(item.note ? '相关笔记' : item.highlight ? '相关高亮' : '相关文字样式') + ' · ' + item.quote.slice(0, 25);
    selectionBox.append(button(label, 'marker', () => selectEntry(item, selected.rect)));
  }
  const form = element('form', 'popover-form');
  const field = element('textarea');
  field.maxLength = 8000;
  field.placeholder = t('写下你的想法…');
  field.setAttribute('aria-label', t('笔记内容'));
  field.value = selected.noteDraft ?? entry?.note ?? '';
  field.addEventListener('input', () => { selected.noteDraft = field.value; });
  const send = element('button', 'button primary');
  if (selected.pending) {
    send.textContent = t('处理中…');
    send.disabled = true;
  } else {
    decorateAction(send, 'check', t('保存笔记'));
  }
  form.append(field, send);
  if (selected.error) form.append(element('p', 'error', t(selected.error)));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveAnnotation(selected, { note: field.value });
  });
  selectionBox.append(form);
  selectionBox.hidden = false;
  positionBox(selectionBox, selected.rect);
}

function chatDraft() {
  const id = state.paper.id;
  if (!chatDrafts.has(id)) chatDrafts.set(id, { question: '', references: [], outgoing: null });
  return chatDrafts.get(id);
}

function waitingForAnswer(draft) {
  return Boolean(draft.outgoing && !draft.outgoing.error);
}

function renderChatComposer() {
  const draft = chatDraft();
  if (chatInput.value !== draft.question) chatInput.value = draft.question;
  chatInput.placeholder = t(draft.references.length ? '问问引用的文字…' : '问问这篇文献…');
  $('chat-send').disabled = waitingForAnswer(draft) || !draft.question.trim();
}

function renderChatQuotes(draft) {
  $('chat-quotes').hidden = !draft.references.length;
  const list = $('chat-quote-list');
  list.replaceChildren(...draft.references.map(({ quote }, index) => {
    const row = element('div', 'chat-quote');
    const remove = actionButton('close', t('移除第 {number} 段引用', { number: index + 1 }), 'icon-button', () => {
      draft.references.splice(index, 1);
      renderChatQuotes(draft);
      renderChatComposer();
      (list.children[Math.min(index, list.children.length - 1)]?.querySelector('button') ?? chatInput).focus();
    });
    row.append(element('blockquote', 'excerpt', quote), remove);
    return row;
  }));
}

function renderChatQuestion(question, quotes) {
  const message = element('div', 'chat-message chat-question');
  message.append(element('strong', 'chat-author', t('你')));
  for (const quote of quotes) message.append(element('blockquote', 'excerpt', quote));
  message.append(element('p', '', question));
  return message;
}

async function loadChatWindow() {
  chatWindow = null;
  const result = await request('/api/chat/context-window').catch(() => null);
  if (chatWindow !== null || !(result?.contextWindowTokens > 0)) return;
  chatWindow = result.contextWindowTokens;
  if (state.paper && state.chatOpen) renderChatUsage(state.paper.chat ?? []);
}

function renderChatUsage(messages) {
  const { pdf, usage } = messages.at(-1) ?? {};
  const format = (count) => count.toLocaleString(language);
  const compact = new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 });
  const reported = messages.filter((message) => message.usage?.reportedCalls > 0);
  const total = reported.length ? reported.reduce((sum, message) =>
    sum + message.usage.inputTokens + message.usage.outputTokens, 0) : undefined;
  const contextWindow = chatWindow ?? reported.findLast(({ usage }) => usage.contextWindowTokens > 0)?.usage.contextWindowTokens;
  const context = total !== undefined && contextWindow > 0 ?
    new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(total / contextWindow) : null;
  if (total !== undefined && chatWindow === undefined) loadChatWindow();
  const turn = usage?.reportedCalls ? compact.format(usage.inputTokens + usage.outputTokens) + ' tok' : '—';
  const metric = (text, tooltip, className) => {
    const label = element('span', className, text);
    if (tooltip) label.title = t(tooltip);
    return label;
  };
  $('chat-usage-metrics').replaceChildren(
    metric(t('上下文 {value}', { value: context ?? '—' }), '本篇对话累计 token 除以完整窗口', 'chat-usage-context'),
    metric(t('本轮 {value}', { value: turn }), '本轮输入与输出 token 合计'),
  );
  const toggle = $('chat-usage-toggle');
  toggle.setAttribute('aria-label', t('用量明细'));
  toggle.dataset.tooltip = t('用量明细');
  if (!toggle.firstChild) toggle.append(actionGraphic('eye'));

  const details = $('chat-usage-details');
  details.replaceChildren();
  const show = (text) => details.append(element('p', '', text));
  if (!usage) {
    show(t(messages.length ? '这轮回复没有用量记录。' : '发送问题后显示用量。'));
  }
  if (pdf?.mode === 'none') show(t('原文未读取'));
  else if (pdf?.mode === 'selection') show(t('原文选区附近 · {pages} 页', { pages: format(pdf.pages) }));
  else if (pdf?.mode === 'document') show(t('原文文字层 · {pages}/{total} 页 · {batches} 批', {
    pages: format(pdf.pages), total: format(pdf.totalPages), batches: format(pdf.batches),
  }));
  if (usage && !usage.reportedCalls) {
    show(t('Codex 未返回这轮的用量。'));
  } else if (usage?.reportedCalls) {
    show(t('最近一轮 · {input} 输入 + {output} 输出 token', {
      input: format(usage.inputTokens), output: format(usage.outputTokens),
    }));
    if (usage.reportedCalls < usage.calls) show(t('用量仅统计 {reported}/{calls} 次调用', {
      reported: format(usage.reportedCalls), calls: format(usage.calls),
    }));
  }
  if (context !== null) show(t('上下文 · 本篇累计 {used} / 窗口 {limit} token（{ratio}）', {
    used: format(total), limit: format(contextWindow), ratio: context,
  }));
  else if (total !== undefined) {
    show(t('本篇对话已记录 · {tokens} token', { tokens: format(total) }));
    show(t('上下文窗口上限未报告。'));
  }
}

function renderChat() {
  if (sourceAnchor && chatLog.contains(sourceAnchor)) closeSource();
  const messages = state.paper.chat ?? [];
  const outgoing = chatDraft().outgoing;
  chatLog.replaceChildren();
  if (!messages.length && !outgoing) {
    chatLog.append(element('p', 'subtext', t('可直接提问，也可从选区菜单引用多段文字。')));
  }
  for (const message of messages) {
    const row = element('div', 'turn');
    const question = renderChatQuestion(message.question, chatQuotes(message));
    const answer = element('div', 'chat-message chat-answer');
    const content = element('div', 'chat-answer-content');
    content.innerHTML = chatMarkdown.render(message.text);
    answer.append(element('strong', 'chat-author', 'Codex'), content);
    const sources = message.sourceIds.map((id) => state.paper.sources[id]).filter(Boolean);
    if (sources.length) {
      const ref = actionButton('source', t('回答出处'), 'source-button', () => clickSource(sources, ref, true));
      bindSourcePreview(ref, sources, true);
      answer.append(ref);
    }
    row.append(question, answer);
    chatLog.append(row);
  }
  if (outgoing && !messages.some(({ requestId }) => requestId === outgoing.requestId)) {
    const row = element('div', 'turn');
    const reply = element('div', 'chat-message chat-answer');
    if (outgoing.error) {
      const failure = element('p', 'error', t(outgoing.error));
      failure.setAttribute('role', 'alert');
      reply.classList.add('chat-failure');
      reply.append(failure, button(t('重新发送'), 'button', () => {
        const { question, references, requestId } = outgoing;
        requestChatAnswer({ question, references, requestId });
      }));
    } else {
      reply.append(generatingStatus(t('正在回答…'), 'chat-wait'));
    }
    row.append(renderChatQuestion(outgoing.question, outgoing.references.map(({ quote }) => quote)), reply);
    chatLog.append(row);
  }
  renderChatComposer();
  renderChatQuotes(chatDraft());
  renderChatUsage(messages);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function toggleChat(open) {
  if (open && narrowPanels.matches && state.pdfOpen) togglePdf(false);
  state.chatOpen = open;
  chatPane.hidden = !open;
  $('chat-toggle').setAttribute('aria-pressed', String(open));
  if (open && state.paper) renderChat();
  else if (sourceAnchor && chatPane.contains(sourceAnchor)) closeSource();
  refreshPaneLayout();
  positionSource();
}

function attachChatSelection(reference) {
  const draft = chatDraft();
  const duplicate = draft.references.some((item) => sameScope(item, reference) &&
    item.paragraphId === reference.paragraphId && item.start === reference.start && item.end === reference.end);
  if (reference.quote.length > maxChatQuoteLength) {
    notify('单段引用超过长度限制，请缩短选区。');
    return;
  }
  if (!duplicate && draft.references.length >= maxChatQuotes) {
    notify('每次最多可引用 {count} 段文字。', { count: maxChatQuotes });
    return;
  }
  if (!duplicate) draft.references.push(reference);
  window.getSelection()?.removeAllRanges();
  closeSelection();
  toggleChat(true);
  chatInput.focus({ preventScroll: true });
}

function sendChat(event) {
  event.preventDefault();
  if (!state.paper) return;
  const draft = chatDraft();
  const question = draft.question.trim();
  if (!question || waitingForAnswer(draft)) return;
  const references = draft.references;
  draft.question = '';
  draft.references = [];
  requestChatAnswer({ question, references, requestId: crypto.randomUUID() });
}

async function requestChatAnswer(message) {
  const { id } = state.paper;
  const draft = chatDraft();
  if (waitingForAnswer(draft)) return;
  const visible = () => state.paper?.id === id && state.chatOpen;
  draft.outgoing = message;
  renderChat();
  chatInput.focus({ preventScroll: true });
  try {
    const result = await request('/api/papers/' + id + '/chat', message);
    const contextWindow = result.chat.at(-1)?.usage?.contextWindowTokens;
    if (contextWindow > 0) chatWindow = contextWindow;
    draft.outgoing = null;
    if (state.paper?.id === id) {
      state.paper.chat = result.chat;
      Object.assign(state.paper.sources, result.sources);
    }
  } catch (error) {
    draft.outgoing = { ...message, error: error.message || '请求失败，请重试。' };
  } finally {
    if (visible()) renderChat();
  }
}

async function saveAnnotation(selected, changes) {
  if (selected.pending) return;
  selected.pending = true;
  selected.error = '';
  renderSelection();
  const current = navigation;
  try {
    const versionId = state.paper.version?.id;
    const result = await request(paperPath() + '/annotations', {
      ...selected.position, versionId, anchorId: selected.entry?.id, ...changes,
    });
    if (current !== navigation) return;
    state.paper.annotations = result.paper.annotations;
    selected.entry = result.entry;
    if ('note' in changes) {
      selected.noteDraft = undefined;
      notify('笔记已保存');
    } else if ('highlightColor' in changes) {
      selected.palette = null;
      const color = changes.highlightColor;
      if (color) notify('已应用{color}高亮', { color: t(highlightColors[color]) });
      else notify(result.entry.note ? '已恢复默认高亮' : '已取消高亮');
    } else if ('textStyle' in changes) {
      const { style, enabled } = changes.textStyle;
      notify(enabled ? '已应用{style}' : '已取消{style}', { style: t(textStyles[style]) });
    }
    if (state.selected === selected) window.getSelection()?.removeAllRanges();
    renderReading();
  } catch (error) {
    selected.error = error.message;
  } finally {
    selected.pending = false;
    if (state.selected === selected) {
      renderSelection();
      if ('highlightColor' in changes) selectionBox.querySelector('.highlight-toggle')?.focus({ preventScroll: true });
      if ('textStyle' in changes) {
        selectionBox.querySelector('[data-text-style="' + changes.textStyle.style + '"]')?.focus({ preventScroll: true });
      }
    }
  }
}

function togglePdf(open) {
  if (open && narrowPanels.matches && state.chatOpen) toggleChat(false);
  state.pdfOpen = open;
  $('pdf-pane').hidden = !open;
  $('pdf-toggle').setAttribute('aria-pressed', String(open));
  if (open && state.paper) pdfViewer.show(paperPath() + '/pdf');
  else {
    pdfViewOptions.open = false;
    clearSourceHighlight();
    pdfViewer.hide();
  }
  refreshPaneLayout();
  positionSource();
}

function renderPdfControls({ page, total, flow, columns, zoom, canGoBack, canGoForward, canZoomOut, canZoomIn }) {
  const field = $('pdf-page-input');
  if (field !== document.activeElement) field.value = page ?? '';
  field.disabled = !total;
  $('pdf-page-count').textContent = total ? '/ ' + total : '';
  $('pdf-previous').disabled = !canGoBack;
  $('pdf-next').disabled = !canGoForward;
  $('pdf-zoom-out').disabled = !canZoomOut;
  $('pdf-zoom-in').disabled = !canZoomIn;
  $('pdf-zoom').value = zoom;
  $('pdf-rotate-right').disabled = !total;
  $('pdf-rotate-left').disabled = !total;
  for (const control of pdfViewOptions.querySelectorAll('[data-pdf-flow]')) {
    control.setAttribute('aria-pressed', String(control.dataset.pdfFlow === flow));
  }
  for (const control of pdfViewOptions.querySelectorAll('[data-pdf-columns]')) {
    control.setAttribute('aria-pressed', String(Number(control.dataset.pdfColumns) === columns));
  }
}

function bindPdfControls() {
  const zoom = $('pdf-zoom');
  for (const level of pdfZoomLevels) {
    const option = element('option', '', level + '%');
    option.value = level;
    zoom.append(option);
  }
  zoom.addEventListener('change', () => pdfViewer.setZoom(zoom.value));
  $('pdf-zoom-in').addEventListener('click', () => pdfViewer.zoomBy(1));
  $('pdf-zoom-out').addEventListener('click', () => pdfViewer.zoomBy(-1));
  $('pdf-previous').addEventListener('click', () => pdfViewer.step(-1));
  $('pdf-next').addEventListener('click', () => pdfViewer.step(1));
  $('pdf-rotate-right').addEventListener('click', () => pdfViewer.rotate(1));
  $('pdf-rotate-left').addEventListener('click', () => pdfViewer.rotate(-1));
  for (const control of pdfViewOptions.querySelectorAll('[data-pdf-flow]')) {
    control.addEventListener('click', () => pdfViewer.setFlow(control.dataset.pdfFlow));
  }
  for (const control of pdfViewOptions.querySelectorAll('[data-pdf-columns]')) {
    control.addEventListener('click', () => pdfViewer.setColumns(Number(control.dataset.pdfColumns)));
  }
  const field = $('pdf-page-input');
  function navigate() {
    const text = field.value.trim();
    const page = /^\d+$/.test(text) ? Number(text) : 0;
    if (page && page <= pdfViewer.sheets.length) pdfViewer.goToPage(page);
    else field.value = pdfViewer.activePage;
  }
  field.addEventListener('change', navigate);
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    navigate();
    field.blur();
  });
  $('pdf-scroll').addEventListener('keydown', (event) => {
    if (pdfViewer.flow !== 'paged') return;
    const directions = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 };
    if (!Object.hasOwn(directions, event.key)) return;
    event.preventDefault();
    pdfViewer.step(directions[event.key]);
  });
  pdfViewer.report();
}

$('file-input').addEventListener('change', (event) => {
  upload(event.currentTarget.files[0]);
  event.currentTarget.value = '';
});
const drop = $('drop-zone');
drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('dragging'); });
drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('dragging');
  upload(event.dataTransfer.files[0]);
});
$('library-button').addEventListener('click', () => showLibrary());
$('home-link').addEventListener('click', (event) => {
  event.preventDefault();
  showLibrary(null);
});
$('analysis-settings').addEventListener('click', openPromptDialog);
$('prompt-form').addEventListener('submit', savePromptDialog);
$('prompt-close').addEventListener('click', () => $('prompt-dialog').close());
$('prompt-reset').addEventListener('click', () => {
  const field = $('analysis-prompt');
  field.value = defaultPrompt;
  field.focus();
});
$('prompt-dialog').addEventListener('cancel', (event) => {
  if ($('prompt-save').disabled) event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !state.paper) refreshLibrary(true).catch(() => {});
});
$('create-folder').addEventListener('click', () => openLibraryDialog('create'));
$('show-trash').addEventListener('click', () => {
  $('trash-error').hidden = true;
  renderTrash();
  $('trash-dialog').showModal();
});
$('trash-close').addEventListener('click', () => $('trash-dialog').close());
$('library-form').addEventListener('submit', saveLibraryDialog);
$('bibliography-form').addEventListener('submit', saveBibliographyDialog);
$('bibliography-cancel').addEventListener('click', () => $('bibliography-dialog').close());
$('bibliography-dialog').addEventListener('cancel', (event) => {
  if ($('bibliography-save').disabled) event.preventDefault();
});
$('library-cancel').addEventListener('click', () => $('library-dialog').close());
$('library-dialog').addEventListener('cancel', (event) => {
  if ($('library-save').disabled) event.preventDefault();
});
languageSelect.replaceChildren(...Array.from(languages, ([code, { label }]) => {
  const option = element('option', '', label);
  option.value = code;
  option.lang = code;
  return option;
}));
languageSelect.addEventListener('change', (event) => switchLanguage(event.currentTarget.value));
$('pdf-toggle').addEventListener('click', () => togglePdf(!state.pdfOpen));
$('pdf-close').addEventListener('click', () => togglePdf(false));
bindPdfControls();
$('chat-toggle').addEventListener('click', () => toggleChat(!state.chatOpen));
$('chat-close').addEventListener('click', () => {
  toggleChat(false);
  $('chat-toggle').focus();
});
chatForm.addEventListener('submit', sendChat);
chatInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !$('chat-send').disabled) chatForm.requestSubmit();
});
chatInput.addEventListener('input', () => {
  const draft = chatDraft();
  draft.question = chatInput.value;
  renderChatComposer();
});
chatLog.addEventListener('scroll', () => {
  if (sourceAnchor && chatLog.contains(sourceAnchor)) closeSource();
});
narrowPanels.addEventListener('change', () => {
  if (narrowPanels.matches && state.pdfOpen && state.chatOpen) togglePdf(false);
});
$('versions').addEventListener('change', (event) => loadPaper(state.paper.id, event.currentTarget.value));
$('mode-bar').addEventListener('click', (event) => {
  const mode = event.target.closest('[data-mode]')?.dataset.mode;
  if (mode) changeMode(mode);
});
$('export-button').addEventListener('click', () => {
  showExport(['figures', 'translation'].includes(state.mode) ? state.mode : 'analysis');
});
$('export-contents').addEventListener('change', exportOptions);
$('export-close').addEventListener('click', () => $('export-dialog').close());
$('export-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const kinds = selectedExports();
  if (!kinds.length) return;
  const params = new URLSearchParams();
  for (const kind of kinds) params.append('content', kind);
  if (kinds.includes('analysis') && state.paper.version) {
    params.set('version', state.paper.version.id);
  }
  if (kinds.includes('translation')) params.set('lang', language);
  for (const id of ['notes', 'highlights', 'styles']) {
    if ($('export-' + id).checked) params.set(id, '1');
  }
  const controls = [...event.currentTarget.querySelectorAll('input, button')];
  for (const control of controls) control.disabled = true;
  const errorBox = $('export-error');
  errorBox.hidden = true;
  try {
    await downloadMarkdown(params);
    $('export-dialog').close();
  } catch (error) {
    errorBox.textContent = error.message.split('\n').map((message) => t(message)).join('\n');
    errorBox.hidden = false;
  } finally {
    for (const control of controls) control.disabled = false;
  }
});
$('export-dialog').addEventListener('cancel', (event) => {
  if ($('export-close').disabled) event.preventDefault();
});
sourceBox.addEventListener('pointerenter', () => clearTimeout(sourceTimer));
sourceBox.addEventListener('pointerleave', scheduleSourceClose);
readingBody.addEventListener('pointerup', (event) => {
  if (event.button === 0 && event.target.closest('.paragraph') && !event.target.closest('button')) requestAnimationFrame(selectedText);
});
document.addEventListener('keyup', (event) => { if (event.shiftKey && event.key.startsWith('Arrow')) selectedText(); });
document.addEventListener('keydown', (event) => {
  if (!libraryContextMenu.hidden && event.key === 'Escape') {
    event.preventDefault();
    closeLibraryMenu(true);
    return;
  }
  if (event.key === 'Escape' && pdfViewOptions.open) {
    event.preventDefault();
    pdfViewOptions.open = false;
    pdfViewOptions.querySelector('summary').focus();
    return;
  }
  if (event.key === 'Escape') hideActionTooltip();
  if (event.key === 'Escape' && !$('export-dialog').open) {
    if (!notePreview.hidden) closeNotePreview();
    else if (!sourceBox.hidden) closeSource();
    else if (state.selected?.mode === 'menu' && state.selected.palette) {
      const trigger = selectionBox.querySelector('.selection-action[aria-expanded="true"]');
      trigger.click();
      trigger.focus();
    } else closeSelection();
  }
});
libraryContextMenu.addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...libraryContextMenu.querySelectorAll('[role="menuitem"]')];
  const current = items.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
    (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus({ preventScroll: true });
});
libraryContextMenu.addEventListener('focusout', (event) => {
  if (!libraryContextMenu.contains(event.relatedTarget)) closeLibraryMenu();
});
document.addEventListener('pointerover', (event) => {
  const control = event.target.closest('[data-tooltip]');
  if (control && event.pointerType !== 'touch' && !control.contains(event.relatedTarget)) showActionTooltip(control);
});
document.addEventListener('pointerout', (event) => {
  if (tooltipTarget?.contains(event.target) && !tooltipTarget.contains(event.relatedTarget)) hideActionTooltip();
});
document.addEventListener('focusin', (event) => {
  const control = event.target.closest('[data-tooltip]');
  if (control && control.matches(':focus-visible')) showActionTooltip(control);
});
document.addEventListener('focusout', (event) => {
  if (tooltipTarget === event.target) hideActionTooltip();
});
window.addEventListener('resize', hideActionTooltip);
window.addEventListener('resize', positionSource);
window.addEventListener('resize', () => closeNotePreview());
window.addEventListener('scroll', hideActionTooltip, true);
$('reading-pane').addEventListener('scroll', closeSource);
$('reading-pane').addEventListener('scroll', () => closeNotePreview());
document.addEventListener('pointerdown', (event) => {
  hideActionTooltip();
  if (pdfViewOptions.open && !pdfViewOptions.contains(event.target)) pdfViewOptions.open = false;
  closeNotePreview();
  if (!libraryContextMenu.contains(event.target)) closeLibraryMenu();
  if (!selectionBox.contains(event.target) && !sourceBox.contains(event.target) &&
      !event.target.closest('.marker, #language-select')) closeSelection();
  if (!sourceBox.contains(event.target) && !event.target.closest('.source-button')) closeSource();
});

const route = new URLSearchParams(location.search);
renderLanguage();
try {
  const settings = await request(promptPath);
  showAnalysisSources = settings.showSources !== false;
} catch {
  // The reader starts with its default setting when settings cannot be loaded.
}
if (route.has('paper')) loadPaper(route.get('paper'), route.get('version'));
else showLibrary(route.get('folder'));
setTimeout(watchLibrary, 1800);
