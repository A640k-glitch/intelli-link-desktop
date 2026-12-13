import { randomUUID } from 'node:crypto';
import { isUuid } from './session-ids.mjs';

export function queueBlocked(session) {
  return Boolean(
    session.queueDraining ||
      ['working', 'starting', 'running', 'responding'].includes(session.state) ||
      (session.team?.mode === 'relay' && session.team.relay?.awaiting !== 'none'),
  );
}

export function recordReceipt(session, id, status) {
  const receipts = (session.deliveryReceipts || []).filter((item) => item.id !== id);
  session.deliveryReceipts = [...receipts.slice(-63), { id, status, at: new Date().toISOString() }];
}

export function enqueue(session, input, save) {
  if (!session?.threadId || !session.provider)
    return { status: 409, data: { error: 'Open a chat before queuing a message.' } };
  if (input.attachments?.length || input.skills?.length || input.skill)
    return { status: 400, data: { error: 'Send attachments and skills directly after this turn.' } };
  const id = isUuid(input.messageId || '') ? input.messageId : randomUUID();
  session.pendingQueue ??= [];
  const pending = session.pendingQueue;
  const prior = session.deliveryReceipts?.find((item) => item.id === id);
  const duplicate = prior || pending.find((item) => item.id === id);
  if (!duplicate) {
    if (pending.length >= 50) return { status: 409, data: { error: 'The queue is full. Remove a message first.' } };
    const at = new Date().toISOString();
    pending.push({
      id,
      message: input.message.trim(),
      effort: session.reasoningEffort && session.reasoningEffort !== 'default' ? session.reasoningEffort : undefined,
      at,
      status: 'queued',
      cwd: session.cwd,
      model: session.model,
      accountId: session.accountId || null,
      threadId: session.threadId,
      provider: session.provider,
    });
    session.queued = pending.length;
    if (session.state !== 'working' || session.providerHistory) session.queuePaused = true;
    session.updatedAt = at;
    save(session);
  }
  const status = duplicate?.status || 'queued';
  return {
    status: 200,
    data: {
      accepted: true,
      status,
      delivery: 'queue',
      messageId: id,
      threadId: session.threadId,
      provider: session.provider,
      cwd: session.cwd,
      detail:
        status !== 'queued'
          ? status
          : session.queuePaused
            ? 'Queued. Resume in Chat when ready.'
            : 'Queued for after this turn.',
    },
  };
}

export function restoreQueue(session) {
  session.queueDraining = false;
  if (!session.pendingQueue?.length) return;
  for (const item of session.pendingQueue) {
    if (item.status === 'sending') item.status = 'uncertain';
  }
  session.queued = session.pendingQueue.length;
  session.queuePaused = true;
  session.queueError = 'The service restarted. Check delivery before resuming.';
}

export async function drain(session, send, save, resume = false) {
  const item = session.pendingQueue?.[0];
  if (!item || session.queueDraining) return;
  if (!resume && session.state !== 'completed') {
    session.queuePaused = true;
    save(session);
    return;
  }
  if (queueBlocked(session) || session.queuePaused || item.status === 'uncertain') return;
  if (
    item.threadId &&
    (session.threadId !== item.threadId ||
      session.provider !== item.provider ||
      session.cwd !== item.cwd ||
      session.model !== item.model ||
      (session.accountId || null) !== item.accountId)
  ) {
    session.queuePaused = true;
    session.queueError = 'The target, account, model or folder changed. Restore it or remove the message.';
    save(session);
    return;
  }
  session.queueDraining = true;
  session.queueError = null;
  item.status = 'sending';
  try {
    save(session);
    await send(item);
    if (session.state === 'failed' || session.state === 'error') throw Error('Delivery failed');
    session.pendingQueue = session.pendingQueue.filter((entry) => entry.id !== item.id);
    recordReceipt(session, item.id, 'sent');
  } catch {
    item.status = 'uncertain';
    session.queuePaused = true;
    session.queueError = 'Delivery unconfirmed. Check the transcript before retrying to avoid sending twice.';
  } finally {
    session.queueDraining = false;
    session.queued = session.pendingQueue.length;
    session.updatedAt = new Date().toISOString();
    save(session);
  }
  if (session.state === 'completed' && !session.queuePaused && session.pendingQueue.length)
    await drain(session, send, save);
}
