// Chat routes: /chat (read, send), /chat/new, /fork, /open, /select, /reasoning, /attachment, /queue/cancel,
// /queue/retry, /chat/interrupt, plus /thread and /feedback (send to a session). Kept apart from handleRoute.
// Several steps reach other routes through handleRoute, which comes in as a dependency.
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { hasRecoveryMessages } from './chat-retention.mjs';

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createChatRoutes(deps) {
  async function refreshChatHistory(chat) {
    if (!chat?.threadId) return;
    const { readClaudeTranscript, recentConversation, stateStore, syncOpenCodeSession } = deps();
    const empty = !chat.messages?.length;
    const preserve = () => hasRecoveryMessages(chat) && !chat.providerHistory;
    if (
      chat.provider === 'claude' &&
      (chat.externalTranscript || empty) &&
      chat.state !== 'working' &&
      chat.sessionId
    ) {
      const transcript = await readClaudeTranscript({ sessionId: chat.sessionId }).catch(() => null);
      if (
        transcript?.messages?.length &&
        chat.state !== 'working' &&
        (!chat.historyFromBackup || transcript.messages.length >= chat.messages.length)
      ) {
        chat.messages = transcript.messages;
        chat.historyTruncated = transcript.historyTruncated;
      }
    }
    if (chat.provider === 'codex' && (chat.providerHistory || (empty && chat.state !== 'working')) && !chat.turnId) {
      const history = await recentConversation(chat.threadId).catch(() => null);
      if (history && !preserve() && !chat.turnId) {
        chat.messages = history.messages;
        chat.usage = history.usage;
        chat.historyTruncated = history.historyTruncated;
        chat.providerHistory = true;
        if (chat.state !== 'interrupted') {
          chat.state = history.observedState === 'active' ? 'working' : 'idle';
          chat.error = null;
        }
      }
    }
    if (chat.provider === 'opencode' && chat.sessionId && empty && chat.state !== 'working') {
      await syncOpenCodeSession(chat, { quick: true }).catch(() => {});
    }
    if ((!chat.messages?.length || chat.historyTruncated) && chat.state !== 'working' && !chat.historyFromBackup) {
      const backup = stateStore?.getChatFromBackup?.(chat.canonicalId || `${chat.provider}:${chat.threadId}`);
      const count = chat.messages?.length || 0;
      if (backup?.messages.length > count && (!count || backup.updatedAt === chat.updatedAt)) {
        chat.messages = backup.messages;
        chat.historyTruncated = false;
        chat.historyFromBackup = true;
        chat.providerHistory = false;
      }
    }
  }

  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams, bodyText) {
    const d = deps();
    const {
      ATTACHMENT_EXTENSIONS,
      COPY_NOTICE,
      TEXT_ATTACHMENT,
      WRITER_LOCKED,
      attachmentError,
      canonicalId,
      codexModels,
      codexPermissionMode,
      codexPermissionSettings,
      codexTurnInput,
      continueInCodexCopy,
      deliverOpenCodeInput,
      emit,
      emitSelectedChat,
      externalSessionMessage,
      finishOpenCodeTurn,
      forkContextFrom,
      handleRoute,
      loadChatThread,
      observedThreadState,
      opencodeFetch,
      ownedChats,
      parseBody,
      processPendingQueue,
      providerForModel,
      publicChat,
      readLibraryConfig,
      reasoningOf,
      rpc,
      safeDir,
      sendChat,
      skillPrompt,
      syncOpenCodeInbox,
      usageBlocked,
      withForkContext,
    } = d;
    if (method === 'GET' && pathname === '/chat') {
      const tail = searchParams.get('tail');
      const limit = Number(tail);
      const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 250 ? limit : 160;
      const requestedBefore = searchParams.get('before');
      const before = requestedBefore !== null && /^\d+$/.test(requestedBefore) ? Number(requestedBefore) : null;
      const hasRequestedThread = searchParams.has('threadId');
      const requestedThreadId = searchParams.get('threadId') || '';
      const requestedChat = hasRequestedThread
        ? requestedThreadId
          ? ownedChats.get(requestedThreadId)
          : null
        : d.chat;
      if (hasRequestedThread && requestedThreadId && !requestedChat) {
        return {
          status: 404,
          data: { error: 'The selected chat is no longer available. Refresh the chat list and select it again.' },
        };
      }
      await refreshChatHistory(requestedChat);
      if (requestedChat?.provider === 'opencode' && requestedChat.sessionId) {
        await syncOpenCodeInbox(requestedChat).catch(() => {});
      }
      if (requestedChat?.pendingQueue?.length && requestedChat.state !== 'working')
        void processPendingQueue(requestedChat);
      if (!requestedChat) {
        const now = new Date().toISOString();
        return {
          status: 200,
          data: {
            provider: null,
            threadId: null,
            model: null,
            state: 'idle',
            messages: [],
            usage: null,
            cwd: null,
            createdAt: now,
            updatedAt: now,
          },
        };
      }
      return { status: 200, data: publicChat(requestedChat, safeLimit, before) };
    }

    if (method === 'POST' && pathname === '/chat/new') {
      d.bumpChatSelection();
      const input = parseBody(bodyText);
      const cwd = input.cwd && isAbsolute(input.cwd) ? resolve(input.cwd) : null;
      if (input.cwd && (!cwd || !(await safeDir(cwd))))
        return { status: 400, data: { error: 'Choose an existing absolute working folder.' } };
      const model = typeof input.model === 'string' && input.model ? input.model : null;
      const now = new Date().toISOString();
      d.setChat({
        provider: model ? providerForModel(model) : null,
        threadId: null,
        sessionId: null,
        model,
        state: 'idle',
        messages: [],
        usage: null,
        error: null,
        cwd,
        createdAt: now,
        updatedAt: now,
      });
      const id = canonicalId(d.chat);
      d.stateStore?.save(d.chat, 'owned');
      d.stateStore?.setSelectedChatId(id);
      emit('chat', publicChat(d.chat));
      return { status: 200, data: { ok: true, cwd, provider: d.chat.provider, model } };
    }

    // Continue a chat with another provider: a new chat in the same folder
    // whose first message carries the recent conversation.
    if (method === 'POST' && pathname === '/chat/fork') {
      const input = parseBody(bodyText);
      const model = typeof input.model === 'string' && input.model ? input.model : null;
      if (!model) return { status: 400, data: { error: 'Choose the model to continue with.' } };
      const source = input.threadId && d.chat?.threadId === input.threadId ? d.chat : ownedChats.get(input.threadId);
      if (!source) return { status: 404, data: { error: 'Open the chat you want to fork first.' } };
      if (source.state === 'working')
        return { status: 409, data: { error: 'Wait for this chat to finish, or stop it, before forking it.' } };
      if (!source.cwd || !(await safeDir(source.cwd)))
        return {
          status: 400,
          data: { error: 'The project folder of this chat is unavailable, so it cannot be forked.' },
        };
      const labels = { codex: 'ChatGPT / Codex', claude: 'Claude', opencode: 'OpenCode' };
      const context = forkContextFrom(source.messages, {
        providerLabel: labels[source.provider] || 'another provider',
        cwd: source.cwd,
      });
      if (!context) return { status: 400, data: { error: 'This chat has no messages to carry over yet.' } };
      d.bumpChatSelection();
      const now = new Date().toISOString();
      d.setChat({
        provider: providerForModel(model),
        threadId: null,
        sessionId: null,
        model,
        state: 'idle',
        messages: [],
        usage: null,
        error: null,
        cwd: source.cwd,
        createdAt: now,
        updatedAt: now,
        forkContext: context,
        forkedFrom: { threadId: source.threadId, provider: source.provider, model: source.model },
      });
      d.stateStore?.save(d.chat, 'owned');
      d.stateStore?.setSelectedChatId(canonicalId(d.chat));
      emit('chat', publicChat(d.chat));
      return { status: 200, data: publicChat(d.chat) };
    }

    // Open a chat in a side pane: load it, leave the main view's chat selected.
    if (method === 'POST' && pathname === '/chat/open') {
      const input = parseBody(bodyText);
      const requestedTail = Number(input.tail);
      const messageLimit =
        Number.isInteger(requestedTail) && requestedTail > 0 && requestedTail <= 250 ? requestedTail : 160;
      const isValidId =
        ownedChats.has(input.threadId) ||
        /^[0-9a-f-]{36}$/i.test(input.threadId || '') ||
        /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
      if (!isValidId) return { status: 400, data: { error: 'Invalid session.' } };
      const loaded = await loadChatThread(input);
      if (loaded.error) return loaded.error;
      if (!loaded.selected.messages?.length || loaded.selected.historyTruncated)
        await refreshChatHistory(loaded.selected);
      d.stateStore?.save(loaded.selected, 'owned');
      return { status: 200, data: publicChat(loaded.selected, messageLimit) };
    }

    // The full text of one message's reasoning, for a Thought process the user opens (snapshots send a preview).
    if (method === 'GET' && pathname === '/chat/reasoning') {
      const threadId = searchParams.get('threadId') || '';
      const messageId = searchParams.get('id') || '';
      const validThread =
        /^[0-9a-f-]{36}$/i.test(threadId) || /^ses_[a-zA-Z0-9_-]+$/.test(threadId) || ownedChats.has(threadId);
      if (!validThread || !messageId || messageId.length > 200)
        return { status: 400, data: { error: 'Invalid message.' } };
      const session = ownedChats.get(threadId) || (d.chat?.threadId === threadId ? d.chat : null);
      return { status: 200, data: { reasoning: reasoningOf(session?.messages, messageId) } };
    }

    if (method === 'POST' && pathname === '/chat/select') {
      const selectionRevision = d.bumpChatSelection();
      const input = parseBody(bodyText);
      const requestedTail = Number(input.tail);
      const messageLimit =
        Number.isInteger(requestedTail) && requestedTail > 0 && requestedTail <= 250 ? requestedTail : 160;
      const isValidId =
        /^[0-9a-f-]{36}$/i.test(input.threadId || '') || /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
      if (!isValidId) return { status: 400, data: { error: 'Invalid session.' } };
      const loaded = await loadChatThread(input);
      if (loaded.error) return loaded.error;
      const selected = loaded.selected;
      if (!selected.messages?.length || selected.historyTruncated) await refreshChatHistory(selected);
      if (selectionRevision === d.chatSelectionRevision) {
        d.setChat(selected);
        const id = d.stateStore?.save(selected, 'owned') || canonicalId(selected);
        d.stateStore?.setSelectedChatId(id);
        emit('chat', publicChat(d.chat, messageLimit));
      }
      return { status: 200, data: publicChat(selected, messageLimit) };
    }

    if (method === 'POST' && pathname === '/chat/attachment') {
      const { name, data } = parseBody(bodyText);
      // The name is used as a file name only: no folders, no shell characters.
      if (
        typeof name !== 'string' ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: attachment names may not contain control characters
        !/^[^<>:"/\\|?*%^&!\x00-\x1f]{1,180}$/.test(name) ||
        name.startsWith('.') ||
        !(TEXT_ATTACHMENT.test(name) || ATTACHMENT_EXTENSIONS.test(name)) ||
        typeof data !== 'string' ||
        !data.length ||
        data.length > 44_000_000 ||
        !/^[A-Za-z0-9+/]+=*$/.test(data)
      ) {
        return { status: 400, data: { error: 'Choose an image, document, spreadsheet or code file under 32 MB.' } };
      }
      const dir = await mkdtemp(join(tmpdir(), 'intelli-link-paste-'));
      const path = join(dir, name);
      await writeFile(path, Buffer.from(data, 'base64'), { flag: 'wx' });
      return { status: 200, data: { path } };
    }

    if (method === 'POST' && pathname === '/chat') {
      const input = parseBody(bodyText);
      // newChat: a side pane starts another chat in a folder. It is not selected,
      // so the main view keeps its chat; the reply names the new thread.
      if (input.newChat && !(typeof input.cwd === 'string' && input.cwd)) {
        return { status: 400, data: { error: 'Choose a working folder before starting a new chat.' } };
      }
      const now = new Date().toISOString();
      const target = input.newChat
        ? {
            provider: null,
            threadId: null,
            sessionId: null,
            model: null,
            state: 'idle',
            messages: [],
            usage: null,
            error: null,
            cwd: null,
            createdAt: now,
            updatedAt: now,
          }
        : input.threadId
          ? ownedChats.get(input.threadId)
          : d.chat;
      if (input.threadId && !target)
        return {
          status: 404,
          data: { error: 'The selected chat is no longer available. Refresh the chat list before sending.' },
        };
      const files = input.attachments ?? [];
      const fileError = await attachmentError(files);
      if (fileError) return { status: 400, data: { error: fileError } };
      if (
        typeof input.message !== 'string' ||
        (!input.message.trim() && !files.length) ||
        input.message.length > 16000
      ) {
        return { status: 400, data: { error: 'Enter a message under 16,000 characters.' } };
      }
      {
        const turnModel = typeof input.model === 'string' && input.model ? input.model : target.model;
        const turnProvider = target.provider || (turnModel ? providerForModel(turnModel) : null);
        const chatBlocked = usageBlocked(turnProvider, turnModel);
        if (chatBlocked) return chatBlocked;
      }
      if (target.state === 'working') {
        if (target.provider === 'opencode' && target.sessionId) {
          if (files.length)
            return {
              status: 400,
              data: { error: 'Attachments cannot be added mid-turn. Send them with the next message.' },
            };
          const delivery = input.delivery === 'queue' ? 'queue' : 'steer';
          try {
            await deliverOpenCodeInput(target, input.message.trim(), delivery);
          } catch (error) {
            return { status: 502, data: { error: error.message } };
          }
          return {
            status: 200,
            data: {
              accepted: true,
              delivery,
              threadId: target.threadId,
              sessionId: target.sessionId,
              provider: target.provider,
              cwd: target.cwd,
            },
          };
        }
        if (input.delivery === 'queue') {
          if (files.length)
            return {
              status: 400,
              data: { error: 'Attachments cannot be added to a queued message. Send them after this turn.' },
            };
          const pendingQueue = Array.isArray(target.pendingQueue) ? target.pendingQueue : [];
          const queued = {
            id: randomUUID(),
            message: input.message.trim(),
            at: new Date().toISOString(),
            cwd: target.cwd,
            model: target.model,
            effort: input.effort || null,
            skill: Array.isArray(input.skills) ? input.skills : input.skill || null,
          };
          pendingQueue.push(queued);
          target.pendingQueue = pendingQueue;
          target.queued = pendingQueue.length;
          target.updatedAt = new Date().toISOString();
          emitSelectedChat(target);
          return {
            status: 200,
            data: {
              accepted: true,
              status: 'queued',
              delivery: 'queue',
              threadId: target.threadId,
              provider: target.provider,
              cwd: target.cwd,
            },
          };
        }
        if (target.provider !== 'codex' || !target.threadId) {
          return {
            status: 409,
            data: {
              error:
                'This provider cannot accept a message during its current turn. Your message was not queued; send it again after the turn finishes.',
            },
          };
        }
        let expectedTurnId = target.turnId;
        if (!expectedTurnId) {
          const resumed = await rpc('thread/read', { threadId: target.threadId, includeTurns: true }).catch(() => null);
          expectedTurnId =
            [...(resumed?.thread?.turns || [])].reverse().find((turn) => turn.status === 'inProgress')?.id || null;
        }
        if (!expectedTurnId) {
          return {
            status: 409,
            data: {
              error: 'The active Codex turn could not be located. Your message was not queued; refresh and try again.',
            },
          };
        }
        try {
          await rpc('turn/steer', {
            threadId: target.threadId,
            expectedTurnId,
            input: codexTurnInput(input.message.trim(), files),
          });
        } catch (error) {
          return {
            status: 409,
            data: { error: `Codex could not steer the active turn. Your message was not queued: ${error.message}` },
          };
        }
        const messageId =
          typeof input.messageId === 'string' && /^[0-9a-f-]{36}$/i.test(input.messageId)
            ? input.messageId
            : randomUUID();
        const images =
          target.provider === 'codex'
            ? files
                .filter((path) => /\.(png|jpe?g|gif|webp)$/i.test(path))
                .map((path, index) => ({
                  provider: 'local',
                  messageId,
                  index,
                  name: basename(path),
                  localPath: path,
                }))
            : [];
        target.messages.push({
          id: messageId,
          role: 'user',
          text: [input.message.trim(), ...files.map((file) => basename(file))].filter(Boolean).join('\n'),
          at: new Date().toISOString(),
          ...(images.length ? { attachments: images } : {}),
        });
        target.turnId = expectedTurnId;
        target.updatedAt = new Date().toISOString();
        emitSelectedChat(target);
        return {
          status: 200,
          data: {
            accepted: true,
            delivery: 'steer',
            threadId: target.threadId,
            provider: target.provider,
            cwd: target.cwd,
          },
        };
      }
      const requestedFolder = input.cwd || target.cwd;
      const cwd = typeof requestedFolder === 'string' && isAbsolute(requestedFolder) ? resolve(requestedFolder) : null;
      if (requestedFolder && (!cwd || !(await safeDir(cwd)))) {
        return { status: 400, data: { error: 'Choose an existing absolute working folder.' } };
      }
      const model = typeof input.model === 'string' && input.model ? input.model : null;
      if (input.effort != null && (typeof input.effort !== 'string' || !/^[a-z]{1,20}$/.test(input.effort))) {
        return { status: 400, data: { error: 'Invalid reasoning effort.' } };
      }
      const rawSkills = Array.isArray(input.skills) ? input.skills : input.skill ? [input.skill] : [];
      const skills = rawSkills
        .filter((skill) => skill && typeof skill.name === 'string' && skill.name.trim())
        .slice(0, 12)
        .map((skill) => ({
          name: skill.name.trim().slice(0, 120),
          path: typeof skill.path === 'string' && isAbsolute(skill.path) ? skill.path : null,
        }));
      const forkContext = !target.threadId ? target.forkContext : null;
      const session = await sendChat(
        forkContext ? withForkContext(forkContext, input.message) : input.message,
        false,
        cwd,
        model,
        files,
        input.effort,
        target,
        skills,
        forkContext ? input.message : null,
      );
      if (forkContext) {
        delete target.forkContext;
        d.stateStore?.save(target, 'owned');
      }
      return {
        status: 200,
        data: {
          accepted: true,
          threadId: session.threadId,
          sessionId: session.sessionId,
          provider: session.provider,
          cwd: session.cwd,
        },
      };
    }

    if (method === 'POST' && pathname === '/chat/queue/cancel') {
      const input = parseBody(bodyText);
      const target = input.threadId ? ownedChats.get(input.threadId) : d.chat;
      const messageId = String(input.messageId || '');
      if (!/^[A-Za-z0-9_-]{4,120}$/.test(messageId)) {
        return { status: 400, data: { error: 'Invalid queued message.' } };
      }
      if (!target) return { status: 404, data: { error: 'Chat not found.' } };
      const pendingQueue = Array.isArray(target.pendingQueue) ? target.pendingQueue : [];
      if (pendingQueue.some((item) => item.id === messageId)) {
        target.pendingQueue = pendingQueue.filter((item) => item.id !== messageId);
        target.queued = target.pendingQueue.length;
      } else if (target.provider === 'opencode' && target.sessionId) {
        try {
          await opencodeFetch(
            `/api/session/${encodeURIComponent(target.sessionId)}/inbox/${encodeURIComponent(messageId)}`,
            { method: 'DELETE' },
          );
          if (Array.isArray(target.inbox)) {
            target.inbox = target.inbox.filter((item) => item.id !== messageId);
            target.queued = target.inbox.filter((item) => item.delivery === 'queue').length;
          }
        } catch (error) {
          return { status: 502, data: { error: error.message } };
        }
      } else {
        return { status: 409, data: { error: 'That queued message is no longer available.' } };
      }
      target.updatedAt = new Date().toISOString();
      emitSelectedChat(target);
      return { status: 200, data: { cancelled: true, queued: Number(target.queued || 0) } };
    }

    if (method === 'POST' && pathname === '/chat/queue/retry') {
      if (!d.chat.pendingQueue?.length) return { status: 200, data: { accepted: true, queued: 0 } };
      if (d.chat.state === 'working')
        return {
          status: 409,
          data: { error: 'The chat is still working. The pending message will be retried when the turn finishes.' },
        };
      void processPendingQueue(d.chat);
      return { status: 200, data: { accepted: true, queued: d.chat.pendingQueue.length } };
    }

    if (method === 'POST' && pathname === '/chat/interrupt') {
      const { threadId = d.chat.threadId } = parseBody(bodyText);
      const owned = threadId ? ownedChats.get(threadId) : null;
      if (owned?.provider === 'opencode' && owned.sessionId) {
        try {
          const result = await opencodeFetch(`/api/session/${encodeURIComponent(owned.sessionId)}/interrupt`, {
            method: 'POST',
          });
          finishOpenCodeTurn(owned, 'interrupted');
          return { status: 200, data: { ok: true, interrupted: Boolean(result?.data?.interrupted) } };
        } catch (error) {
          return { status: 502, data: { error: error.message } };
        }
      }
      if (!d.child || !/^[0-9a-f-]{36}$/i.test(threadId || '')) {
        return { status: 409, data: { error: 'No active Codex turn is available to stop.' } };
      }
      const result = await rpc('thread/read', { threadId, includeTurns: true });
      const turn = result.thread?.turns?.findLast((item) => item.status === 'inProgress');
      if (!turn) return { status: 200, data: { ok: true, interrupted: false, alreadyFinished: true } };
      await rpc('turn/interrupt', { threadId, turnId: turn.id }, 15000);
      return { status: 200, data: { ok: true, interrupted: true } };
    }

    if (method === 'GET' && pathname === '/thread') {
      const id = searchParams.get('id');
      if (!/^[0-9a-f-]{36}$/i.test(id || '')) return { status: 400, data: { error: 'Invalid session' } };
      if (!d.child) return { status: 503, data: { error: d.codexExit || 'Codex app-server is not running.' } };
      return { status: 200, data: await rpc('thread/read', { threadId: id, includeTurns: true }) };
    }

    if (method === 'POST' && pathname === '/feedback') {
      const input = parseBody(bodyText);
      const files = input.attachments ?? [];
      const fileError = await attachmentError(files);
      if (fileError) return { status: 400, data: { error: fileError } };
      const validId =
        /^[0-9a-f-]{36}$/i.test(input.threadId || '') || /^ses_[a-zA-Z0-9_-]+$/.test(input.threadId || '');
      if (
        !validId ||
        typeof input.message !== 'string' ||
        (!input.message.trim() && !files.length) ||
        input.message.length > 16000
      ) {
        return { status: 400, data: { error: 'Invalid feedback' } };
      }
      let session = ownedChats.get(input.threadId);
      // Claude and OpenCode sessions found in history are adopted before their
      // next turn; sending them to Codex would fail with "thread not found".
      const knownProvider =
        input.provider ||
        d.stateStore?.findThread(input.threadId, input.provider)?.provider ||
        (input.threadId.startsWith('ses_') ? 'opencode' : null);
      if (!session && ['claude', 'opencode'].includes(knownProvider)) {
        const adopted = await handleRoute('POST', '/chat/select', new URLSearchParams(), {
          threadId: input.threadId,
          provider: knownProvider,
        });
        if (adopted.status !== 200) return adopted;
        session = ownedChats.get(input.threadId) || ownedChats.get(adopted.data?.threadId);
      }
      if (session && session.provider !== 'codex') {
        if (session.state === 'working') {
          if (session.provider === 'opencode' && session.sessionId && !files.length) {
            const delivery = input.delivery === 'queue' ? 'queue' : 'steer';
            try {
              await deliverOpenCodeInput(session, input.message.trim(), delivery);
            } catch (error) {
              return { status: 502, data: { error: error.message } };
            }
            return {
              status: 200,
              data: {
                status: delivery === 'queue' ? 'queued' : 'steered',
                delivery,
                detail: delivery === 'queue' ? 'Queued for after the current turn.' : 'Added to the running turn.',
              },
            };
          }
          return { status: 409, data: { error: 'This provider cannot steer an active turn. Wait for it to finish.' } };
        }
        await sendChat(
          input.message.trim(),
          false,
          session.cwd,
          input.model || session.model,
          files,
          input.effort,
          session,
        );
        return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
      }
      if (!d.child) return { status: 503, data: { error: d.codexExit || 'Codex app-server is not running.' } };
      if (input.model != null || input.effort != null) {
        const models = await codexModels();
        const model = models.find((entry) => entry.id === input.model);
        if (
          !model ||
          (input.effort != null &&
            !model.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === input.effort))
        ) {
          return { status: 400, data: { error: 'Choose a Codex model and a supported reasoning effort.' } };
        }
      }
      const rawSkills = Array.isArray(input.skills) ? input.skills : input.skill ? [input.skill] : [];
      const skills = rawSkills
        .filter((skill) => skill && typeof skill.name === 'string' && skill.name.trim())
        .slice(0, 12)
        .map((skill) => ({
          name: skill.name.trim().slice(0, 120),
          path: typeof skill.path === 'string' && isAbsolute(skill.path) ? skill.path : null,
        }));
      const userInput = codexTurnInput(skillPrompt(skills, input.message.trim()), files);
      const permissions = codexPermissionSettings(codexPermissionMode(await readLibraryConfig()));
      const turn = {
        threadId: input.threadId,
        input: userInput,
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        approvalPolicy: permissions.approvalPolicy,
        approvalsReviewer: permissions.approvalsReviewer,
        sandboxPolicy: permissions.sandboxPolicy,
      };
      const sentMessage = session
        ? {
            id:
              typeof input.messageId === 'string' && /^[0-9a-f-]{36}$/i.test(input.messageId)
                ? input.messageId
                : randomUUID(),
            role: 'user',
            text: [input.message.trim(), ...files.map((file) => basename(file))].filter(Boolean).join('\n'),
            at: new Date().toISOString(),
          }
        : null;
      if (sentMessage) {
        session.messages.push(sentMessage);
        emitSelectedChat(session);
      }
      let accepted = false;
      try {
        await rpc('turn/start', turn);
        accepted = true;
        return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
      } catch (startError) {
        const message = String(startError.message || '');
        if (/thread not found/i.test(message)) {
          const observed = await observedThreadState(input.threadId);
          if (observed !== 'idle') {
            return {
              status: 409,
              data: {
                error: 'This session may be active in another Codex process. Continue there or retry once it is idle.',
              },
            };
          }
          try {
            await rpc('thread/resume', { threadId: input.threadId });
          } catch (resumeError) {
            if (WRITER_LOCKED.test(resumeError.message) && session) {
              turn.threadId = await continueInCodexCopy(session, permissions);
              await rpc('turn/start', turn);
              accepted = true;
              return { status: 200, data: { status: 'started', detail: COPY_NOTICE, threadId: turn.threadId } };
            }
            if (WRITER_LOCKED.test(resumeError.message))
              return { status: 409, data: { error: externalSessionMessage } };
            throw new Error(
              `Could not resume this session. It may be unavailable to this Codex process. Check the original Codex chat before retrying. (${resumeError.message})`,
            );
          }
          await rpc('turn/start', turn);
          accepted = true;
          return { status: 200, data: { status: 'started', detail: 'Turn started in the selected chat.' } };
        }
        if (!/active|progress|steer|busy/i.test(message)) throw startError;
        let turnId = null;
        try {
          const resumed = await rpc('thread/resume', { threadId: input.threadId });
          const turns = resumed?.thread?.turns || [];
          const active = [...turns].reverse().find((turn) => turn.status === 'inProgress');
          turnId = active?.id || null;
        } catch {}
        if (!turnId) throw startError;
        await rpc('turn/steer', { threadId: input.threadId, expectedTurnId: turnId, input: userInput });
        accepted = true;
        const detail =
          input.model || input.effort
            ? 'Message sent. The active turn kept its model and reasoning settings.'
            : 'Steered the active turn in the selected chat.';
        return { status: 200, data: { status: 'steered', detail } };
      } finally {
        if (sentMessage && !accepted) {
          const index = session.messages.indexOf(sentMessage);
          if (index >= 0) session.messages.splice(index, 1);
          emitSelectedChat(session);
        }
      }
    }

    return null;
  }

  return { handle, refreshChatHistory };
}
