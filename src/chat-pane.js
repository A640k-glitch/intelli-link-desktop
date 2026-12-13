// A docked chat: the main chat's composer, transcript and context meter for
// one thread, beside the main view.
//
// The composer and the meter are copies of the main chat's markup
// (scoped-markup.js) wearing its styles (scoped-styles.js); the transcript rows
// come from the same renderer as the main chat's. Model, effort, files and the
// draft belong to this pane, so nothing here changes the main chat.
//
// surface: what the app shares with docked chats (wireSplitView in app.js):
//   markup        { composer, usage } pristine HTML of #chat-form and #usage-widget
//   api, store, toast, esc, errorMessage, connected()
//   models()      the picker's models; providerReady(key); logo(key); tag(model)
//   groupOf(model), reasoningFor(model, models) -> { options, defaultReasoning }
//   recordedModel(chat, threadId)  the model a thread runs with
//   modelLabel(id)
//   normalizeMessages(chat), renderTranscriptRows(host, scroller, options)
//   usageSnapshot(chat), fillUsagePanel(root, snapshot), wireUsagePopover(...)
//   wireDictation(mic, input, form), files { pick, screen, stage }
//   accounts      { renderChipFor(refs, chat) } or null
//   icon(name), compactModelLabel(id), fillContextRing(ring, pct)
//   autosize(textarea), placePopover(menu, anchor, options), askNewChat(model, title)
//   syncDisclosure(row, bubble), writeActivityLabel(element, active, label)

import { effortChoices, effortSelection, modelMenuMarkup, needsNewChat, setModelRows } from './model-menu.js';
import { permissionDisplay } from './permission-levels.js';
import { scopeIds } from './scoped-markup.js';
import { shareIdStyles } from './scoped-styles.js';
import { canSteer, createSideChat, isWorking } from './side-chat.js';

let paneCount = 0;
let stylesShared = false;
const idsOf = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
// The pane's wrapper, scroller and status line stand in for the chat view's.
const SHARED_VIEW_IDS = [
  'view-chat',
  'chat-messages',
  'chat-transcript',
  'chat-working',
  'chat-sub',
  'chat-context-indicator',
  'chat-cwd-badge',
  'chat-active-cwd',
];
const modelKey = (threadId) => `il-pane-model-${encodeURIComponent(threadId)}`;
// The same per-thread key the main chat uses, so a thread keeps one effort.
const effortKey = (threadId) => `il-effort-chat-${encodeURIComponent(threadId)}`;

// The round send button: send, send into the running turn, or stop it.
export function sendButtonState({ connected, threadId, working, hasDraft, stopPending = false }) {
  const stopping = Boolean(threadId && working && connected && !hasDraft);
  return {
    stopping,
    type: stopping ? 'button' : 'submit',
    disabled: !connected || (stopping && stopPending),
    icon: stopping ? '#i-stop' : '#i-arrow-up',
    title: stopping ? 'Stop response' : working ? 'Send to the active turn (Enter)' : 'Send (Enter)',
    label: stopping ? 'Stop response' : working ? 'Send message' : 'Send',
  };
}

function fragment(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

// The provider a docked transcript wears: its chat's own, else the thread list's.
export function transcriptProvider(chat, known) {
  return chat?.provider || known?.provider || '';
}

export function createChatPane(el, { threadId, surface, onThread = () => {}, describeThread, providerLabel }) {
  const prefix = `dock${++paneCount}`;
  if (!stylesShared) {
    shareIdStyles(
      document,
      new Set([...idsOf(surface.markup.composer), ...idsOf(surface.markup.usage), ...SHARED_VIEW_IDS]),
    );
    stylesShared = true;
  }
  const listeners = new AbortController();
  const { signal } = listeners;
  const draft = { files: [] };
  let busy = false;
  let sendError = '';
  let stopPending = false;
  let efforts = [];

  // ---------- markup ----------
  const view = document.createElement('div');
  view.className = 'dock-chat';
  view.dataset.ref = 'view-chat';
  // The main chat's header: title, model and effort, context ring, folder.
  view.innerHTML = `<div class="bar-head chat-bar-head dock-chat-head">
      <div class="chat-head-main">
        <div class="chat-title-group">
          <h1 data-dock-title>Chat</h1>
          <p data-ref="chat-sub"><span class="chat-session-name"></span><span class="chat-session-meta"><span class="chat-session-model"></span><span class="chat-session-effort"></span></span></p>
        </div>
        <div class="chat-head-right">
          <div class="chat-cwd-badge" data-ref="chat-cwd-badge"><svg class="ic" aria-hidden="true"><use href="#i-folder" /></svg><span data-ref="chat-active-cwd"></span></div>
          <div class="chat-commands dock-chat-commands">
            <button type="button" class="icon-btn" data-dock-main title="Open in the main view" aria-label="Open in the main view">${surface.icon('arrow')}</button>
            <button type="button" class="icon-btn" data-dock-close title="Close pane" aria-label="Close pane">${surface.icon('close')}</button>
          </div>
        </div>
      </div>
    </div>
    <div class="chat-messages dock-chat-messages" data-ref="chat-messages">
      <div class="dock-chat-transcript" data-ref="chat-transcript"><p class="side-chat-note">Loading chat…</p></div>
    </div>
    <div class="dock-chat-working" data-ref="chat-working" role="status" hidden>Working…</div>
    <section class="dock-message-queue" aria-label="Queued messages" hidden></section>
    <div class="dock-composer-slot"></div>`;
  const form = fragment(scopeIds(surface.markup.composer, prefix));
  form.classList.add('dock-compose');
  view.querySelector('.dock-composer-slot').append(form);
  // The context meter: the main header's sleek meter bar, opening this pane's popover.
  const usage = fragment(scopeIds(surface.markup.usage, `${prefix}u`));
  usage.classList.add('dock-usage');
  const usageBtn = usage.querySelector('[data-ref="usage-btn"]') || usage.querySelector('.sb-usage-btn');
  if (usageBtn) {
    usageBtn.querySelector('.sb-sep')?.remove();
    usageBtn.querySelector('[data-ref="sb-tokens"]')?.remove();
    usageBtn.querySelector('.usage-chev')?.remove();
    usageBtn.setAttribute('aria-label', 'Context and usage of this chat');
    usageBtn.setAttribute('aria-haspopup', 'dialog');
  }
  view.querySelector('.chat-head-right').prepend(usage);
  el.append(view);

  const ref = (name, root = form) => root.querySelector(`[data-ref="${name}"]`);
  const scroller = view.querySelector('.dock-chat-messages');
  const transcript = view.querySelector('.dock-chat-transcript');
  const working = view.querySelector('.dock-chat-working');
  const input = ref('chat-input');
  const send = ref('chat-send');
  const trigger = ref('chat-model-select');
  const modelMenu = ref('chat-model-menu');
  const rowsHost = ref('chat-model-rows');
  const reasoning = ref('chat-reasoning');
  const plusMenu = ref('chat-plus-menu');
  const errorLine = ref('chat-error');
  const titleEl = view.querySelector('[data-dock-title]');
  const sub = view.querySelector('[data-ref="chat-sub"]');
  const cwdBadge = view.querySelector('[data-ref="chat-cwd-badge"]');

  // Same composer layout as the main chat (v2-shell.js composerFoot): folder
  // after +, then a spacer, the model picker, mic and send on one row.
  const foot = form.querySelector('.compose-foot');
  if (foot) {
    const plusWrap = foot.querySelector('.compose-plus-wrap');
    const actions = foot.querySelector('.chat-submit-actions');
    const modelControl = form.querySelector('.chat-model-control');
    if (cwdBadge) plusWrap ? plusWrap.after(cwdBadge) : foot.prepend(cwdBadge);
    if (modelControl && !foot.contains(modelControl)) {
      const spacer = document.createElement('span');
      spacer.className = 'compose-foot-grow';
      actions ? actions.before(spacer, modelControl) : foot.append(spacer, modelControl);
    }
  }

  // The copy starts clean, whatever the main composer showed when it was made.
  for (const name of ['chat-files', 'chat-slash-menu', 'chat-model-rows', 'chat-account-menu'])
    ref(name)?.replaceChildren();
  ref('chat-slash-menu').hidden = true;
  ref('chat-inline-command').hidden = true;
  ref('chat-limit-notice').hidden = true;
  ref('chat-model-hint').hidden = true;
  errorLine.textContent = '';
  input.value = '';
  input.placeholder = 'Message your agent…';
  input.setAttribute('aria-label', 'Message this chat');
  input.removeAttribute('aria-controls');
  usage.querySelector('[data-ref="usage-new-chat"]')?.remove();

  // ---------- the thread ----------
  const side = createSideChat({
    api: surface.api,
    threadId,
    cwd: surface.cwd,
    provider: () => describeThread(side?.threadId || threadId).provider,
    onChange: () => {
      if (!busy) sendError = '';
      render();
    },
    onThread: (next) => {
      const picked = surface.store.get(modelKey(threadId), '');
      const effort = surface.store.get(effortKey(threadId), null);
      if (picked) surface.store.set(modelKey(next), picked);
      if (effort !== null) surface.store.set(effortKey(next), effort);
      const previous = threadId;
      threadId = next;
      transcript.replaceChildren();
      onThread(previous, next);
    },
    onError: showError,
  });

  function showError(error) {
    const message = error?.message || 'This chat could not be loaded.';
    sendError = message;
    errorLine.textContent = message;
    errorLine.classList.add('error');
    if (!side.chat) transcript.innerHTML = `<p class="side-chat-note">${surface.esc(message)}</p>`;
  }

  // ---------- model and effort ----------
  function chatModel() {
    return surface.recordedModel(side.chat, threadId);
  }
  function pickedModel() {
    return surface.store.get(modelKey(threadId), '') || chatModel();
  }

  function selectedModel(models) {
    const id = pickedModel();
    return (
      models.find((model) => model.id === id) ||
      (id
        ? {
            id,
            displayName: surface.modelLabel(id),
            provider: surface.groupOf({ id }),
            reasoning: [],
            defaultReasoning: '',
          }
        : null)
    );
  }

  // The same per-provider permission level as the main chat, shown beside the model picker.
  const permissionChip = ref('chat-permission-select');
  const permissionMenu = ref('chat-permission-menu');
  if (permissionChip && permissionMenu) {
    permissionChip.removeAttribute('id');
    permissionMenu.id = `dock-permission-${Math.random().toString(36).slice(2, 8)}`;
    permissionChip.setAttribute('popovertarget', permissionMenu.id);
  }
  function renderPermission(modelId) {
    if (!permissionChip || !permissionMenu) return;
    const info = surface.permission?.(modelId, side.chat);
    permissionChip.hidden = !info;
    if (!info) return;
    const display = permissionDisplay(info.provider, info, side.chat);
    ref('chat-permission-name').textContent = display.label;
    permissionChip.title = display.title;
    permissionChip.setAttribute('aria-label', display.title);
    permissionMenu.dataset.provider = info.provider;
    if (permissionMenu.dataset.markup !== info.markup) {
      permissionMenu.dataset.markup = info.markup;
      permissionMenu.innerHTML = info.markup;
    }
  }
  document.addEventListener('il-permission-changed', () => renderPicker(), { signal });

  function renderPicker() {
    const models = surface.models();
    const selected = selectedModel(models);
    const fresh = needsNewChat(chatModel(), selected?.id);
    if (models.length || selected) trigger.setAttribute('popovertarget', modelMenu.id);
    else trigger.removeAttribute('popovertarget');
    trigger.classList.toggle('no-models', !models.length && !selected);
    const label = selected?.displayName || (models.length ? 'Choose model' : 'Connect account');
    ref('chat-model-name').textContent = label;
    renderPermission(selected?.id);
    trigger.title = !models.length
      ? 'Connect a provider to choose a model'
      : fresh
        ? `${label} · Starts a new chat with this model`
        : `${label} · Used by this chat`;
    trigger.setAttribute('aria-label', 'Model used in this chat');

    const { options, defaultReasoning } = surface.reasoningFor(selected, models);
    const recorded = fresh ? null : side.chat?.reasoningEffort;
    const saved = surface.store.get(effortKey(threadId), null);
    const key = JSON.stringify([selected?.id, defaultReasoning, options, threadId, recorded, saved]);
    if (reasoning.dataset.options !== key) {
      reasoning.dataset.options = key;
      efforts = effortChoices(options, defaultReasoning);
      reasoning.max = String(efforts.length - 1);
      const selection = effortSelection(efforts, saved, recorded);
      reasoning.value = String(selection.index);
      reasoning.dataset.recorded = selection.label === efforts[selection.index].label ? '' : selection.label;
      const control = reasoning.closest('.chat-reasoning-control');
      control.hidden = !selected;
      control.classList.toggle('fixed', !options.length);
      control.querySelector('.reasoning-stops').replaceChildren(...efforts.map(() => document.createElement('span')));
      control.querySelector('.effort-chips').replaceChildren(
        ...(options.length
          ? efforts.map((option, index) => {
              const chip = document.createElement('button');
              chip.type = 'button';
              chip.className = 'effort-chip';
              chip.dataset.index = String(index);
              chip.setAttribute('role', 'radio');
              chip.textContent = index === 0 ? 'Auto' : option.label;
              chip.title = index === 0 ? option.accessibleLabel : `Reasoning: ${option.label}`;
              return chip;
            })
          : [
              Object.assign(document.createElement('span'), {
                className: 'effort-fixed',
                textContent: 'Fixed by this model',
              }),
            ]),
      );
      syncEffort();
    }

    const rows = modelMenuMarkup(models, {
      selectedId: selected?.id,
      activeProvider: fresh ? undefined : selected?.provider,
      ready: surface.providerReady,
      logo: surface.logo,
      tag: surface.tag,
      esc: surface.esc,
      groupOf: surface.groupOf,
    });
    setModelRows(rowsHost, rows);
  }

  function syncEffort() {
    const index = reasoning.valueAsNumber || 0;
    const option = efforts[index];
    const control = reasoning.closest('.chat-reasoning-control');
    const label = reasoning.dataset.recorded || option?.label || '';
    ref('chat-reasoning-value').textContent = label;
    ref('chat-model-effort').textContent = control.hidden ? '' : label;
    control.dataset.effort = option?.value || '';
    for (const [i, stop] of [...control.querySelectorAll('.reasoning-stops span')].entries())
      stop.classList.toggle('active', i <= index);
    for (const chip of control.querySelectorAll('.effort-chip')) {
      const on = !reasoning.dataset.recorded && Number(chip.dataset.index) === index;
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-checked', String(on));
    }
  }

  function chosenEffort() {
    const control = reasoning.closest('.chat-reasoning-control');
    return control.hidden ? undefined : efforts[reasoning.valueAsNumber || 0]?.value || undefined;
  }

  modelMenu.addEventListener('click', (event) => {
    const chip = event.target.closest('.effort-chip');
    if (chip) {
      event.stopPropagation();
      reasoning.value = chip.dataset.index;
      delete reasoning.dataset.recorded;
      surface.store.set(effortKey(threadId), efforts[Number(chip.dataset.index)]?.value || '');
      syncEffort();
      renderHeader(side.chat);
      return;
    }
    const option = event.target.closest('button[data-pick]');
    if (!option || option.disabled) return;
    modelMenu.hidePopover();
    surface.store.set(modelKey(threadId), option.dataset.pick === chatModel() ? '' : option.dataset.pick);
    renderPicker();
    render();
    trigger.focus();
  });
  modelMenu.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') surface.placePopover(modelMenu, trigger, { width: 320, align: 'right' });
  });
  plusMenu.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') surface.placePopover(plusMenu, ref('chat-plus'), { align: 'left' });
  });
  plusMenu.addEventListener('click', (event) => {
    if (event.target.closest('.compose-plus-item')) plusMenu.hidePopover();
  });
  trigger.addEventListener('click', (event) => {
    if (!event.currentTarget.hasAttribute('popovertarget')) surface.navigate?.('settings/providers');
  });

  // ---------- files ----------
  function renderFiles() {
    ref('chat-files').replaceChildren(
      ...draft.files.map((path) => {
        const name = path.split(/[\\/]/).pop();
        const item = document.createElement('div');
        item.className = 'attachment-item';
        const title = Object.assign(document.createElement('span'), {
          className: 'attachment-name',
          textContent: name,
        });
        const remove = Object.assign(document.createElement('button'), {
          type: 'button',
          className: 'btn tiny attachment-remove',
          textContent: '×',
        });
        remove.setAttribute('aria-label', `Remove ${name}`);
        remove.onclick = () => {
          draft.files.splice(draft.files.indexOf(path), 1);
          renderFiles();
          input.focus();
        };
        item.append(title, remove);
        return item;
      }),
    );
  }
  ref('chat-attach').addEventListener('click', () => surface.files?.pick(draft, renderFiles));
  ref('chat-screen').addEventListener('click', () => surface.files?.screen(draft, renderFiles));
  input.addEventListener('paste', (event) => {
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length || !surface.files) return;
    event.preventDefault();
    surface.files
      .stage(files, draft)
      .then(renderFiles)
      .catch((error) => surface.toast(surface.errorMessage(error), 'err'));
  });
  surface.wireDictation(ref('chat-mic'), input, form);

  // ---------- sending ----------
  const queue = view.querySelector('.dock-message-queue');
  const queueNext = ref('queue-next');
  const draftStop = ref('draft-stop');
  let pending;
  let queueing = false;
  queue.addEventListener('click', (event) => surface.handleQueueAction(event, side.chat, () => side.updated()));
  draftStop.addEventListener('click', stop);
  queueNext.addEventListener('click', async () => {
    const message = input.value.trim();
    if (!message || queueing || !threadId) return;
    if (draft.files.length) return surface.toast('Queue accepts text only. Send attachments after this turn.', 'info');
    if (pending?.message !== message || pending.threadId !== threadId)
      pending = { threadId, message, id: crypto.randomUUID() };
    queueing = true;
    renderSend();
    try {
      const result = await side.queue(message, pending.id);
      if (input.value.trim() === message && pending.threadId === threadId) {
        input.value = '';
        surface.autosize(input);
      }
      pending = null;
      surface.toast(result.detail || 'Queued');
    } catch (error) {
      surface.toast(error.message, 'err');
    } finally {
      queueing = false;
      renderSend();
    }
  });
  function renderSend() {
    const state = sendButtonState({
      connected: surface.connected(),
      threadId,
      working: isWorking(side.chat) || busy,
      hasDraft: Boolean(input.value.trim()),
      stopPending,
    });
    send.type = state.type;
    const external = side.chat?.providerHistory && !side.chat.turnId;
    const drafting = isWorking(side.chat) && !!input.value.trim() && !busy;
    queueNext.hidden = !drafting;
    queueNext.disabled = queueing || !surface.connected();
    draftStop.hidden = !drafting || external;
    draftStop.disabled = stopPending || !surface.connected();
    const blocked = drafting && !canSteer(side.chat);
    send.disabled = state.disabled || queueing || (state.stopping && external) || blocked;
    if (blocked) state.title = state.label = 'Use Queue for the next turn';
    else if (state.stopping && external) state.title = state.label = 'Stop in the original provider';
    send.classList.toggle('danger', state.stopping);
    send.classList.toggle('primary', !state.stopping);
    send.classList.toggle('is-loading', state.stopping && stopPending);
    send.querySelector('use')?.setAttribute('href', state.icon);
    send.title = state.title;
    send.setAttribute('aria-label', state.label);
    return state;
  }

  async function stop() {
    if (stopPending) return;
    stopPending = true;
    renderSend();
    try {
      await side.interrupt();
    } catch (error) {
      surface.toast(error?.message || 'Could not stop this chat.', 'err');
    } finally {
      stopPending = false;
      renderSend();
    }
  }

  async function submit() {
    const text = input.value.trim();
    const files = draft.files.slice();
    if (!text && !files.length) {
      input.focus();
      return;
    }
    if (!surface.connected()) {
      surface.toast('Start the local service to send this message.', 'info');
      return;
    }
    if (busy) return;
    const model = pickedModel();
    const options = { model, effort: chosenEffort(), attachments: files };
    const fresh = needsNewChat(chatModel(), model);
    if (fresh && !(await surface.askNewChat(surface.modelLabel(model), titleEl.textContent))) return;
    busy = true;
    sendError = '';
    input.value = '';
    surface.autosize(input);
    errorLine.textContent = '';
    renderSend();
    try {
      if (fresh) {
        if (!side.chat?.cwd)
          throw Error(
            'This chat has no working folder, so a new chat cannot start from it. Open it in the main view instead.',
          );
        await side.startNew(text, options);
      } else {
        await side.send(text, options);
      }
      draft.files.splice(0, draft.files.length);
      renderFiles();
    } catch (error) {
      input.value = [text, input.value].filter(Boolean).join('\n');
      surface.autosize(input);
      sendError = error?.message || 'The message was not sent.';
      surface.toast(sendError, 'err');
    } finally {
      busy = false;
      render();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (send.type !== 'submit' || send.disabled) return;
    submit();
  });
  send.addEventListener('click', (event) => {
    if (send.type !== 'button') return;
    event.preventDefault();
    stop();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    surface.autosize(input);
    renderSend();
  });
  input.addEventListener('keydown', () => {
    if (sendError) {
      sendError = '';
      errorLine.textContent = '';
      errorLine.classList.remove('error');
    }
  });

  // ---------- context meter ----------
  if (usageBtn) surface.wireUsagePopover(usage, usageBtn, ref('usage-pop', usage), { signal });

  // Long messages fold behind "Show more"; refold when the pane's width changes.
  function refold() {
    for (const bubble of transcript.querySelectorAll('.chat-msg.me .chat-bubble'))
      surface.syncDisclosure(bubble.closest('.chat-msg'), bubble);
  }
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(refold);
    observer.observe(scroller);
    signal.addEventListener('abort', () => observer.disconnect());
  }

  // ---------- drawing ----------
  function renderHeader(chat) {
    const known = describeThread(threadId);
    const title = known.title || chat?.title || (threadId ? 'Chat' : 'New chat');
    titleEl.textContent = title;
    titleEl.title = title;
    const model = chatModel();
    const effort = efforts[reasoning.valueAsNumber || 0];
    const effortText = reasoning.closest('.chat-reasoning-control').hidden || !effort?.value ? '' : effort.label;
    sub.querySelector('.chat-session-name').textContent = title;
    sub.querySelector('.chat-session-model').textContent = model ? surface.compactModelLabel(model) : '';
    sub.querySelector('.chat-session-effort').textContent = effortText;
    const provider = chat?.provider || known.provider;
    sub.title = [provider && providerLabel(provider), model && surface.modelLabel(model), effortText]
      .filter(Boolean)
      .join(' · ');
    const cwd = chat?.cwd || known.cwd || '';
    cwdBadge.hidden = !cwd;
    cwdBadge.title = cwd;
    ref('chat-active-cwd', view).textContent = cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
  }

  function render() {
    const chat = side.chat;
    surface.renderMessageQueue(chat, queue);
    renderPicker();
    renderHeader(chat);
    const active = isWorking(chat) || busy;
    el.classList.toggle('is-working', active);
    const messages = chat ? surface.normalizeMessages(chat) : [];
    const latest = messages.at(-1);
    const activity =
      latest?.role === 'tool' && (latest.status === 'Running' || String(latest.text).endsWith(' started'))
        ? String(latest.text).replace(/ started$/, '')
        : '';
    working.hidden = !active;
    surface.writeActivityLabel(working, active, activity ? `Working · ${activity}` : 'Working…');
    if (chat) {
      if (!messages.length) transcript.innerHTML = '<p class="side-chat-note">No messages yet.</p>';
      else {
        transcript.querySelector('.side-chat-note')?.remove();
        surface.renderTranscriptRows(transcript, scroller, {
          threadId,
          provider: transcriptProvider(chat, describeThread(side?.threadId || threadId)),
          messages,
          working: isWorking(chat),
          busy,
        });
        requestAnimationFrame(refold);
      }
    }
    const problem = sendError || (chat?.error ? String(chat.error) : '');
    if (!busy && errorLine.textContent !== problem) errorLine.textContent = problem;
    errorLine.classList.toggle('error', Boolean(problem));
    const snapshot = surface.usageSnapshot(chat || { threadId });
    surface.fillUsagePanel(usage, snapshot);
    surface.accounts?.renderChipFor(
      { chip: ref('chat-account-select'), menu: ref('chat-account-menu'), name: ref('chat-account-name') },
      chat || { threadId },
    );
    renderSend();
  }

  render();
  side.open().catch(showError);
  // Preview can miss IPC invalidations. Idle external chats need only a slow check.
  let lastPoll = 0;
  const refreshTimer = setInterval(() => {
    if (document.hidden || !view.isConnected || !view.getClientRects().length || busy) return;
    if (!isWorking(side.chat) && !side.chat?.providerHistory) return;
    if (Date.now() - lastPoll < (isWorking(side.chat) ? 1000 : 14000)) return;
    lastPoll = Date.now();
    side.refresh().catch(showError);
  }, 1250);

  return {
    side,
    get threadId() {
      return threadId;
    },
    render,
    focus() {
      input.focus();
    },
    // The companion came online: load the chat if it could not load before.
    reconnect() {
      if (!side.chat) side.open().catch(showError);
    },
    activity(active) {
      side.activity(active);
    },
    updated() {
      side.updated().catch(showError);
    },
    get title() {
      return titleEl.textContent;
    },
    dispose() {
      clearInterval(refreshTimer);
      listeners.abort();
      side.dispose();
    },
  };
}
