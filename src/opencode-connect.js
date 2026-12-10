// "OpenCode account" form in Settings › Accounts: pick a provider OpenCode supports, then paste its API key or
// sign in. The companion talks to OpenCode; nothing is kept here and a key is cleared once it is sent.

const POLL_MS = 2000;
const SIGN_IN_TIMEOUT_MS = 8 * 60 * 1000;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child != null && child !== false));
  return node;
}

// What a provider offers, as choices for the method list: an API key and/or one entry per sign-in method.
export function methodChoices(integration) {
  return (integration?.methods || []).map((method) =>
    method.type === 'key'
      ? { value: 'key', label: 'API key' }
      : { value: `oauth:${method.id}`, label: method.label || 'Sign in' },
  );
}

// `preset` ({ integrationID, method }) fixes the provider and sign-in method, as for OpenCode's own account.
export function openOpenCodeConnect(anchor, { api, toast, errorMessage, openExternal, onConnected, preset = null }) {
  const host = anchor.closest('.accounts-add');
  const existing = host?.querySelector('.opencode-connect');
  if (!host || existing) {
    existing?.querySelector('input')?.focus();
    return;
  }
  let integrations = [];
  let attempt = null;
  let pollTimer = null;

  const provider = element('input', {
    className: 'input',
    placeholder: 'Provider, e.g. OpenAI',
    ariaLabel: 'OpenCode provider',
    autocomplete: 'off',
    spellcheck: false,
  });
  provider.setAttribute('list', 'opencode-providers');
  const options = element('datalist', { id: 'opencode-providers' });
  const method = element('select', { className: 'input', ariaLabel: 'Sign-in method' });
  const key = element('input', {
    className: 'input',
    type: 'password',
    autocomplete: 'off',
    spellcheck: false,
    placeholder: 'API key',
    ariaLabel: 'API key',
  });
  const label = element('input', {
    className: 'input',
    maxLength: 60,
    placeholder: 'Name (optional)',
    ariaLabel: 'Account name',
  });
  const code = element('input', {
    className: 'input',
    hidden: true,
    autocomplete: 'off',
    placeholder: 'Paste the code from the sign-in page',
    ariaLabel: 'Sign-in code',
  });
  const status = element('small', { className: 'opencode-connect-status', role: 'status' });
  const connect = element('button', { className: 'btn tiny primary', type: 'submit', textContent: 'Connect' });
  const cancel = element('button', { className: 'btn tiny quiet', type: 'button', textContent: 'Cancel' });
  const form = element(
    'form',
    { className: 'account-key-form opencode-connect' },
    provider,
    options,
    method,
    key,
    label,
    code,
    connect,
    cancel,
    status,
  );

  const selected = () =>
    integrations.find(
      (entry) => entry.name.toLowerCase() === provider.value.trim().toLowerCase() || entry.id === provider.value.trim(),
    );
  const isKey = () => method.value === 'key';
  function refreshMethods() {
    const entry = selected();
    const keep = method.value;
    method.replaceChildren(
      ...methodChoices(entry).map((choice) => element('option', { value: choice.value, textContent: choice.label })),
    );
    if ([...method.options].some((option) => option.value === keep)) method.value = keep;
    method.hidden = !entry;
    key.hidden = !entry || !isKey();
    connect.disabled = !entry;
  }
  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  async function cancelAttempt() {
    const current = attempt;
    attempt = null;
    stopPolling();
    if (current) await api('/accounts/opencode/oauth/cancel', { method: 'POST', body: current }).catch(() => {});
  }
  function close() {
    cancelAttempt();
    form.remove();
  }
  function finished(message) {
    toast(message, 'info');
    form.remove();
    onConnected();
  }
  function poll(started) {
    pollTimer = setTimeout(async () => {
      if (!attempt) return;
      try {
        const result = await api('/accounts/opencode/oauth/status', { method: 'POST', body: attempt });
        if (result.status === 'complete') {
          attempt = null;
          finished('OpenCode account connected');
          return;
        }
        if (result.status === 'failed' || result.status === 'expired' || Date.now() - started > SIGN_IN_TIMEOUT_MS) {
          status.textContent = result.message || 'Sign-in did not finish. Try again.';
          attempt = null;
          connect.disabled = false;
          return;
        }
      } catch (error) {
        status.textContent = errorMessage(error);
      }
      poll(started);
    }, POLL_MS);
  }

  provider.addEventListener('input', refreshMethods);
  method.addEventListener('change', refreshMethods);
  cancel.onclick = close;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const entry = selected();
    if (!entry) return;
    connect.disabled = true;
    status.textContent = '';
    try {
      if (attempt && !code.hidden) {
        await api('/accounts/opencode/oauth/complete', {
          method: 'POST',
          body: { ...attempt, code: code.value.trim() },
        });
        attempt = null;
        finished('OpenCode account connected');
      } else if (isKey()) {
        await api('/accounts/opencode/key', {
          method: 'POST',
          body: { integrationID: entry.id, key: key.value, label: label.value },
        });
        key.value = '';
        finished('OpenCode account connected');
      } else {
        const result = await api('/accounts/opencode/oauth/start', {
          method: 'POST',
          body: { integrationID: entry.id, methodID: method.value.slice('oauth:'.length), label: label.value },
        });
        attempt = { integrationID: entry.id, attemptID: result.attemptID };
        openExternal(result.url);
        if (result.mode === 'code') {
          code.hidden = false;
          code.focus();
          connect.textContent = 'Finish';
          connect.disabled = false;
          status.textContent = result.instructions || 'Sign in in the page that opened, then paste the code here.';
        } else {
          status.textContent = result.instructions || 'Finish signing in in the page that opened.';
        }
        poll(Date.now());
      }
    } catch (error) {
      toast(errorMessage(error), 'err');
      status.textContent = errorMessage(error);
      connect.disabled = false;
    }
  };

  host.append(form);
  refreshMethods();
  provider.focus();
  api('/accounts/opencode/integrations')
    .then((data) => {
      integrations = data.integrations || [];
      options.replaceChildren(...integrations.map((entry) => element('option', { value: entry.name })));
      const fixed = preset && integrations.find((entry) => entry.id === preset.integrationID);
      if (!fixed) return;
      provider.value = fixed.name;
      refreshMethods();
      if ([...method.options].some((option) => option.value === preset.method)) method.value = preset.method;
      refreshMethods();
      provider.hidden = true;
      method.hidden = true;
      status.textContent = `Connect ${fixed.name}.`;
    })
    .catch((error) => {
      status.textContent = errorMessage(error);
    });
}
