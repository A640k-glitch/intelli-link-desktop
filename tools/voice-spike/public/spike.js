// Phase 0 voice spike. Throwaway on purpose: one page, no build step, no
// persistence, fake app state. The point is to measure the Gemini Live pipe
// and decide the production shape.
const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';

const ids = [
  'status', 'hint', 'model', 'voice', 'language', 'patience', 'ptt', 'proactive',
  'connect', 'disconnect', 'mute', 'test-line', 'timer', 'in-level', 'out-level',
  'ptt-wrap', 'ptt-button', 'you-transcript', 'agent-transcript', 'confirm-chip',
  'confirm-text', 'confirm-yes', 'confirm-no', 'text-form', 'text-input', 'text-send',
  'fake-view', 'fake-chat', 'fake-run', 'fake-theme', 'fake-sent', 'metrics',
  'copy-metrics', 'log', 'clear-log',
];
const key = (id) => id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const els = Object.fromEntries(ids.map((id) => [key(id), document.getElementById(id)]));

const app = {
  ws: null,
  audio: null,
  stream: null,
  capture: null,
  micSource: null,
  micSink: null,
  connected: false,
  connecting: false,
  state: 'idle',
  muted: false,
  pttMode: false,
  pttHeld: false,
  model: '',
  voice: '',
  language: '',
  token: null,
  startedAt: 0,
  connectStartedAt: 0,
  timer: null,
  metricsTimer: null,
  connectTimeout: null,
  outDecay: null,
  sessionHandle: '',
  usage: null,
  lastUsageTotal: 0,
  playSources: new Set(),
  nextPlayTime: 0,
  lastSpeechEnd: 0,
  firstAudioRecorded: true,
  localSpeech: false,
  localLastLoud: 0,
  bargeStart: 0,
  latencies: [],
  bargeLatencies: [],
  confirmations: new Map(),
  confirmSeq: 0,
  pendingConfirm: null,
  logLines: [],
  youText: '',
  agentText: '',
  interimInput: '',
  fake: {
    view: 'Runs',
    chat: 'auth-fix',
    run: 'failed: login test timed out waiting for redirect',
    theme: 'dark',
  },
  metrics: {
    tokenMs: 0,
    setupMs: 0,
    mintMs: 0,
    chunksIn: 0,
    bytesIn: 0,
    chunksOut: 0,
    bytesOut: 0,
    turns: 0,
    toolCalls: 0,
    errors: 0,
  },
};

function setState(next) {
  app.state = next;
  els.status.dataset.state = next;
  els.status.textContent = next;
}

function log(kind, message, data) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  let suffix = '';
  if (data !== undefined) {
    try { suffix = ' ' + JSON.stringify(data); } catch { suffix = ''; }
  }
  app.logLines.push(`${time}  ${kind.padEnd(7)} ${message}${suffix}`);
  if (app.logLines.length > 200) app.logLines.splice(0, app.logLines.length - 200);
  els.log.textContent = app.logLines.join('\n');
  els.log.scrollTop = els.log.scrollHeight;
}

function hint(text) {
  els.hint.textContent = text;
}

function round(value) {
  return Math.round(value);
}

function stats(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  return {
    n: sorted.length,
    min: round(sorted[0]),
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted[sorted.length - 1]),
  };
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function mimeRate(mime) {
  const match = /rate=(\d+)/.exec(mime || '');
  return match ? Number(match[1]) : 24000;
}

function stateSummary() {
  return [
    `view=${app.fake.view}`,
    `active chat=${app.fake.chat}`,
    `run=${app.fake.run}`,
    `theme=${app.fake.theme}`,
  ].join('; ');
}

function systemPrompt() {
  return `You are the Intelli-Link voice operator in a Phase 0 technical spike. The app state is simulated, but behave as if it were real.

Rules:
- Reply in one or two short spoken sentences. No markdown, no lists.
- Before answering questions about what the user sees or what is running, call get_app_state.
- When the user asks you to send a prompt to an agent, call send_prompt. It returns needsConfirmation: read the target and prompt back and ask. Call resolve_confirmation only after a clear yes or no. Never claim success before the tool response says ok.
- Cosmetic changes like theme do not need confirmation; call set_cosmetic.
- If the user corrects themselves mid-sentence, follow the final intent and do not act on the abandoned request.
- If you do not know, say so.

Current simulated state: ${stateSummary()}.`;
}

function functionDeclarations() {
  return [
    {
      name: 'get_app_state',
      description: 'Read the current Intelli-Link view, active chat, run and theme. Call this before answering questions about what the user is seeing or what is running.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'open_chat',
      description: 'Open an existing chat by title and make it the active chat.',
      parameters: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING', description: 'Chat title to open.' } },
        required: ['title'],
      },
    },
    {
      name: 'send_prompt',
      description: 'Send a prompt to an agent in a chat. Always returns needsConfirmation for this spike; the user must confirm before resolve_confirmation.',
      parameters: {
        type: 'OBJECT',
        properties: {
          target: { type: 'STRING', description: 'Chat title or agent name.' },
          prompt: { type: 'STRING', description: 'The exact prompt to send.' },
        },
        required: ['target', 'prompt'],
      },
    },
    {
      name: 'resolve_confirmation',
      description: 'Approve or deny a pending send_prompt confirmation by id. Call only after the user clearly says yes or no.',
      parameters: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', description: 'The confirmation id returned by send_prompt.' },
          decision: { type: 'STRING', enum: ['approve', 'deny'] },
        },
        required: ['id', 'decision'],
      },
    },
    {
      name: 'set_cosmetic',
      description: 'Change a cosmetic setting such as the theme. No confirmation needed.',
      parameters: {
        type: 'OBJECT',
        properties: { theme: { type: 'STRING', enum: ['light', 'dark'] } },
        required: ['theme'],
      },
    },
  ];
}

function buildSetup() {
  const vad = {
    prefixPaddingMs: 300,
    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
    endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
    silenceDurationMs: Number(els.patience.value),
  };
  if (app.pttMode) vad.disabled = true;
  const setup = {
    model: `models/${app.model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: app.voice } },
        ...(app.language ? { languageCode: app.language } : {}),
      },
    },
    systemInstruction: { parts: [{ text: systemPrompt() }] },
    tools: [{ functionDeclarations: functionDeclarations() }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: vad,
      activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
    },
    contextWindowCompression: { slidingWindow: {}, triggerTokens: '25600' },
    sessionResumption: {},
  };
  if (els.proactive.checked) setup.proactivity = { proactiveAudio: true };
  return { setup };
}

async function requestToken(model) {
  const response = await fetch('/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Token request failed (${response.status}).`);
    error.detail = data.detail;
    throw error;
  }
  return data;
}

async function connect() {
  if (app.connected || app.connecting) return;
  app.connecting = true;
  app.muted = false;
  app.pttMode = els.ptt.checked;
  app.model = els.model.value;
  app.voice = els.voice.value.trim() || 'Puck';
  app.language = els.language.value.trim();
  app.connectStartedAt = performance.now();
  app.latencies = [];
  app.bargeLatencies = [];
  app.metrics = { tokenMs: 0, setupMs: 0, mintMs: 0, chunksIn: 0, bytesIn: 0, chunksOut: 0, bytesOut: 0, turns: 0, toolCalls: 0, errors: 0 };
  app.usage = null;
  app.lastUsageTotal = 0;
  app.sessionHandle = '';
  app.lastSpeechEnd = 0;
  app.firstAudioRecorded = true;
  app.bargeStart = 0;
  app.youText = '';
  app.agentText = '';
  app.interimInput = '';
  app.confirmations.clear();
  app.pendingConfirm = null;
  els.confirmChip.hidden = true;
  els.youTranscript.textContent = '';
  els.agentTranscript.textContent = '';
  els.fakeSent.textContent = '—';
  setState('connecting');
  setConnectedUI(true);
  setMuteLabel();
  hint('Minting an ephemeral token on the local server…');
  log('session', `connect model=${app.model} voice=${app.voice} language=${app.language || 'auto'} ptt=${app.pttMode}`);

  let minted;
  const tokenStart = performance.now();
  try {
    minted = await requestToken(app.model);
  } catch (error) {
    fail(error);
    return;
  }
  app.metrics.tokenMs = round(performance.now() - tokenStart);
  app.metrics.mintMs = minted.mintMs || 0;
  app.token = minted.token;
  log('token', `minted in ${app.metrics.tokenMs} ms (server ${app.metrics.mintMs} ms)`, { expiresAt: minted.expiresAt });
  hint('Token ready. Opening the Live WebSocket…');

  const url = `${WS_BASE}?access_token=${encodeURIComponent(app.token)}`;
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  app.ws = ws;
  app.connectTimeout = setTimeout(() => {
    if (!app.connected) fail(new Error('Timed out waiting for setupComplete (15 s).'));
  }, 15_000);

  ws.onopen = () => {
    log('ws', 'open; sending setup');
    send(buildSetup());
    hint('Setup sent. Waiting for the model…');
  };
  ws.onmessage = (event) => { void onMessage(event); };
  ws.onerror = () => { log('ws', 'error event'); };
  ws.onclose = (event) => {
    if (app.ws !== ws) return;
    log('ws', `closed code=${event.code} reason=${event.reason || '(none)'}`);
    const wasConnected = app.connected;
    teardown();
    if (wasConnected) {
      setState('error');
      hint(`Connection closed (${event.code}). ${event.reason || 'Check the event log.'}`);
    } else {
      setState('error');
      hint(`Connection closed before setup (${event.code}). ${event.reason || 'Check the key and model.'}`);
    }
  };
}

function setConnectedUI(on) {
  const locked = on || app.connecting;
  for (const control of [els.model, els.voice, els.language, els.patience, els.ptt, els.proactive]) {
    control.disabled = locked;
  }
  els.connect.disabled = locked;
  els.disconnect.disabled = !locked;
  els.mute.disabled = !app.connected;
  els.testLine.disabled = !app.connected;
  els.textSend.disabled = !app.connected;
  els.pttWrap.hidden = !(app.connected && app.pttMode);
}

function setMuteLabel() {
  els.mute.textContent = app.muted ? 'Unmute' : 'Mute';
  els.mute.classList.toggle('active', app.muted);
}

async function onMessage(event) {
  let text;
  try {
    if (typeof event.data === 'string') text = event.data;
    else if (event.data instanceof Blob) text = await event.data.text();
    else text = new TextDecoder().decode(event.data);
    const message = JSON.parse(text);
    await handleServerMessage(message);
  } catch (error) {
    app.metrics.errors++;
    log('error', `bad server message: ${error.message}`);
  }
}

async function handleServerMessage(message) {
  if (message.setupComplete) {
    clearTimeout(app.connectTimeout);
    app.connected = true;
    app.connecting = false;
    app.startedAt = performance.now();
    app.metrics.setupMs = round(app.startedAt - app.connectStartedAt);
    setState('listening');
    setConnectedUI(true);
    hint('Live. Talk normally. Headphones recommended.');
    log('setup', `complete in ${app.metrics.setupMs} ms`);
    startTimer();
    app.metricsTimer = setInterval(renderMetrics, 500);
    try {
      await startMic();
    } catch (error) {
      app.metrics.errors++;
      log('error', `microphone: ${error.message}`);
      fail(new Error(`Microphone could not start: ${error.message}`));
    }
    renderMetrics();
    return;
  }
  if (message.serverContent) {
    handleServerContent(message.serverContent);
    return;
  }
  if (message.toolCall) {
    await handleToolCall(message.toolCall);
    return;
  }
  if (message.toolCallCancellation) {
    log('tool', 'cancelled', { ids: message.toolCallCancellation.ids });
    return;
  }
  if (message.voiceActivity) {
    handleVoiceActivity(message.voiceActivity);
    return;
  }
  if (message.usageMetadata) {
    app.usage = message.usageMetadata;
    const total = Number(message.usageMetadata.totalTokenCount || 0);
    if (total !== app.lastUsageTotal) {
      app.lastUsageTotal = total;
      log('usage', `total=${total}`, message.usageMetadata);
    }
    renderMetrics();
    return;
  }
  if (message.goAway) {
    log('server', `goAway in ${message.goAway.timeLeft || 'unknown'}`);
    hint(`Server will disconnect soon (${message.goAway.timeLeft || 'unknown'}).`);
    return;
  }
  if (message.sessionResumptionUpdate) {
    if (message.sessionResumptionUpdate.newHandle) app.sessionHandle = message.sessionResumptionUpdate.newHandle;
    log('server', `resumption ${message.sessionResumptionUpdate.resumable ? 'resumable' : 'not resumable'}`);
    renderMetrics();
    return;
  }
  if (message.error) {
    app.metrics.errors++;
    log('error', message.error.message || 'server error', message.error);
    return;
  }
  log('recv', 'unknown message', { keys: Object.keys(message) });
}

function handleServerContent(content) {
  if (content.interrupted) {
    stopPlayback();
    if (app.bargeStart) {
      app.bargeLatencies.push(performance.now() - app.bargeStart);
      app.bargeStart = 0;
    }
    app.lastSpeechEnd = 0;
    app.firstAudioRecorded = true;
    setState('listening');
    log('recv', 'interrupted');
  }
  const finalInput = content.inputTranscription?.text;
  if (finalInput) {
    app.youText = appendText(app.youText, finalInput);
    app.interimInput = '';
    renderTranscripts();
  }
  const interimInput = content.interimInputTranscription?.text;
  if (interimInput) {
    app.interimInput = interimInput;
    renderTranscripts();
  }
  const output = content.outputTranscription?.text;
  if (output) {
    app.agentText = appendText(app.agentText, output);
    renderTranscripts();
  }
  for (const part of content.modelTurn?.parts || []) {
    if (part.inlineData?.data) playPcm(part.inlineData.data, part.inlineData.mimeType);
  }
  if (content.generationComplete) log('recv', 'generation complete');
  if (content.waitingForInput) log('recv', 'waiting for input');
  if (content.turnComplete) {
    app.metrics.turns++;
    app.lastSpeechEnd = 0;
    app.firstAudioRecorded = true;
    app.bargeStart = 0;
    setState('listening');
    log('turn', `complete; agent: ${app.agentText.slice(-160)}`);
    renderMetrics();
  }
}

function appendText(current, addition) {
  if (!current) return addition;
  if (/\s$/.test(current) || /^\s/.test(addition)) return (current + addition).slice(-8000);
  return (current + ' ' + addition).slice(-8000);
}

function renderTranscripts() {
  els.youTranscript.textContent = (app.youText + (app.interimInput ? ' ' + app.interimInput : '')).trim();
  els.agentTranscript.textContent = app.agentText.trim();
  els.youTranscript.scrollTop = els.youTranscript.scrollHeight;
  els.agentTranscript.scrollTop = els.agentTranscript.scrollHeight;
}

function handleVoiceActivity(activity) {
  const type = activity.type;
  if (type === 'ACTIVITY_START') {
    if (app.state === 'speaking' && !app.bargeStart) app.bargeStart = performance.now();
    else if (app.state !== 'speaking') app.bargeStart = 0;
    app.lastSpeechEnd = 0;
    app.firstAudioRecorded = false;
    setState('listening');
    return;
  }
  if (type === 'ACTIVITY_END') {
    app.lastSpeechEnd = performance.now();
    app.firstAudioRecorded = false;
    setState('thinking');
    log('vad', 'end of speech', { you: app.youText.slice(-160) });
  }
}

async function startMic() {
  app.audio = new AudioContext({ latencyHint: 'interactive' });
  await app.audio.audioWorklet.addModule('./capture-worklet.js');
  app.stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  app.micSource = app.audio.createMediaStreamSource(app.stream);
  app.capture = new AudioWorkletNode(app.audio, 'capture', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  app.micSink = app.audio.createGain();
  app.micSink.gain.value = 0;
  app.micSource.connect(app.capture);
  app.capture.connect(app.micSink);
  app.micSink.connect(app.audio.destination);
  app.capture.port.onmessage = (event) => {
    if (event.data?.type === 'audio') onMicChunk(event.data.buffer, event.data.rms || 0);
  };
  await app.audio.resume();
  log('mic', `capture at ${app.audio.sampleRate} Hz, output PCM16 16 kHz`);
}

function onMicChunk(buffer, rms) {
  els.inLevel.style.width = Math.min(100, Math.round(rms * 320)) + '%';
  const now = performance.now();
  if (rms > 0.025) {
    app.localSpeech = true;
    app.localLastLoud = now;
    if (app.state === 'speaking' && !app.bargeStart) {
      app.bargeStart = now;
      stopPlayback();
      setState('listening');
      log('vad', 'local speech stopped playback');
    }
  } else if (app.localSpeech && now - app.localLastLoud > 400) {
    app.localSpeech = false;
    app.lastSpeechEnd = app.localLastLoud;
    app.firstAudioRecorded = false;
    if (app.state === 'listening') setState('thinking');
  }
  if (!shouldSend()) return;
  const bytes = new Uint8Array(buffer);
  app.metrics.chunksIn++;
  app.metrics.bytesIn += bytes.length;
  send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: bytesToBase64(bytes) } } });
}

function shouldSend() {
  return Boolean(
    app.connected &&
    !app.muted &&
    app.ws?.readyState === WebSocket.OPEN &&
    (!app.pttMode || app.pttHeld),
  );
}

function send(message) {
  if (app.ws?.readyState !== WebSocket.OPEN) return;
  app.ws.send(JSON.stringify(message));
}

function playPcm(base64, mime) {
  if (!app.audio) return;
  const bytes = base64ToBytes(base64);
  if (!bytes.length) return;
  const rate = mimeRate(mime);
  const samples = new Int16Array(bytes.slice().buffer);
  const floats = new Float32Array(samples.length);
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i] / 32768;
    floats[i] = value;
    sum += value * value;
  }
  const buffer = app.audio.createBuffer(1, floats.length, rate);
  buffer.copyToChannel(floats, 0);
  const source = app.audio.createBufferSource();
  source.buffer = buffer;
  source.connect(app.audio.destination);
  const when = Math.max(app.audio.currentTime + 0.06, app.nextPlayTime);
  source.start(when);
  app.nextPlayTime = when + buffer.duration;
  app.playSources.add(source);
  source.onended = () => app.playSources.delete(source);

  app.metrics.chunksOut++;
  app.metrics.bytesOut += bytes.length;
  if (app.state !== 'speaking') {
    setState('speaking');
    log('recv', `first audio ${bytes.length} B at ${rate} Hz`);
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  els.outLevel.style.width = Math.min(100, Math.round(rms * 260)) + '%';
  clearTimeout(app.outDecay);
  app.outDecay = setTimeout(() => { els.outLevel.style.width = '0%'; }, 160);

  if (app.lastSpeechEnd && !app.firstAudioRecorded) {
    app.latencies.push(performance.now() - app.lastSpeechEnd);
    app.firstAudioRecorded = true;
    app.lastSpeechEnd = 0;
  }
}

function stopPlayback() {
  for (const source of app.playSources) {
    try { source.stop(); } catch { /* already stopped */ }
  }
  app.playSources.clear();
  app.nextPlayTime = 0;
  els.outLevel.style.width = '0%';
}

async function handleToolCall(toolCall) {
  const calls = toolCall.functionCalls || [];
  const responses = [];
  for (const call of calls) {
    app.metrics.toolCalls++;
    log('tool', `${call.name}`, call.args);
    let response;
    try {
      response = await runTool(call);
    } catch (error) {
      response = { ok: false, error: error.message };
    }
    log('tool', `${call.name} -> ${response.ok === false ? 'error' : 'ok'}`, response);
    responses.push({ id: call.id, name: call.name, response });
  }
  send({ toolResponse: { functionResponses: responses } });
  renderMetrics();
}

async function runTool(call) {
  const args = call.args || {};
  if (call.name === 'get_app_state') {
    return {
      view: app.fake.view,
      activeChat: app.fake.chat,
      run: app.fake.run,
      pendingApproval: 'none',
      theme: app.fake.theme,
    };
  }
  if (call.name === 'open_chat') {
    const title = String(args.title || '').trim();
    if (!title) return { ok: false, error: 'title is required' };
    app.fake.chat = title;
    els.fakeChat.value = title;
    return { ok: true, chat: title };
  }
  if (call.name === 'send_prompt') {
    const target = String(args.target || '').trim();
    const prompt = String(args.prompt || '').trim();
    if (!target || !prompt) return { ok: false, error: 'target and prompt are required' };
    const id = `c${++app.confirmSeq}`;
    app.confirmations.set(id, { target, prompt, at: Date.now() });
    showConfirm(id, `Send to ${target}: ${prompt}`);
    return {
      ok: false,
      needsConfirmation: true,
      confirmationId: id,
      prompt: `Send to ${target}: ${prompt}`,
    };
  }
  if (call.name === 'resolve_confirmation') {
    const id = String(args.id || '');
    const entry = app.confirmations.get(id);
    if (!entry) return { ok: false, error: 'unknown or expired confirmation' };
    app.confirmations.delete(id);
    if (app.pendingConfirm === id) {
      app.pendingConfirm = null;
      els.confirmChip.hidden = true;
    }
    if (args.decision !== 'approve') return { ok: true, sent: false };
    app.fake.chat = entry.target;
    els.fakeChat.value = entry.target;
    els.fakeSent.textContent = `→ ${entry.target}: ${entry.prompt}`;
    return { ok: true, sent: true, target: entry.target, prompt: entry.prompt };
  }
  if (call.name === 'set_cosmetic') {
    if (args.theme === 'light' || args.theme === 'dark') {
      app.fake.theme = args.theme;
      els.fakeTheme.value = args.theme;
    }
    return { ok: true, theme: app.fake.theme };
  }
  return { ok: false, error: `unknown tool: ${call.name}` };
}

function showConfirm(id, prompt) {
  app.pendingConfirm = id;
  els.confirmText.textContent = prompt;
  els.confirmChip.hidden = false;
}

function sendText(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  if (!app.connected) {
    hint('Connect before sending text.');
    return;
  }
  send({ clientContent: { turns: [{ role: 'user', parts: [{ text: clean }] }], turnComplete: true } });
  setState('thinking');
  log('send', 'text', { text: clean.slice(0, 240) });
}

function disconnect() {
  if (!app.ws && !app.connected && !app.connecting) return;
  log('session', 'disconnect by user');
  const ws = app.ws;
  app.ws = null;
  if (ws) {
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try { ws.close(1000, 'user'); } catch { /* already closed */ }
  }
  teardown();
  setState('idle');
  hint('Disconnected.');
}

function fail(error) {
  app.metrics.errors++;
  log('error', error.message, error.detail ? { detail: error.detail } : undefined);
  hint(error.message + (error.detail ? ' See the event log for Google’s response.' : ''));
  teardown();
  setState('error');
}

function teardown() {
  clearTimeout(app.connectTimeout);
  clearInterval(app.timer);
  clearInterval(app.metricsTimer);
  clearTimeout(app.outDecay);
  app.connectTimeout = null;
  app.timer = null;
  app.metricsTimer = null;
  app.outDecay = null;
  closeSocket();
  stopPlayback();
  if (app.stream) {
    for (const track of app.stream.getTracks()) track.stop();
    app.stream = null;
  }
  if (app.capture) {
    app.capture.port.onmessage = null;
    app.capture.disconnect();
    app.capture = null;
  }
  if (app.micSource) {
    app.micSource.disconnect();
    app.micSource = null;
  }
  if (app.micSink) {
    app.micSink.disconnect();
    app.micSink = null;
  }
  if (app.audio) {
    app.audio.close().catch(() => {});
    app.audio = null;
  }
  app.connected = false;
  app.connecting = false;
  app.pttHeld = false;
  app.localSpeech = false;
  app.bargeStart = 0;
  app.confirmations.clear();
  app.pendingConfirm = null;
  els.pttButton.classList.remove('active');
  els.confirmChip.hidden = true;
  els.inLevel.style.width = '0%';
  els.outLevel.style.width = '0%';
  setConnectedUI(false);
  renderMetrics();
}

function closeSocket() {
  const ws = app.ws;
  app.ws = null;
  if (!ws) return;
  ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
  try { ws.close(); } catch { /* already closed */ }
}

function startTimer() {
  clearInterval(app.timer);
  app.timer = setInterval(() => {
    const seconds = Math.max(0, Math.floor((performance.now() - app.startedAt) / 1000));
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    els.timer.textContent = `${mm}:${ss}`;
  }, 250);
}

function renderMetrics() {
  const elapsed = app.startedAt ? (performance.now() - app.startedAt) / 1000 : 0;
  els.metrics.textContent = JSON.stringify({
    model: app.model || null,
    voice: app.voice || null,
    language: app.language || 'auto',
    mode: app.pttMode ? 'push-to-talk' : 'hands-free',
    proactiveAudio: els.proactive.checked,
    connected: app.connected,
    durationSec: round(elapsed),
    tokenMs: app.metrics.tokenMs,
    mintMs: app.metrics.mintMs,
    setupMs: app.metrics.setupMs,
    turns: app.metrics.turns,
    toolCalls: app.metrics.toolCalls,
    errors: app.metrics.errors,
    audioIn: {
      chunks: app.metrics.chunksIn,
      kb: round(app.metrics.bytesIn / 1024),
    },
    audioOut: {
      chunks: app.metrics.chunksOut,
      kb: round(app.metrics.bytesOut / 1024),
    },
    endOfSpeechToFirstAudioMs: stats(app.latencies),
    bargeInToInterruptedMs: stats(app.bargeLatencies),
    usage: app.usage,
    sessionHandle: app.sessionHandle ? 'received' : 'none',
    simulatedState: { ...app.fake },
  }, null, 2);
}

async function checkHealth() {
  try {
    const response = await fetch('/api/health');
    const data = await response.json();
    if (!data.hasKey) {
      hint('No GEMINI_API_KEY. Add it to tools/voice-spike/.env, then restart npm run voice:spike.');
      return;
    }
    hint('Ready. Use headphones, then Connect.');
  } catch {
    hint('Voice spike server not reachable. Start it with npm run voice:spike.');
  }
}

function onPttDown(event) {
  if (!app.connected || !app.pttMode) return;
  event.preventDefault();
  els.pttButton.setPointerCapture?.(event.pointerId);
  app.pttHeld = true;
  els.pttButton.classList.add('active');
  send({ realtimeInput: { activityStart: {} } });
  log('ptt', 'down');
}

function onPttUp() {
  if (!app.pttHeld) return;
  app.pttHeld = false;
  els.pttButton.classList.remove('active');
  send({ realtimeInput: { activityEnd: {} } });
  log('ptt', 'up');
}

function toggleMute() {
  if (!app.connected) return;
  app.muted = !app.muted;
  setMuteLabel();
  log('mic', app.muted ? 'muted' : 'unmuted');
}

function bind() {
  els.connect.addEventListener('click', () => { void connect(); });
  els.disconnect.addEventListener('click', disconnect);
  els.mute.addEventListener('click', toggleMute);
  els.testLine.addEventListener('click', () => {
    sendText('Say exactly, in a natural voice: "This is the Intelli-Link voice preview. The quick brown fox jumps over the lazy dog."');
  });
  els.pttButton.addEventListener('pointerdown', onPttDown);
  els.pttButton.addEventListener('pointerup', onPttUp);
  els.pttButton.addEventListener('pointercancel', onPttUp);
  els.pttButton.addEventListener('pointerleave', onPttUp);
  els.textForm.addEventListener('submit', (event) => {
    event.preventDefault();
    sendText(els.textInput.value);
    els.textInput.value = '';
  });
  els.confirmYes.addEventListener('click', () => {
    const id = app.pendingConfirm;
    if (!id) return;
    sendText(`UI note: the user clicked Confirm on confirmation ${id}. Call resolve_confirmation with decision approve.`);
    els.confirmChip.hidden = true;
  });
  els.confirmNo.addEventListener('click', () => {
    const id = app.pendingConfirm;
    if (!id) return;
    sendText(`UI note: the user clicked Cancel on confirmation ${id}. Call resolve_confirmation with decision deny.`);
    els.confirmChip.hidden = true;
  });
  els.fakeView.addEventListener('change', () => { app.fake.view = els.fakeView.value; });
  els.fakeChat.addEventListener('input', () => { app.fake.chat = els.fakeChat.value; });
  els.fakeRun.addEventListener('change', () => { app.fake.run = els.fakeRun.value; });
  els.fakeTheme.addEventListener('change', () => { app.fake.theme = els.fakeTheme.value; });
  els.copyMetrics.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.metrics.textContent);
      hint('Metrics copied to the clipboard.');
    } catch {
      hint('Clipboard blocked. Select the metrics JSON and copy it manually.');
    }
  });
  els.clearLog.addEventListener('click', () => {
    app.logLines = [];
    els.log.textContent = '';
  });
  window.addEventListener('beforeunload', () => {
    closeSocket();
    if (app.stream) for (const track of app.stream.getTracks()) track.stop();
    if (app.audio) app.audio.close().catch(() => {});
  });
}

bind();
renderMetrics();
void checkHealth();
