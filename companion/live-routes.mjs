// Recorded-session routes: /live (a chat or session's recent messages), /live/image and /live/process. Kept apart from
// handleRoute so they can be tested with fakes.

import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createLiveRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams) {
    const d = deps();
    const {
      OPEN_CODE_IMAGE_MIME,
      getOpenCodeService,
      listOpenCodeActiveSessionIds,
      listOpenCodeMessages,
      openCodeAttachmentName,
      openCodeIsoTime,
      openCodeMessageFiles,
      openCodeMessageInfo,
      openCodeMessageParts,
      openCodeMessageText,
      openCodeMessageTime,
      openCodeMessageType,
      openCodeSessionInfo,
      openCodeSessions,
      openCodeUserText,
      opencodeFetch,
      ownedChats,
      readClaudeTranscript,
      readRecordedEntry,
      recentConversation,
      recordedImageData,
      recordedProcessText,
    } = d;
    if (method === 'GET' && pathname === '/live') {
      const id = searchParams.get('id');
      if (!/^[0-9a-f-]{36}$/i.test(id || '') && !/^ses_[a-zA-Z0-9_-]+$/.test(id || '')) {
        return { status: 400, data: { error: 'Invalid session' } };
      }
      const owned = ownedChats.get(id);
      if (owned) {
        return {
          status: 200,
          data: {
            messages: owned.messages.slice(-160),
            observedState: owned.state === 'working' ? 'active' : 'idle',
            usage: owned.usage,
            observedAt: new Date().toISOString(),
            source: 'companion events',
          },
        };
      }
      const cached = d.stateStore?.findThread(id);
      if (cached?.provider === 'claude') {
        const transcript = await readClaudeTranscript({ sessionId: cached.sessionId || id });
        if (!transcript)
          return { status: 404, data: { error: 'This Claude transcript is unavailable on this computer.' } };
        return {
          status: 200,
          data: {
            ...transcript,
            provider: 'claude',
            model: cached.model,
            observedState: 'unknown',
            source: 'Claude Code transcript',
          },
        };
      }
      if (String(id).startsWith('ses_')) {
        try {
          const ses = await openCodeSessionInfo(id);
          const msgList = await listOpenCodeMessages(id);
          let inTok = Number(
            ses?.tokens?.input || ses?.tokens_in || ses?.input_tokens || ses?.usage?.input_tokens || 0,
          );
          let outTok = Number(
            ses?.tokens?.output || ses?.tokens_out || ses?.output_tokens || ses?.usage?.output_tokens || 0,
          );
          let totTok = Number(ses?.tokens?.total || ses?.total_tokens || ses?.usage?.total_tokens || inTok + outTok);
          if (!totTok && msgList.length) {
            for (const m of msgList) {
              const type = openCodeMessageType(m);
              const txt = openCodeMessageText(m);
              const tCount = Number(
                openCodeMessageInfo(m).tokens?.total ||
                  m.tokens?.total ||
                  m.tokens ||
                  Math.max(1, Math.ceil(txt.length / 3.8)),
              );
              if (type === 'user' || type === 'synthetic') inTok += tCount;
              else outTok += tCount;
            }
            totTok = inTok + outTok;
          }
          return {
            status: 200,
            data: {
              threadId: id,
              model: ses?.model?.id
                ? `opencode/${ses.model.providerID || ses.model.providerId || 'provider'}/${ses.model.id}`
                : ses?.model || 'opencode',
              provider: 'opencode',
              messages: msgList
                .flatMap((m) => {
                  const type = openCodeMessageType(m);
                  const info = openCodeMessageInfo(m);
                  const time = openCodeMessageTime(m);
                  if (type === 'user') {
                    const text = openCodeUserText(m);
                    return text === null ? [] : [{ role: 'user', text, time: openCodeIsoTime(time.created) }];
                  }
                  if (type === 'assistant') {
                    const parts = openCodeMessageParts(m);
                    const text =
                      parts
                        .filter((part) => part.type === 'text')
                        .map((part) => part.text || '')
                        .join('') || openCodeMessageText(m);
                    const reasoning = parts
                      .filter((part) => part.type === 'reasoning')
                      .map((part) => part.text || '')
                      .join('');
                    return text || reasoning
                      ? [
                          {
                            role: 'assistant',
                            text,
                            reasoning,
                            time: openCodeIsoTime(time.created),
                            model: info.model?.id || '',
                          },
                        ]
                      : [];
                  }
                  return [];
                })
                .slice(-160),
              usage: {
                total_tokens: totTok,
                input_tokens: inTok,
                output_tokens: outTok,
                totalTokens: totTok,
                total: totTok,
              },
              observedState: (await listOpenCodeActiveSessionIds().catch(() => null))?.has(String(id))
                ? 'active'
                : 'idle',
              observedAt: new Date().toISOString(),
              source: 'opencode',
            },
          };
        } catch {
          return { status: 200, data: { messages: [], observedState: 'idle', observedAt: new Date().toISOString() } };
        }
      }
      const conversation = await recentConversation(id);
      if (conversation.observedState === 'active') conversation.observedState = 'recorded';
      return { status: 200, data: conversation };
    }

    if (method === 'GET' && pathname === '/live/image') {
      const provider = searchParams.get('provider') || 'codex';
      const id = searchParams.get('id') || '';
      const offset = searchParams.get('offset') || '';
      const index = searchParams.get('index') || '';
      if (provider === 'local') {
        const messageId = searchParams.get('messageId') || '';
        if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(messageId) || !/^\d{1,2}$/.test(index)) {
          return { status: 400, data: { error: 'Invalid local image reference.' } };
        }
        const session = ownedChats.get(id) || (d.chat.threadId === id ? d.chat : null);
        const message = session?.messages?.find((item) => item.id === messageId && item.role === 'user');
        const attachment = message?.attachments?.find(
          (item) => item.provider === 'local' && item.messageId === messageId && item.index === Number(index),
        );
        const path = attachment?.localPath;
        const mime = OPEN_CODE_IMAGE_MIME.get(extname(path || '').toLowerCase());
        if (!path || !mime || !isAbsolute(path))
          return { status: 404, data: { error: 'The recorded image is unavailable.' } };
        try {
          const info = await stat(path);
          if (!info.isFile()) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
          if (info.size > 10 * 1024 * 1024)
            return { status: 413, data: { error: 'The recorded image is too large to preview.' } };
          const bytes = await readFile(path);
          return { status: 200, data: { image: `data:${mime};base64,${bytes.toString('base64')}` } };
        } catch {
          return { status: 404, data: { error: 'The recorded image is no longer available.' } };
        }
      }
      if (provider === 'claude') {
        const messageId = searchParams.get('messageId') || '';
        if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(messageId) || !/^\d{1,2}$/.test(index)) {
          return { status: 400, data: { error: 'Invalid Claude image reference.' } };
        }
        const result = await d.readClaudeImage?.({ sessionId: id, messageId, index: Number(index) });
        if (result?.tooLarge) return { status: 413, data: { error: 'The recorded image is too large to preview.' } };
        if (!result?.image) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
        return { status: 200, data: { image: result.image } };
      }
      if (provider === 'opencode') {
        const messageId = searchParams.get('messageId') || '';
        if (
          !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(messageId) ||
          !/^\d{1,2}$/.test(index)
        ) {
          return { status: 400, data: { error: 'Invalid OpenCode image reference.' } };
        }
        const session = ownedChats.get(id) || openCodeSessions.get(id);
        if (session?.provider !== 'opencode' || !session.sessionId) {
          return { status: 404, data: { error: 'The OpenCode session is not available in this workspace.' } };
        }
        try {
          const result = await opencodeFetch(`/api/session/${encodeURIComponent(session.sessionId)}/message`);
          const row = (Array.isArray(result?.data) ? result.data : []).find((item) => {
            const info = openCodeMessageInfo(item);
            return (
              (item.id || info.id || info.messageID || info.messageId) === messageId &&
              openCodeMessageType(item) === 'user'
            );
          });
          const file = openCodeMessageFiles(row)[Number(index)];
          const uriValue = file?.uri || file?.url;
          if (!uriValue) return { status: 404, data: { error: 'The recorded image is unavailable.' } };
          const name = openCodeAttachmentName(file);
          const extensionMime = OPEN_CODE_IMAGE_MIME.get(extname(name).toLowerCase());
          const mime =
            typeof file.mime === 'string' && file.mime.startsWith('image/')
              ? file.mime
              : typeof file.mediaType === 'string' && file.mediaType.startsWith('image/')
                ? file.mediaType
                : extensionMime;
          if (!mime || ![...OPEN_CODE_IMAGE_MIME.values()].includes(mime)) {
            return { status: 415, data: { error: 'This attachment format cannot be previewed as an image.' } };
          }
          const uri = new URL(uriValue);
          let bytes;
          if (uri.protocol === 'file:') {
            bytes = await readFile(fileURLToPath(uri));
          } else if (uri.protocol === 'data:') {
            const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(uriValue);
            if (!match || match[1] !== mime)
              return { status: 415, data: { error: 'The recorded image format cannot be previewed.' } };
            bytes = Buffer.from(match[2], 'base64');
          } else if (uri.protocol === 'media:') {
            const hash = (uri.hostname + uri.pathname).replace(/^\/+/, '');
            if (!/^[a-f0-9]{64}$/i.test(hash))
              return { status: 415, data: { error: 'The recorded image reference is invalid.' } };
            const service = await getOpenCodeService();
            const auth = `Basic ${Buffer.from(`opencode:${service.password}`).toString('base64')}`;
            const media = await fetch(`${service.url.replace(/\/+$/, '')}/api/experimental/media/${hash}`, {
              headers: { Authorization: auth },
              signal: AbortSignal.timeout(5000),
            });
            if (!media.ok) return { status: 404, data: { error: 'The recorded image is no longer available.' } };
            bytes = Buffer.from(await media.arrayBuffer());
          } else {
            return { status: 415, data: { error: 'This OpenCode image reference cannot be previewed.' } };
          }
          if (!bytes.length || bytes.length > 10 * 1024 * 1024) {
            return { status: 413, data: { error: 'The recorded image is too large to preview.' } };
          }
          return { status: 200, data: { image: `data:${mime};base64,${bytes.toString('base64')}` } };
        } catch (error) {
          return { status: 404, data: { error: 'The recorded image is no longer available.', detail: error.message } };
        }
      }
      if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{1,12}$/.test(offset) || !/^\d{1,3}$/.test(index)) {
        return { status: 400, data: { error: 'Invalid image reference.' } };
      }
      const entry = await readRecordedEntry(id, Number(offset));
      const part = entry?.payload?.content?.[Number(index)];
      const image =
        entry?.type === 'response_item' &&
        entry.payload?.role === 'user' &&
        part?.type === 'input_image' &&
        recordedImageData(part.image_url)
          ? part.image_url
          : null;
      return image
        ? { status: 200, data: { image } }
        : { status: 404, data: { error: 'The recorded image is unavailable.' } };
    }

    if (method === 'GET' && pathname === '/live/process') {
      const id = searchParams.get('id') || '';
      const offset = searchParams.get('offset') || '';
      if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{1,12}$/.test(offset)) {
        return { status: 400, data: { error: 'Invalid process reference.' } };
      }
      const entry = await readRecordedEntry(id, Number(offset));
      const type = entry?.payload?.type;
      if (!['function_call_output', 'custom_tool_call_output', 'exec_command_end'].includes(type)) {
        return { status: 404, data: { error: 'Recorded process output unavailable.' } };
      }
      const output = recordedProcessText(entry.payload);
      return {
        status: 200,
        data: {
          output:
            output.length > 32000 ? `… Output trimmed to the last 32,000 characters.\n${output.slice(-32000)}` : output,
        },
      };
    }

    return null;
  }

  return { handle };
}
