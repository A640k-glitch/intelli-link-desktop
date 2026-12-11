const assets = new URL('./vendor/workspace-pdf/', import.meta.url);
const maxCanvasPixels = 12_000_000;

function action(label, text) {
  const button = document.createElement('button');
  button.className = 'workspace-button';
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.textContent = text;
  button.disabled = true;
  return button;
}

export function mountPdfPreview(host, { bytes, path }) {
  const root = document.createElement('div');
  root.className = 'workspace-pdf';
  const toolbar = document.createElement('div');
  toolbar.className = 'workspace-pdf-controls';
  toolbar.setAttribute('aria-label', 'PDF page controls');
  const previous = action('Previous page', 'Previous');
  const next = action('Next page', 'Next');
  const zoomOut = action('Zoom out', '−');
  const zoomIn = action('Zoom in', '+');
  const status = document.createElement('span');
  status.className = 'workspace-pdf-count';
  status.setAttribute('role', 'status');
  status.textContent = 'Loading PDF…';
  toolbar.append(previous, next, status, zoomOut, zoomIn);
  const viewport = document.createElement('div');
  viewport.className = 'workspace-pdf-surface';
  root.append(toolbar, viewport);
  host.replaceChildren(root);

  let disposed = false;
  let requestId = 0;
  let loadingTask;
  let documentHandle;
  let rendering;
  let number = 1;
  let zoom = 1;

  async function renderPage() {
    if (!documentHandle || disposed) return;
    const id = ++requestId;
    const pageNumber = number;
    const zoomLevel = zoom;
    rendering?.cancel();
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === documentHandle.numPages;
    zoomOut.disabled = zoomLevel <= 0.5;
    zoomIn.disabled = zoomLevel >= 2.5;
    try {
      const page = await documentHandle.getPage(pageNumber);
      if (disposed || id !== requestId) return;
      const natural = page.getViewport({ scale: 1 });
      const width = Math.max(100, viewport.clientWidth - 24);
      const scale = Math.min(1.5, width / natural.width) * zoomLevel;
      const box = page.getViewport({ scale });
      const density = Math.min(devicePixelRatio || 1, Math.sqrt(maxCanvasPixels / (box.width * box.height)));
      const canvas = document.createElement('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${path.split('/').at(-1)}, page ${pageNumber} of ${documentHandle.numPages}`);
      canvas.width = Math.max(1, Math.floor(box.width * density));
      canvas.height = Math.max(1, Math.floor(box.height * density));
      canvas.style.width = `${Math.floor(box.width)}px`;
      canvas.style.height = `${Math.floor(box.height)}px`;
      const transform = [density, 0, 0, density, 0, 0];
      rendering = page.render({ canvas, viewport: box, transform });
      await rendering.promise;
      if (disposed || id !== requestId) return;
      viewport.replaceChildren(canvas);
      status.textContent = `Page ${pageNumber} of ${documentHandle.numPages}`;
    } catch (error) {
      if (!disposed && id === requestId && error.name !== 'RenderingCancelledException') {
        viewport.replaceChildren();
        status.textContent = 'This page could not be displayed.';
      }
    }
  }

  const observer = new ResizeObserver(() => {
    void renderPage();
  });
  observer.observe(viewport);
  previous.addEventListener('click', () => {
    number -= 1;
    void renderPage();
  });
  next.addEventListener('click', () => {
    number += 1;
    void renderPage();
  });
  zoomOut.addEventListener('click', () => {
    zoom = Math.max(0.5, zoom - 0.25);
    void renderPage();
  });
  zoomIn.addEventListener('click', () => {
    zoom = Math.min(2.5, zoom + 0.25);
    void renderPage();
  });

  void (async () => {
    try {
      const pdf = await import('./vendor/workspace-pdf/pdf.js');
      if (disposed) return;
      pdf.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.js', assets).href;
      loadingTask = pdf.getDocument({
        data: bytes,
        cMapUrl: new URL('cmaps/', assets).href,
        cMapPacked: true,
        standardFontDataUrl: new URL('standard_fonts/', assets).href,
        wasmUrl: new URL('decoders/', assets).href,
        useWasm: false,
        isEvalSupported: false,
        enableXfa: false,
      });
      documentHandle = await loadingTask.promise;
      if (!disposed) await renderPage();
    } catch (error) {
      if (!disposed) {
        status.textContent =
          error.name === 'PasswordException'
            ? 'Password-protected PDFs need a dedicated PDF reader.'
            : 'This PDF could not be displayed.';
      }
    }
  })();

  return {
    destroy() {
      disposed = true;
      observer.disconnect();
      rendering?.cancel();
      void loadingTask?.destroy().catch(() => {});
      root.remove();
    },
  };
}
