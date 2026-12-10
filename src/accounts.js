// Provider accounts: the list in Settings › Provider accounts and the account
// chip in the chat composer. Switching an account in a chat keeps the chat's
// thread or session; the next turn simply runs as the chosen account.

const PROVIDER_NAMES = { claude: 'Claude', codex: 'ChatGPT / Codex', opencode: 'OpenCode' };
const KIND_NAMES = {
  subscription: 'Subscription token',
  api_key: 'API key',
  chatgpt: 'ChatGPT sign-in',
  cli: 'Claude Code sign-in',
  oauth: 'Sign-in',
  external: 'External credentials',
};

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child != null && child !== false));
  return node;
}

function limitLabel(minutes) {
  if (minutes >= 10_000) return 'Weekly';
  if (minutes === 300) return '5-hour';
  return minutes >= 60 ? `${Math.round(minutes / 60)}h` : `${minutes}m`;
}

// Five-hour and weekly windows for an account, newest data first.
export function accountLimits(account, { codexLimits, claudeLimits, openCodeLimits, now = new Date() }) {
  const rows = [];
  if (account.provider === 'codex' && account.active) {
    const limits = codexLimits?.rateLimits || codexLimits;
    for (const key of ['primary', 'secondary']) {
      const item = limits?.[key];
      if (!item || item.usedPercent == null) continue;
      rows.push({
        label: limitLabel(Number(item.windowDurationMins || 0)),
        used: Math.round(item.usedPercent),
        resetsAt: item.resetsAt ? new Date(item.resetsAt * 1000) : null,
      });
    }
  }
  if (
    account.provider === 'claude' &&
    claudeLimits &&
    (!claudeLimits.accountId || claudeLimits.accountId === account.id)
  ) {
    for (const [key, label] of [
      ['five_hour', '5-hour'],
      ['seven_day', 'Weekly'],
      ['seven_day_opus', 'Weekly Opus'],
    ]) {
      const item = claudeLimits[key];
      if (!item) continue;
      const resetsAt = item.resetsAt ? new Date(item.resetsAt) : null;
      // Claude reports a window only when a reply arrives; once its reset time
      // has passed, the old status and percentage no longer hold.
      if (resetsAt && resetsAt <= now) rows.push({ label, used: null, status: 'allowed', resetsAt: null });
      else rows.push({ label, used: item.usedPercent, status: item.status, resetsAt });
    }
  }
  // OpenCode reports usage for its subscription workspace, shown on the account signed in to that provider.
  if (account.provider === 'opencode' && account.active && openCodeLimits?.integrationID === account.integrationID) {
    for (const item of openCodeLimits.rows || []) {
      const resetsAt = item.resetsAt ? new Date(item.resetsAt) : null;
      if (resetsAt && resetsAt <= now) rows.push({ label: item.label, used: null, status: 'allowed', resetsAt: null });
      else
        rows.push({
          label: item.label,
          used: item.usedPercent,
          status: item.limited ? 'limited' : 'allowed',
          resetsAt,
        });
    }
  }
  return rows;
}

// When a usage window resets: the time alone today, the day and time after.
export function limitResetLabel(date, now = new Date()) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime()) || date <= now) return '';
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return `Resets ${time}`;
  return `Resets ${date.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
}

function limitBars(rows) {
  if (!rows.length) return null;
  return element(
    'div',
    { className: 'account-limits' },
    ...rows.map((row) => {
      const used = Number.isFinite(row.used) ? Math.max(0, Math.min(100, row.used)) : null;
      const reset = limitResetLabel(row.resetsAt);
      const bar = element('span', { className: 'account-limit-bar' }, element('i'));
      bar.firstChild.style.width = `${used ?? (row.status === 'allowed' ? 0 : 100)}%`;
      bar.classList.toggle('warn', (used ?? 0) >= 75 || (row.status && row.status !== 'allowed'));
      return element(
        'div',
        { className: 'account-limit' },
        element('span', { textContent: row.label }),
        bar,
        element('small', {
          textContent: used != null ? `${used}% used` : row.status === 'allowed' ? 'Available' : 'Limited',
        }),
        reset ? element('small', { className: 'account-limit-reset', textContent: reset }) : null,
      );
    }),
  );
}

export function wireAccounts({
  api,
  state,
  toast,
  errorMessage,
  confirmAction = (message) => window.confirm(message),
  onChange = () => {},
  onOpenCodeSignIn = () => {},
}) {
  let accounts = [];
  let palette = [];
  let claudeLimits = null;
  let openCodeLimits = null;
  let openCodeAvailable = false;
  let loading = null;

  async function refresh() {
    if (!state.connected) {
      accounts = [];
      render();
      return accounts;
    }
    loading ??= api('/accounts')
      .then((data) => {
        accounts = data.accounts || [];
        palette = data.palette || [];
        claudeLimits = data.claudeLimits || null;
        openCodeLimits = data.openCodeLimits || null;
        openCodeAvailable = data.openCodeAvailable === true;
        render();
        return accounts;
      })
      .catch(() => accounts)
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  function limitsSource() {
    return { codexLimits: state.rateLimits, claudeLimits, openCodeLimits };
  }

  // Show a change at once and send it in the background; if the service refuses it, put the list back.
  async function optimistic(change, send, done) {
    const before = accounts;
    accounts = change(accounts);
    render();
    try {
      await send();
      done?.();
      void refresh();
    } catch (error) {
      accounts = before;
      render();
      toast(errorMessage(error), 'err');
    }
  }

  async function activate(account, threadId = null) {
    const sameGroup = (other) => other.provider === account.provider && other.integrationID === account.integrationID;
    await optimistic(
      (list) => list.map((other) => (sameGroup(other) ? { ...other, active: other.id === account.id } : other)),
      () => api('/accounts/activate', { method: 'POST', body: { id: account.id, ...(threadId ? { threadId } : {}) } }),
      () => {
        toast(`Using ${account.label}`, 'info');
        onChange(account);
      },
    );
  }

  function accountRow(account) {
    const swatches = element(
      'div',
      { className: 'account-swatches', role: 'group', ariaLabel: `Colour for ${account.label}` },
      ...palette.map((colour) => {
        const swatch = element('button', {
          type: 'button',
          className: 'account-swatch',
          title: colour,
          ariaLabel: `Colour ${colour}`,
        });
        swatch.style.setProperty('--swatch', colour);
        swatch.setAttribute('aria-pressed', String(colour === account.color));
        swatch.onclick = async () => {
          await optimistic(
            (list) => list.map((other) => (other.id === account.id ? { ...other, color: colour } : other)),
            () => api('/accounts/update', { method: 'POST', body: { id: account.id, color: colour } }),
            () => onChange(account),
          );
        };
        return swatch;
      }),
    );
    const name = element('input', {
      className: 'account-name',
      value: account.label,
      maxLength: 60,
      ariaLabel: 'Account name',
      spellcheck: false,
    });
    const saveName = async () => {
      const label = name.value.trim();
      if (!label || label === account.label) {
        name.value = account.label;
        return;
      }
      try {
        await api('/accounts/update', { method: 'POST', body: { id: account.id, label } });
        toast('Account renamed', 'info');
        await refresh();
        onChange(account);
      } catch (error) {
        name.value = account.label;
        toast(errorMessage(error), 'err');
      }
    };
    name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') name.blur();
      if (event.key === 'Escape') {
        name.value = account.label;
        name.blur();
      }
    });
    name.addEventListener('blur', saveName);
    const use = element('button', {
      type: 'button',
      className: 'btn tiny',
      textContent: account.active ? 'In use' : 'Use',
      disabled: account.active,
    });
    use.onclick = () => activate(account);
    const remove = element('button', { type: 'button', className: 'btn tiny quiet', textContent: 'Remove' });
    remove.onclick = async () => {
      if (
        !confirmAction(
          account.provider === 'opencode'
            ? `Remove ${account.label}? OpenCode forgets this sign-in.`
            : `Remove ${account.label}? Its saved sign-in is deleted from this PC.`,
        )
      )
        return;
      try {
        await api('/accounts/remove', { method: 'POST', body: { id: account.id } });
        toast('Account removed', 'info');
        await refresh();
        onChange(account);
      } catch (error) {
        toast(errorMessage(error), 'err');
      }
    };
    const row = element(
      'div',
      { className: `account-row${account.active ? ' is-active' : ''}` },
      element('i', { className: 'account-dot' }),
      element(
        'div',
        { className: 'account-main' },
        name,
        element('small', { textContent: accountSubtitle(account) }),
        limitBars(accountLimits(account, limitsSource())),
      ),
      swatches,
      element('div', { className: 'account-actions' }, use, remove),
    );
    row.style.setProperty('--account', account.color);
    return row;
  }

  // OpenCode's own sign-in is its Console account; a credential for OpenAI, Groq and the like is that provider's
  // sign-in that OpenCode runs models with, so it is named for the provider and listed apart.
  function accountSubtitle(account) {
    if (account.provider !== 'opencode')
      return [PROVIDER_NAMES[account.provider], KIND_NAMES[account.kind]].filter(Boolean).join(' · ');
    return account.own
      ? ['OpenCode', account.integrationName, KIND_NAMES[account.kind]].filter(Boolean).join(' · ')
      : [account.integrationName, KIND_NAMES[account.kind], 'used by OpenCode'].filter(Boolean).join(' · ');
  }

  function openCodeGroup(list) {
    const own = list.filter((account) => account.own);
    const others = list.filter((account) => !account.own);
    if (!own.length && !others.length && !openCodeAvailable) return null;
    const signIn = element('button', { type: 'button', className: 'btn tiny', textContent: 'Sign in' });
    signIn.onclick = onOpenCodeSignIn;
    const placeholder = element(
      'div',
      { className: 'account-row' },
      element('i', { className: 'account-dot' }),
      element(
        'div',
        { className: 'account-main' },
        element('strong', { className: 'account-name-static', textContent: 'OpenCode Console' }),
        element('small', {
          textContent: 'Optional. Free models work without it; sign in for OpenCode Go or Zen and their usage.',
        }),
      ),
      element('div', { className: 'account-actions' }, signIn),
    );
    return element(
      'div',
      { className: 'account-group' },
      element('h3', { textContent: PROVIDER_NAMES.opencode }),
      ...(own.length ? own.map(accountRow) : [placeholder]),
      ...(others.length
        ? [
            element('h4', { className: 'account-subgroup', textContent: 'Other sign-ins saved in OpenCode' }),
            ...others.map(accountRow),
          ]
        : []),
    );
  }

  function renderList() {
    const host = document.getElementById('accounts-list');
    if (!host) return;
    if (!state.connected) {
      host.replaceChildren(
        element('p', { className: 'hint', textContent: 'Accounts appear when the local service connects.' }),
      );
      return;
    }
    const openCode = openCodeGroup(accounts.filter((account) => account.provider === 'opencode'));
    if (!accounts.length && !openCode) {
      host.replaceChildren(element('p', { className: 'hint', textContent: 'No accounts yet. Add one below.' }));
      return;
    }
    const groups = ['codex', 'claude']
      .map((provider) => [provider, accounts.filter((account) => account.provider === provider)])
      .filter(([, list]) => list.length);
    host.replaceChildren(
      ...groups.map(([provider, list]) =>
        element(
          'div',
          { className: 'account-group' },
          element('h3', { textContent: PROVIDER_NAMES[provider] }),
          ...list.map(accountRow),
        ),
      ),
      ...(openCode ? [openCode] : []),
    );
  }

  // The composer chip names the account a chat runs as: the main chat's, or a
  // docked chat's when renderChipFor is given its own chip, menu and chat.
  function chatProvider(chat) {
    const model = String(state.selectedModel || '');
    const provider =
      chat?.provider || (model.startsWith('claude') ? 'claude' : model.startsWith('opencode/') ? 'opencode' : 'codex');
    return PROVIDER_NAMES[provider] ? provider : null;
  }

  function renderChip() {
    renderChipFor(
      {
        chip: document.getElementById('chat-account-select'),
        menu: document.getElementById('chat-account-menu'),
        name: document.getElementById('chat-account-name'),
      },
      state.chat,
    );
  }

  function renderChipFor({ chip, menu, name }, chat) {
    if (!chip || !menu || !name) return;
    const provider = chatProvider(chat);
    const list = accounts.filter((account) => account.provider === provider);
    const chatAccount =
      list.find((account) => account.id === chat?.accountId) || list.find((account) => account.active);
    chip.hidden = !state.connected || !chatAccount;
    if (!chatAccount) return;
    chip.style.setProperty('--account', chatAccount.color);
    name.textContent = chatAccount.label;
    const limits = accountLimits(chatAccount, limitsSource());
    chip.title = [chatAccount.label, ...limits.map((row) => `${row.label}: ${row.used ?? '–'}% used`)].join('\n');
    // limitBars gives null when there are no limits to show.
    menu.replaceChildren(
      ...[
        element('h3', { textContent: `${PROVIDER_NAMES[provider]} accounts` }),
        ...list.map((account) => {
          const option = element(
            'button',
            { type: 'button', className: 'account-option' },
            element('i', { className: 'account-dot' }),
            element(
              'span',
              { className: 'account-option-main' },
              element('span', { textContent: account.label }),
              account.id === chatAccount.id
                ? element('small', { className: 'account-option-detail', textContent: KIND_NAMES[account.kind] || '' })
                : null,
            ),
            account.id === chatAccount.id ? element('small', { textContent: 'This chat' }) : null,
          );
          option.style.setProperty('--account', account.color);
          option.onclick = () => {
            menu.hidePopover();
            if (account.id !== chatAccount.id) activate(account, chat?.threadId || null);
          };
          return option;
        }),
        limitBars(limits),
        (() => {
          const manage = element('button', {
            type: 'button',
            className: 'account-option manage',
            textContent: 'Manage accounts',
          });
          manage.dataset.view = 'settings/providers';
          manage.onclick = () => menu.hidePopover();
          return manage;
        })(),
      ].filter(Boolean),
    );
  }

  function render() {
    renderList();
    renderChip();
  }

  return { refresh, render, renderChipFor, accounts: () => accounts, claudeLimits: () => claudeLimits };
}
