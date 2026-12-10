// Product feedback routes: /product-feedback, a note to the Intelli-Link team. Kept apart from handleRoute so they
// can be tested with fakes.
// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createProductFeedbackRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, bodyText) {
    const d = deps();
    const {
      LOG_FILE,
      VERSION,
      attachmentError,
      osRelease,
      osVersion,
      parseBody,
      productFeedbackForm,
      readFile,
      sendProductFeedback,
    } = d;
    if (method === 'GET' && pathname === '/product-feedback') {
      return { status: 200, data: { configured: Boolean(productFeedbackForm()) } };
    }

    if (method === 'POST' && pathname === '/product-feedback') {
      const input = parseBody(bodyText);
      const files = Array.isArray(input?.attachments) ? input.attachments : [];
      const fileError = await attachmentError(files);
      if (fileError) return { status: 400, data: { error: fileError } };
      return sendProductFeedback(
        { ...input, attachments: files },
        {
          endpoint: productFeedbackForm(),
          fetch,
          readAttachment: (path) => readFile(path),
          diagnostics: async () => ({
            version: VERSION,
            os: `${osVersion()} (${osRelease()})`,
            log: await readFile(LOG_FILE, 'utf8').catch(() => ''),
          }),
        },
      );
    }

    return null;
  }

  return { handle };
}
