// The browser preview uses the same companion event stream as the desktop IPC
// path. Fetch is used because EventSource cannot send the local access token.
export async function streamCompanionEvents({ url, token, signal, onEvent, fetchImpl = fetch }) {
  const response = await fetchImpl(url, {
    headers: { 'X-Factory-Token': token, Accept: 'text/event-stream' },
    signal,
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    throw new Error(`Companion event stream unavailable (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      if (buffer.length > 1_000_000) throw new Error('Companion event frame is too large');
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = 'message';
        const data = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
        if (!data.length) continue;
        let payload;
        try { payload = JSON.parse(data.join('\n')); } catch { continue; }
        onEvent(event === 'snapshot-required' ? { event, data: payload } : payload);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
