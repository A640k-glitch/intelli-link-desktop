import { marked } from './vendor/marked.esm.js';
import DOMPurify from './vendor/purify.es.js';

const pdfAssets = new URL('./vendor/workspace-pdf/', import.meta.url);
const MAX_CANVAS_PIXELS = 12_000_000;
const MIN_SCALE = 0.5;
const MAX_SCALE = 3.5;

const PREVIEW_EXTS = new Set([
  '.pdf',
  '.docx',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.bmp',
  '.avif',
  '.ico',
]);
const TEXT_EXTS = new Set(['.md', '.markdown', '.txt']);

export function isReadableDocPath(path) {
  if (typeof path !== 'string') return false;
  const clean = path.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, '');
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = clean.slice(dot).toLowerCase();
  return PREVIEW_EXTS.has(ext) || TEXT_EXTS.has(ext);
}

export function uniqueCandidateCwds(primary, fallbacks = []) {
  const seen = new Set();
  const list = [];
  for (const raw of [primary, ...(Array.isArray(fallbacks) ? fallbacks : [])]) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(trimmed);
  }
  return list;
}

function fileExtension(path) {
  const clean = String(path || '')
    .trim()
    .replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, '');
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot).toLowerCase() : '';
}

function decodeBase64Bytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function renderDocxRuns(parent, runs) {
  for (const run of runs || []) {
    const text = typeof run?.text === 'string' ? run.text : '';
    if (!text) continue;
    let node = document.createTextNode(text);
    if (run.strike) {
      const del = document.createElement('del');
      del.append(node);
      node = del;
    }
    if (run.underline) {
      const u = document.createElement('u');
      u.append(node);
      node = u;
    }
    if (run.italic) {
      const em = document.createElement('em');
      em.append(node);
      node = em;
    }
    if (run.bold) {
      const strong = document.createElement('strong');
      strong.append(node);
      node = strong;
    }
    parent.append(node);
  }
}

function renderDocxBlocks(blocks) {
  const sheet = document.createElement('article');
  sheet.className = 'doc-reader-sheet';
  for (const block of blocks || []) {
    if (block.type === 'heading') {
      const level = Math.min(6, Math.max(1, Number(block.level) || 1));
      const h = document.createElement(`h${level}`);
      renderDocxRuns(h, block.runs);
      sheet.append(h);
    } else if (block.type === 'paragraph') {
      const p = document.createElement('p');
      renderDocxRuns(p, block.runs);
      sheet.append(p);
    } else if (block.type === 'list') {
      const ul = document.createElement('ul');
      for (const itemRuns of block.items || []) {
        const li = document.createElement('li');
        renderDocxRuns(li, itemRuns);
        ul.append(li);
      }
      sheet.append(ul);
    } else if (block.type === 'table') {
      const table = document.createElement('table');
      const tbody = document.createElement('tbody');
      (block.rows || []).forEach((row, rowIndex) => {
        const tr = document.createElement('tr');
        for (const cellRuns of row || []) {
          const cell = document.createElement(rowIndex === 0 ? 'th' : 'td');
          renderDocxRuns(cell, cellRuns);
          tr.append(cell);
        }
        tbody.append(tr);
      });
      table.append(tbody);
      sheet.append(table);
    }
  }
  if (!sheet.childElementCount) {
    const empty = document.createElement('p');
    empty.textContent = 'This document is empty.';
    sheet.append(empty);
  }
  return sheet;
}

function renderMarkdownSheet(text) {
  const sheet = document.createElement('article');
  sheet.className = 'doc-reader-sheet';
  const rawHtml = typeof marked?.parse === 'function' ? marked.parse(text) : '';
  if (rawHtml && typeof DOMPurify?.sanitize === 'function') {
    sheet.innerHTML = DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [
        'p',
        'br',
        'a',
        'strong',
        'em',
        'del',
        'u',
        'code',
        'pre',
        'blockquote',
        'ul',
        'ol',
        'li',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
        'hr',
      ],
      ALLOWED_ATTR: ['href', 'title', 'start'],
    });
    for (const a of sheet.querySelectorAll('a[href]')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  } else {
    const pre = document.createElement('pre');
    pre.className = 'doc-reader-plain';
    pre.textContent = text;
    sheet.append(pre);
  }
  return sheet;
}

function renderPlainSheet(text) {
  const sheet = document.createElement('article');
  sheet.className = 'doc-reader-sheet';
  const pre = document.createElement('pre');
  pre.className = 'doc-reader-plain';
  pre.textContent = text;
  sheet.append(pre);
  return sheet;
}

async function mountPdfPages(container, bytes, path, signal, onLayout) {
  const wrap = document.createElement('div');
  wrap.className = 'doc-reader-pdf';
  container.replaceChildren(wrap);

  const pdf = await import('./vendor/workspace-pdf/pdf.js');
  if (signal.aborted) return null;
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.js', pdfAssets).href;
  const loadingTask = pdf.getDocument({
    data: bytes,
    cMapUrl: new URL('cmaps/', pdfAssets).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', pdfAssets).href,
    wasmUrl: new URL('decoders/', pdfAssets).href,
    useWasm: false,
    isEvalSupported: false,
    enableXfa: false,
  });

  const cleanup = () => {
    void loadingTask.destroy().catch(() => {});
  };
  signal.addEventListener('abort', cleanup, { once: true });

  const doc = await loadingTask.promise;
  if (signal.aborted) return cleanup;
  const targetWidth = Math.min(820, Math.max(320, window.innerWidth - 160));
  const filename = path.split('/').at(-1) || 'document.pdf';

  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    if (signal.aborted) break;
    const page = await doc.getPage(pageNumber);
    if (signal.aborted) break;
    const natural = page.getViewport({ scale: 1 });
    const baseScale = targetWidth / natural.width;
    const viewport = page.getViewport({ scale: baseScale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const density = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${filename}, page ${pageNumber} of ${doc.numPages}`);
    canvas.width = Math.max(1, Math.floor(viewport.width * density));
    canvas.height = Math.max(1, Math.floor(viewport.height * density));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    wrap.append(canvas);
    const task = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
    await task.promise;
    if (!signal.aborted) onLayout();
  }
  return cleanup;
}

let activeReader = null;

function createReaderDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'doc-reader';
  dialog.setAttribute('aria-label', 'Document reader');

  const viewport = document.createElement('div');
  viewport.className = 'doc-reader-viewport';

  const frame = document.createElement('div');
  frame.className = 'doc-reader-frame';

  const content = document.createElement('div');
  content.className = 'doc-reader-content';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'doc-reader-close';
  closeBtn.setAttribute('aria-label', 'Close document');
  closeBtn.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"/></svg>';

  frame.append(content, closeBtn);
  viewport.append(frame);
  dialog.append(viewport);
  document.body.append(dialog);

  let scale = 1;
  let targetScale = 1;
  let zoomRaf = 0;
  let abortController = null;
  let globalListenersAttached = false;
  let lastTouchDist = 0;

  function applyScale(nextScale) {
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    if (Math.abs(clamped - scale) < 0.0004) return;
    const prevScale = scale;
    const centerY = viewport.scrollTop + viewport.clientHeight / 2;
    const ratioY = centerY / prevScale;

    scale = clamped;
    content.style.zoom = Math.abs(scale - 1) < 0.0005 ? '' : String(scale);
    dialog.dataset.zoom = scale.toFixed(3);

    viewport.scrollTop = Math.max(0, ratioY * scale - viewport.clientHeight / 2);
  }

  function animateZoomTo(nextTarget) {
    targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextTarget));
    if (zoomRaf) return;
    const step = () => {
      const diff = targetScale - scale;
      if (Math.abs(diff) < 0.004) {
        applyScale(targetScale);
        zoomRaf = 0;
        return;
      }
      applyScale(scale + diff * 0.34);
      zoomRaf = requestAnimationFrame(step);
    };
    zoomRaf = requestAnimationFrame(step);
  }

  function setImmediateScale(nextScale) {
    if (zoomRaf) {
      cancelAnimationFrame(zoomRaf);
      zoomRaf = 0;
    }
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    targetScale = clamped;
    applyScale(clamped);
  }

  function resetZoom() {
    animateZoomTo(1);
  }

  // Capture-phase window listeners while reader is open so browser/app zoom NEVER triggers.
  function onGlobalWheel(event) {
    if (!dialog.open) return;
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const factor = Math.exp(-delta * 0.0045);
    if (Math.abs(delta) < 25) {
      setImmediateScale(scale * factor);
    } else {
      animateZoomTo(targetScale * factor);
    }
  }

  function onGlobalKeydown(event) {
    if (!dialog.open) return;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === '0' && (mod || !event.altKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      resetZoom();
    } else if ((event.key === '+' || event.key === '=') && (mod || !event.altKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      animateZoomTo(targetScale * 1.18);
    } else if ((event.key === '-' || event.key === '_') && (mod || !event.altKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      animateZoomTo(targetScale / 1.18);
    }
  }

  function touchDistance(touches) {
    if (touches.length < 2) return 0;
    return Math.hypot(touches[1].clientX - touches[0].clientX, touches[1].clientY - touches[0].clientY);
  }

  function onTouchStart(event) {
    if (!dialog.open || event.touches.length < 2) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    lastTouchDist = touchDistance(event.touches);
  }

  function onTouchMove(event) {
    if (!dialog.open || event.touches.length < 2) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const dist = touchDistance(event.touches);
    if (dist > 4 && lastTouchDist > 4) {
      setImmediateScale(scale * (dist / lastTouchDist));
    }
    lastTouchDist = dist;
  }

  function onTouchEnd(event) {
    if (event.touches.length < 2) lastTouchDist = 0;
  }

  function onGesture(event) {
    if (!dialog.open) return;
    event.preventDefault();
  }

  function attachGlobalZoomTrap() {
    if (globalListenersAttached) return;
    globalListenersAttached = true;
    window.addEventListener('wheel', onGlobalWheel, { capture: true, passive: false });
    window.addEventListener('keydown', onGlobalKeydown, { capture: true });
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('gesturestart', onGesture, { capture: true, passive: false });
    window.addEventListener('gesturechange', onGesture, { capture: true, passive: false });
  }

  function detachGlobalZoomTrap() {
    if (!globalListenersAttached) return;
    globalListenersAttached = false;
    window.removeEventListener('wheel', onGlobalWheel, { capture: true });
    window.removeEventListener('keydown', onGlobalKeydown, { capture: true });
    window.removeEventListener('touchstart', onTouchStart, { capture: true });
    window.removeEventListener('touchmove', onTouchMove, { capture: true });
    window.removeEventListener('touchend', onTouchEnd, { capture: true });
    window.removeEventListener('touchcancel', onTouchEnd, { capture: true });
    window.removeEventListener('gesturestart', onGesture, { capture: true });
    window.removeEventListener('gesturechange', onGesture, { capture: true });
  }

  function cleanupSession() {
    if (zoomRaf) {
      cancelAnimationFrame(zoomRaf);
      zoomRaf = 0;
    }
    detachGlobalZoomTrap();
    abortController?.abort();
    abortController = null;
    lastTouchDist = 0;
  }

  function closeReader() {
    cleanupSession();
    if (dialog.open) dialog.close();
  }

  closeBtn.addEventListener('click', closeReader);

  // Clicking the blurred backdrop outside the document closes the reader.
  viewport.addEventListener('click', (event) => {
    if (event.target === viewport || event.target === frame) closeReader();
  });

  dialog.addEventListener('close', cleanupSession);

  content.addEventListener('dblclick', () => {
    resetZoom();
  });

  return {
    dialog,
    open: async ({ cwd, path, api, fallbackCwds = [] }) => {
      cleanupSession();
      abortController = new AbortController();
      const { signal } = abortController;

      scale = 1;
      targetScale = 1;
      content.style.zoom = '';
      dialog.dataset.zoom = '1.000';
      dialog.dataset.docPath = path;
      dialog.dataset.state = 'loading';

      const status = document.createElement('div');
      status.className = 'doc-reader-status';
      const baseName =
        String(path || '')
          .split(/[\\/]/)
          .filter(Boolean)
          .at(-1) || 'document';
      status.textContent = `Opening ${baseName}…`;
      content.replaceChildren(status);

      if (!dialog.open) dialog.showModal();
      attachGlobalZoomTrap();
      viewport.scrollTop = 0;
      viewport.scrollLeft = 0;

      const roots = uniqueCandidateCwds(cwd, fallbackCwds);
      const fetchAcrossRoots = async (route) => {
        let lastError = null;
        for (const root of roots) {
          if (signal.aborted) return null;
          const query = new URLSearchParams({ cwd: root, path });
          try {
            return await api(`/workspace/${route}?${query.toString()}`);
          } catch (error) {
            lastError = error;
            if (error?.status !== 404) throw error;
          }
        }
        throw lastError || new Error('File not found in this workspace.');
      };

      const ext = fileExtension(path);
      try {
        if (PREVIEW_EXTS.has(ext)) {
          const data = await fetchAcrossRoots('preview');
          if (signal.aborted || !data) return;

          if (data.mime === 'application/pdf') {
            dialog.dataset.state = 'ready';
            await mountPdfPages(content, decodeBase64Bytes(data.data), path, signal, () => {});
            return;
          }
          if (data.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
            dialog.dataset.state = 'ready';
            content.replaceChildren(renderDocxBlocks(data.blocks));
            return;
          }
          if (data.mime?.startsWith('image/') && data.data) {
            dialog.dataset.state = 'ready';
            const img = document.createElement('img');
            img.className = 'doc-reader-image';
            img.alt = baseName;
            img.src = `data:${data.mime};base64,${data.data}`;
            content.replaceChildren(img);
            return;
          }
        }

        if (TEXT_EXTS.has(ext)) {
          const data = await fetchAcrossRoots('file');
          if (signal.aborted || !data) return;
          const text =
            typeof data?.content === 'string' ? data.content : typeof data?.text === 'string' ? data.text : '';
          dialog.dataset.state = 'ready';
          content.replaceChildren(ext === '.txt' ? renderPlainSheet(text) : renderMarkdownSheet(text));
          return;
        }

        throw new Error('This document type cannot be opened in the reader.');
      } catch (error) {
        if (signal.aborted) return;
        dialog.dataset.state = 'error';
        const card = document.createElement('div');
        card.className = 'doc-reader-error-card';
        card.setAttribute('role', 'alert');

        const head = document.createElement('div');
        head.className = 'doc-reader-error-head';
        head.innerHTML =
          '<span class="doc-reader-error-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".75" fill="currentColor" stroke="none"/></svg></span>';
        const title = document.createElement('strong');
        title.textContent = 'Could not open document';
        head.append(title);

        const msg = document.createElement('p');
        msg.className = 'doc-reader-error-msg';
        msg.textContent = error?.message || 'File not found in this workspace.';

        const pathChip = document.createElement('code');
        pathChip.className = 'doc-reader-error-path';
        pathChip.textContent = String(path || '');
        pathChip.title = String(path || '');

        const actions = document.createElement('div');
        actions.className = 'doc-reader-error-actions';
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'doc-reader-error-close';
        dismiss.textContent = 'Close';
        dismiss.addEventListener('click', closeReader);
        actions.append(dismiss);

        card.append(head, msg);
        if (path) card.append(pathChip);
        card.append(actions);
        content.replaceChildren(card);
        dismiss.focus();
      }
    },
    close: closeReader,
  };
}

export function openDocReader({ cwd, path, api, fallbackCwds = [] }) {
  if (!activeReader) activeReader = createReaderDialog();
  return activeReader.open({ cwd, path, api, fallbackCwds });
}

export function closeDocReader() {
  activeReader?.close();
}

export function isDocReaderOpen() {
  return Boolean(activeReader?.dialog?.open);
}
