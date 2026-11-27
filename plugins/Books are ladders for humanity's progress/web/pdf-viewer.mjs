import { hasArea, rectangleKey, repairTextRectangles } from './pdf-geometry.mjs';

export const pdfZoomLevels = [25, 33, 50, 67, 75, 100, 125, 150, 200, 250, 300, 400];

export function rotatePdfRect([x, y, width, height], rotation) {
  if (rotation === 90) return [1 - y - height, x, height, width];
  if (rotation === 180) return [1 - x - width, 1 - y - height, width, height];
  if (rotation === 270) return [y, 1 - x - width, height, width];
  return [x, y, width, height];
}

export function enclosingPdfRect(rects) {
  if (!rects?.length) return;
  const left = Math.min(...rects.map(([x]) => x));
  const top = Math.min(...rects.map(([, y]) => y));
  const right = Math.max(...rects.map(([x, , width]) => x + width));
  const bottom = Math.max(...rects.map(([, y, , height]) => y + height));
  return [left, top, right - left, bottom - top];
}

export function pdfLineRects(rects) {
  if (!rects?.length) return [];
  const lines = [];
  for (const rect of rects) {
    if (!hasArea(rect)) continue;
    const [, top, , height] = rect;
    const line = lines.find(({ guide: [, otherTop, , otherHeight] }) => {
      const overlap = Math.min(top + height, otherTop + otherHeight) - Math.max(top, otherTop);
      const centers = Math.abs(top + height / 2 - otherTop - otherHeight / 2);
      return overlap >= Math.min(height, otherHeight) / 2 && centers < Math.max(height, otherHeight) * .65;
    });
    if (line) {
      line.parts.push(rect);
      if (height > line.guide[3]) line.guide = rect;
    } else {
      lines.push({ guide: rect, parts: [rect] });
    }
  }
  return lines.map(({ parts }) => enclosingPdfRect(parts));
}

export class PdfViewer {
  constructor({ scroll, stack, status, translate, onChange }) {
    Object.assign(this, { scroll, stack, status, translate, onChange });
    this.sheets = [];
    this.spreads = [];
    this.evidence = [];
    this.marks = [];
    this.revision = 0;
    this.flow = 'continuous';
    this.columns = 1;
    this.zoom = 'fit-width';
    this.rotation = 0;
    this.activePage = 1;
    this.scale = 0;
    this.scroll.addEventListener('scroll', () => this.schedule(), { passive: true });
    this.scroll.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    new ResizeObserver(() => this.schedule()).observe(this.scroll);
  }

  show(url) {
    if (url !== this.url || this.statusMessage === '无法显示 PDF 原文。') {
      this.reset();
      this.url = url;
      this.load(url);
    }
    this.visible = true;
    this.schedule();
  }

  hide() {
    this.visible = false;
    this.destination = null;
    this.previewOrigin = null;
    this.clearHighlight();
    for (const sheet of this.sheets) this.release(sheet);
  }

  reset() {
    this.hide();
    this.revision++;
    this.loadingTask?.destroy().catch(() => {});
    this.loadingTask = null;
    this.url = null;
    this.sheets = [];
    this.spreads = [];
    this.anchor = null;
    this.activePage = 1;
    this.rotation = 0;
    this.scale = 0;
    this.stack.replaceChildren();
    this.scroll.scrollTo(0, 0);
    this.setStatus('');
    this.report();
  }

  setStatus(message) {
    this.statusMessage = message;
    this.status.hidden = !message;
    this.status.textContent = this.translate(message);
  }

  updateLanguage() {
    this.setStatus(this.statusMessage ?? '');
    for (const { page, node, error } of this.sheets) {
      node.setAttribute('aria-label', this.translate('PDF 第 {page} 页', { page: page.pageNumber }));
      if (error) error.textContent = this.translate('无法显示该页 PDF。');
    }
  }

  async load(url) {
    const revision = this.revision;
    this.setStatus('正在读取原文…');
    try {
      this.pdfModule ??= import('/pdfjs/build/pdf.mjs');
      const pdf = await this.pdfModule;
      if (revision !== this.revision) return;
      pdf.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';
      this.loadingTask = pdf.getDocument({ url, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
        standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/' });
      const document = await this.loadingTask.promise;
      const pages = await Promise.all(Array.from({ length: document.numPages }, (_, index) => document.getPage(index + 1)));
      if (revision !== this.revision) return;
      this.sheets = pages.map((page) => this.createSheet(page));
      this.arrangeSpreads();
      this.setStatus('');
      this.schedule();
    } catch (error) {
      if (revision !== this.revision) return;
      this.setStatus('无法显示 PDF 原文。');
      console.error(error);
    }
  }

  createSheet(page) {
    const size = page.getViewport({ scale: 1 });
    const node = document.createElement('div');
    node.className = 'pdf-sheet';
    node.dataset.page = page.pageNumber;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', this.translate('PDF 第 {page} 页', { page: page.pageNumber }));
    return { page, size, node };
  }

  arrangeSpreads() {
    this.spreads = [];
    for (let index = 0; index < this.sheets.length; index += this.columns) {
      const sheets = this.sheets.slice(index, index + this.columns);
      const node = document.createElement('div');
      node.className = 'pdf-spread';
      node.append(...sheets.map((sheet) => sheet.node));
      this.spreads.push({ sheets, node });
    }
    this.stack.replaceChildren(...this.spreads.map(({ node }) => node));
    this.layoutDirty = true;
  }

  setFlow(flow) {
    if (flow === this.flow) return;
    this.flow = flow;
    this.layoutDirty = true;
    this.report();
    this.schedule();
  }

  setColumns(columns) {
    if (columns === this.columns) return;
    this.columns = columns;
    this.arrangeSpreads();
    this.report();
    this.schedule();
  }

  setZoom(zoom) {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    this.layoutDirty = true;
    this.report();
    this.schedule();
  }

  zoomLevel(direction) {
    const percent = Number(this.zoom) || this.scale * 100;
    return direction > 0 ? pdfZoomLevels.find((level) => level > percent + .1) :
      pdfZoomLevels.findLast((level) => level < percent - .1);
  }

  zoomBy(direction) {
    const level = this.zoomLevel(direction);
    if (level) this.setZoom(String(level));
  }

  handleWheel(event) {
    if (!event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    if (this.sheets.length) this.zoomBy(event.deltaY < 0 ? 1 : -1);
  }

  rotate(direction) {
    this.rotation = (this.rotation + direction * 90 + 360) % 360;
    this.layoutDirty = true;
    this.schedule();
  }

  goToPage(page) {
    if (!Number.isInteger(page) || !this.sheets[page - 1]) {
      this.report();
      return;
    }
    this.clearHighlight();
    this.destination = { page };
    this.schedule();
  }

  spreadIndex(page) {
    return Math.floor((page - 1) / this.columns);
  }

  step(direction) {
    const index = this.spreadIndex(this.destination?.page ?? this.activePage);
    this.goToPage(this.spreads[index + direction]?.sheets[0].page.pageNumber);
  }

  report() {
    const total = this.sheets.length;
    const index = this.spreadIndex(this.activePage);
    this.onChange({ page: total ? this.activePage : null, total, flow: this.flow, columns: this.columns, zoom: this.zoom,
      canGoBack: index > 0, canGoForward: index < this.spreads.length - 1,
      canZoomOut: Boolean(total && this.zoomLevel(-1)), canZoomIn: Boolean(total && this.zoomLevel(1)) });
  }

  dimensions({ size }) {
    return this.rotation % 180 ? { width: size.height, height: size.width } : size;
  }

  currentScale() {
    if (this.zoom !== 'fit-width' && this.zoom !== 'fit-page') return Number(this.zoom) / 100;
    const style = getComputedStyle(this.scroll);
    const width = this.scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = this.scroll.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const gap = parseFloat(getComputedStyle(this.spreads[0].node).columnGap);
    let scale = Infinity;
    for (const { sheets } of this.spreads) {
      const sizes = sheets.map((sheet) => this.dimensions(sheet));
      const available = width - (sizes.length - 1) * gap;
      scale = Math.min(scale, available / sizes.reduce((total, size) => total + size.width, 0));
      if (this.zoom === 'fit-page') scale = Math.min(scale, height / Math.max(...sizes.map((size) => size.height)));
    }
    return Math.max(.01, scale);
  }

  schedule() {
    if (this.frame === undefined && this.visible) {
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.update();
      });
    }
  }

  positionOnPage({ page, rects, y, scrollLeft, scrollTop }, guide) {
    const { node } = this.sheets[page - 1];
    const bounds = enclosingPdfRect(this.sourceRects({ page, rects }));
    const location = bounds && rotatePdfRect(bounds, this.rotation);
    const top = location?.[1] ?? y ?? 0;
    const offset = location || y !== undefined ? guide : 12;
    this.scroll.scrollTop = scrollTop ?? node.offsetTop + node.offsetHeight * top - offset;
    if (scrollLeft !== undefined) this.scroll.scrollLeft = scrollLeft;
    else if (this.scroll.scrollWidth > this.scroll.clientWidth) {
      const left = location?.[0] ?? 0;
      this.scroll.scrollLeft = node.offsetLeft + node.offsetWidth * left - 12;
    }
  }

  previewDestination() {
    if (!this.previewPending) return;
    const targets = this.evidence.flatMap((source) => {
      const rects = this.sourceRects(source).filter(hasArea);
      return this.sheets[source.page - 1] && rects.length ? [{ page: source.page, rects }] : [];
    });
    if (!targets.length) return;
    this.previewPending = false;
    const viewport = this.scroll.getBoundingClientRect();
    for (const { page, rects } of targets) {
      const sheet = this.sheets[page - 1].node.getBoundingClientRect();
      if (sheet.width && sheet.height && rects.some((rect) => {
        const [x, y, width, height] = rotatePdfRect(rect, this.rotation);
        return sheet.left + x * sheet.width < viewport.right && sheet.left + (x + width) * sheet.width > viewport.left &&
          sheet.top + y * sheet.height < viewport.bottom && sheet.top + (y + height) * sheet.height > viewport.top;
      })) return;
    }
    this.previewOrigin ??= { page: this.activePage, scrollTop: this.scroll.scrollTop, scrollLeft: this.scroll.scrollLeft };
    return targets[0];
  }

  update() {
    const width = this.scroll.clientWidth;
    const height = this.scroll.clientHeight;
    if (!this.visible || !width || !height || !this.sheets.length) return;
    const scale = this.layoutDirty || width !== this.viewportWidth || height !== this.viewportHeight ?
      this.currentScale() : this.scale;
    this.viewportWidth = width;
    this.viewportHeight = height;
    const changed = this.layoutDirty || scale !== this.scale;
    const focus = this.destination ?? this.previewDestination() ?? (changed ? this.anchor : null);
    if (focus && this.sheets[focus.page - 1]) this.activePage = focus.page;
    const currentSpread = this.spreads[this.spreadIndex(this.activePage)];
    for (const spread of this.spreads) spread.node.hidden = this.flow === 'paged' && spread !== currentSpread;
    if (changed) {
      for (const sheet of this.sheets) {
        const { width, height } = this.dimensions(sheet);
        sheet.node.style.width = width * scale + 'px';
        sheet.node.style.aspectRatio = width + ' / ' + height;
      }
      this.scale = scale;
      this.layoutDirty = false;
      this.paintHighlight();
    }
    const guide = Math.min(72, height / 4);
    if (focus && this.sheets[focus.page - 1]) this.positionOnPage(focus, guide);
    if (this.destination && this.previewPending) this.schedule();
    this.destination = null;
    const scrollTop = this.scroll.scrollTop;
    const line = scrollTop + guide;
    if (this.flow === 'continuous' && !focus && scrollTop !== this.lastScrollTop) {
      const spread = this.spreads.findLast(({ node }) => node.offsetTop <= line) ?? this.spreads[0];
      if (spread !== currentSpread) this.activePage = spread.sheets[0].page.pageNumber;
    }
    this.lastScrollTop = scrollTop;
    const buffer = height / 2;
    for (const { node, sheets } of this.spreads) {
      const visible = !node.hidden && node.offsetTop + node.offsetHeight >= scrollTop - buffer &&
        node.offsetTop <= scrollTop + height + buffer;
      for (const sheet of sheets) {
        if (visible) this.render(sheet);
        else this.release(sheet);
      }
    }
    const { node } = this.sheets[this.activePage - 1];
    this.anchor = { page: this.activePage, y: Math.max(0, Math.min(1, (line - node.offsetTop) / node.offsetHeight)),
      scrollLeft: this.scroll.scrollLeft };
    this.report();
  }

  async render(sheet) {
    const rotation = (sheet.page.rotate + this.rotation) % 360;
    if (sheet.scale === this.scale && sheet.rotation === rotation) return;
    this.release(sheet);
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const viewport = sheet.page.getViewport({ scale: this.scale, rotation });
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(6_000_000 / (viewport.width * viewport.height)));
    canvas.width = Math.ceil(viewport.width * density);
    canvas.height = Math.ceil(viewport.height * density);
    sheet.scale = this.scale;
    sheet.rotation = rotation;
    sheet.canvas = canvas;
    sheet.node.prepend(canvas);
    try {
      const render = sheet.page.render({ canvasContext: canvas.getContext('2d'), viewport,
        transform: [density, 0, 0, density, 0, 0] });
      sheet.render = render;
      await render.promise;
    } catch (error) {
      if (sheet.canvas !== canvas) return;
      canvas.hidden = true;
      sheet.error = document.createElement('p');
      sheet.error.className = 'pdf-page-error';
      sheet.error.textContent = this.translate('无法显示该页 PDF。');
      sheet.node.append(sheet.error);
      console.error(error);
    } finally {
      if (sheet.canvas === canvas) sheet.render = null;
    }
  }

  release(sheet) {
    if (!sheet.canvas) return;
    sheet.render?.cancel();
    sheet.render = null;
    sheet.canvas.remove();
    sheet.canvas = null;
    sheet.scale = 0;
    sheet.error?.remove();
    sheet.error = null;
    sheet.page.cleanup();
  }

  reveal(source) {
    this.previewPending = false;
    this.previewOrigin = null;
    this.destination = source;
    this.highlight([source]);
    this.schedule();
  }

  preview(sources) {
    this.previewPending = true;
    this.highlight(sources);
    this.schedule();
  }

  highlight(sources) {
    this.evidence = sources;
    this.paintHighlight();
  }

  sourceRects({ page, rects }) {
    if (!rects?.length) return [];
    const sheet = this.sheets[page - 1];
    if (!sheet || !rects.some((rect) => !hasArea(rect))) return rects;
    // Early imports saved zero-height boxes for fonts with missing ascent and descent.
    // Match those boxes back to the original text items without changing any saved source IDs.
    sheet.repairTask ??= sheet.page.getTextContent().then((text) => {
      sheet.rectRepairs = repairTextRectangles(text, sheet.size);
      if (this.sheets[page - 1] === sheet && this.evidence.some((source) => source.page === page)) {
        this.paintHighlight();
        this.schedule();
      }
    }).catch(() => {});
    return sheet.rectRepairs ? rects.map((rect) => sheet.rectRepairs.get(rectangleKey(rect)) ?? rect) : rects;
  }

  paintHighlight() {
    for (const mark of this.marks) mark.remove();
    this.marks = [];
    for (const source of this.evidence) {
      const sheet = this.sheets[source.page - 1]?.node;
      if (!sheet) continue;
      for (const bounds of pdfLineRects(this.sourceRects(source))) {
        const [left, top, width, height] = rotatePdfRect(bounds, this.rotation);
        const box = document.createElement('div');
        box.className = 'pdf-evidence-box';
        box.setAttribute('aria-hidden', 'true');
        Object.assign(box.style, { left: 100 * left + '%', top: 100 * top + '%',
          width: 100 * width + '%', height: 100 * height + '%' });
        sheet.append(box);
        this.marks.push(box);
      }
    }
  }

  clearHighlight() {
    this.previewPending = false;
    if (this.previewOrigin) {
      this.destination = this.previewOrigin;
      this.previewOrigin = null;
      this.schedule();
    }
    this.highlight([]);
  }
}
