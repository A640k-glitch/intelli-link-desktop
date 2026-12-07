// OpenCode owns form lifetime. Keep only actionable forms for sessions attached
// to this companion and post replies to the session that issued the request.
export function openCodeQuestions(request, attached, emit) {
  const pending = new Map();
  let revision = 0;
  const key = (session, form) => `opencode:${session}:${form}`;

  function add(form) {
    if (!form?.id || !attached(form.sessionID) || !form.fields?.length) return;
    const id = key(form.sessionID, form.id);
    if (pending.has(id)) return;
    // Preserve conditional and external forms for the provider's own renderer.
    if (form.fields.some(f => f.hidden || f.when?.length || !['string', 'multiselect', 'number', 'integer', 'boolean'].includes(f.type))) return;
    const questions = form.fields.map(f => ({
      id: f.key, question: f.title || f.key, description: f.description,
      options: f.type === 'boolean' ? [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] : f.options,
      isOther: f.custom === true, multiple: f.type === 'multiselect',
      required: f.required !== false, inputType: ['number', 'integer'].includes(f.type) ? 'number' : 'text',
    }));
    const approval = { id, method: 'opencode/form', kind: 'question',
      params: { provider: 'opencode', threadId: form.sessionID, title: form.title, questions } };
    pending.set(id, { form, approval });
    emit('approval', approval);
  }

  function close(id) {
    if (pending.delete(id)) emit('approval-closed', { id });
  }

  function event({ type, data }) {
    if (type === 'form.created') { revision++; add(data?.form); }
    if (type === 'form.replied' || type === 'form.cancelled') {
      revision++;
      close(key(data?.sessionID, data?.id));
    }
  }

  async function recover(session) {
    const before = revision;
    const path = session ? '/api/session/' + encodeURIComponent(session) + '/form' : '/api/form';
    const result = await request(path);
    if (!Array.isArray(result?.data)) return;
    if (before !== revision) return; // Live events supersede this snapshot.
    if (session) {
      const listed = new Set(result.data.map(f => key(f.sessionID, f.id)));
      for (const [id, entry] of pending) {
        if (entry.form.sessionID === session && !listed.has(id)) close(id);
      }
    }
    for (const form of result.data) add(form);
  }

  async function resolve(id, input) {
    const entry = pending.get(id);
    if (!entry || entry.sending) throw Error('This question is already being answered or has closed.');
    const { form } = entry;
    const path = '/api/session/' + encodeURIComponent(form.sessionID) + '/form/' + encodeURIComponent(form.id);
    const answer = Object.create(null);
    if (input.decision === 'accept') {
      for (const f of form.fields) {
        const values = input.answers?.[f.key]?.answers;
        if (!Array.isArray(values) || !values.length) {
          if (f.required !== false) throw Error('Answer ' + (f.title || f.key) + ' before submitting.');
          continue;
        }
        const [value] = values;
        if (f.type === 'multiselect') answer[f.key] = values;
        else if (f.type === 'number' || f.type === 'integer') answer[f.key] = Number(value);
        else if (f.type === 'boolean') answer[f.key] = value === 'true';
        else answer[f.key] = value;
      }
    }
    entry.sending = true;
    try {
      if (input.decision === 'accept') await request(path + '/reply', { method: 'POST', body: JSON.stringify({ answer }) });
      else await request(path, { method: 'DELETE' });
      revision++;
      close(id);
    } catch (error) {
      await recover(form.sessionID).catch(() => {});
      if (pending.has(id)) throw error;
    } finally { entry.sending = false; }
  }

  return { list: () => [...pending.values()].map(entry => entry.approval), event, recover, resolve };
}
