const layoutKey = 'paper-reader-pane-widths';
const sum = (values) => values.reduce((total, value) => total + value, 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function loadWidths() {
  try {
    const stored = JSON.parse(localStorage.getItem(layoutKey));
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored;
  } catch {
    // Resizing also works when the browser cannot store preferences.
  }
  return {};
}

function defaultWidths(columns, width) {
  const hasPdf = columns.some(({ id }) => id === 'pdf');
  const hasChat = columns.some(({ id }) => id === 'chat');
  const bothSides = hasPdf && hasChat;
  const sizes = {
    index: bothSides ? 140 : hasPdf || hasChat ? 170 : 190,
    pdf: width * (bothSides ? .30 : .43),
    chat: width * (bothSides ? .28 : .30),
  };
  sizes.reading = width - sum(columns.filter(({ id }) => id !== 'reading').map(({ id }) => sizes[id]));
  return columns.map(({ id }) => sizes[id]);
}

export function bindPaneLayout(reader, onResizeStart) {
  const preferences = loadWidths();
  const panes = [
    { id: 'index', element: reader.querySelector('#section-index'), divider: reader.querySelector('#index-divider'), min: 105 },
    { id: 'reading', element: reader.querySelector('#reading-pane'), min: 220 },
    { id: 'pdf', element: reader.querySelector('#pdf-pane'), divider: reader.querySelector('#pdf-divider'), min: 190, overlay: 350 },
    { id: 'chat', element: reader.querySelector('#chat-pane'), divider: reader.querySelector('#chat-divider'), min: 210, overlay: 385 },
  ];
  const controls = panes.filter(({ divider }) => divider);
  let columns = [];
  let overlays = [];
  let width = 0;
  let arrangement = '';
  let drag;

  function refresh() {
    endDrag();
    width = reader.clientWidth;
    if (!width) return;
    const visible = panes.filter(({ element }) => !element.hidden && getComputedStyle(element).display !== 'none');
    columns = visible.filter(({ element }) => getComputedStyle(element).position !== 'fixed').map((pane) => ({ ...pane }));
    overlays = visible.filter((pane) => !columns.some(({ id }) => id === pane.id)).map((pane) => {
      const max = Math.floor(width * .94);
      const min = Math.min(pane.min, max);
      const preferred = preferences['overlay-' + pane.id];
      return { ...pane, min, max, width: clamp(Number.isFinite(preferred) ? preferred : pane.overlay, min, max) };
    });
    arrangement = columns.map(({ id }) => id).join('-');
    const saved = preferences[arrangement];
    const preferred = Array.isArray(saved) && saved.length === columns.length && saved.every((value) => Number.isFinite(value) && value > 0)
      ? saved.map((value) => value * width)
      : defaultWidths(columns, width);
    const minTotal = sum(columns.map(({ min }) => min));
    const factor = Math.min(1, width / minTotal);
    const extra = Math.max(0, width - minTotal);
    const weights = columns.map(({ min }, index) => Math.max(0, preferred[index] - min));
    const weightTotal = sum(weights);
    columns.forEach((pane, index) => {
      pane.min *= factor;
      pane.width = pane.min + extra * (weightTotal ? weights[index] / weightTotal : 1 / columns.length);
    });
    draw();
  }

  function splitFor(pane) {
    const overlay = overlays.find(({ id }) => id === pane.id);
    if (overlay) {
      return { overlay, position: width - overlay.width, min: width - overlay.max, max: width - overlay.min };
    }
    const index = columns.findIndex(({ id }) => id === pane.id);
    if (index < 0) return;
    const boundary = pane.id === 'index' ? index + 1 : index;
    const left = columns[boundary - 1];
    const right = columns[boundary];
    if (!left || !right) return;
    const position = sum(columns.slice(0, boundary).map((column) => column.width));
    return { left, right, position, leftWidth: left.width, rightWidth: right.width,
      min: position - left.width + left.min, max: position + right.width - right.min };
  }

  function draw() {
    reader.style.setProperty('--reader-columns', columns.map((pane) => pane.width + 'px').join(' '));
    for (const pane of overlays) pane.element.style.setProperty('--overlay-width', pane.width + 'px');
    for (const pane of controls) {
      const handle = pane.divider;
      const split = splitFor(pane);
      handle.hidden = !split;
      if (!split) continue;
      handle.classList.toggle('overlay-divider', Boolean(split.overlay));
      handle.style.setProperty('--divider-position', split.position + 'px');
      handle.setAttribute('aria-controls', split.overlay ? pane.element.id : split.left.element.id + ' ' + split.right.element.id);
      handle.setAttribute('aria-valuemin', String(Math.round(split.min)));
      handle.setAttribute('aria-valuemax', String(Math.round(split.max)));
      handle.setAttribute('aria-valuenow', String(Math.round(split.position)));
    }
  }

  function move(split, target) {
    const position = clamp(target, split.min, split.max);
    if (split.overlay) split.overlay.width = width - position;
    else {
      const delta = position - split.position;
      split.left.width = split.leftWidth + delta;
      split.right.width = split.rightWidth - delta;
    }
    draw();
  }

  function remember(split) {
    if (split.overlay) preferences['overlay-' + split.overlay.id] = split.overlay.width;
    else preferences[arrangement] = columns.map((pane) => pane.width / width);
    try {
      localStorage.setItem(layoutKey, JSON.stringify(preferences));
    } catch {
      // The current layout remains usable without persistent storage.
    }
  }

  function endDrag(event) {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const { split, handle, pointerId } = drag;
    drag = undefined;
    remember(split);
    reader.classList.remove('resizing');
    handle.classList.remove('dragging');
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  }

  for (const pane of controls) {
    const handle = pane.divider;
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      const split = splitFor(pane);
      if (!split) return;
      event.preventDefault();
      onResizeStart();
      drag = { split, handle, pointerId: event.pointerId, x: event.clientX };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging');
      reader.classList.add('resizing');
    });
    handle.addEventListener('pointermove', (event) => {
      if (drag && drag.pointerId === event.pointerId) move(drag.split, drag.split.position + event.clientX - drag.x);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, endDrag);
    handle.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const split = splitFor(pane);
      if (!split) return;
      event.preventDefault();
      onResizeStart();
      const step = event.key === 'ArrowLeft' ? -24 : 24;
      move(split, event.key === 'Home' ? split.min : event.key === 'End' ? split.max : split.position + step);
      remember(split);
    });
  }
  new ResizeObserver(refresh).observe(reader);
  return refresh;
}
