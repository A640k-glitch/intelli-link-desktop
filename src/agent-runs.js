import { marked } from './vendor/marked.esm.js';
import DOMPurify from './vendor/purify.es.js';
import { RUN_ANSWER_SANITIZE } from './markdown-safe.js';
import { splitMemoryCitations } from './message-text.js';
import { isLiveRun } from './work-state.js';
import { runStats, runMatchesFilter, runTimeLabel, runDurationLabel, runStateLabel, runActiveSnippet, runSteps, runGroup, runListGroups, orderRunsByActivity, runsEmptyCopy } from './runs-board.js';
import { historyOf, runsOf, scheduleState } from './runs-payload.js';

const PROVIDER_NAMES = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity' };

export function wireRuns({onInventory,api, invoke, isTauri, state, navigate, allModels, upgradeSelects, providerMark = () => '', openThread = null, openWorkspace = null}) {
  const get = id => document.getElementById(id);
  const dialog = get('run-dialog');
  const teamDialog = get('team-dialog');
  const host = get('run-list');
  const scheduleHost = get('schedule-list');
  const scheduleDialog = get('schedule-dialog');
  let scheduleData = { schedules: [], paused: false, available: false, uptimeOnly: true };
  let editingScheduleId = null;
  const scheduleDays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const notice = get('run-connection');
  // Remember how many runs were in view last time, so on the next launch the
  // page starts in the same layout and holds the list's space while /runs
  // loads, instead of showing the empty-state cards and then jumping.
  const RUNS_SEEN_KEY = 'il-runs-in-view';
  const applyRunsLayout = count => {
    get('runs-section').closest('.runs-page')?.classList.toggle('has-runs', count > 0);
    get('runs-section').hidden = count === 0;
  };
  // The list's height alone is not enough: the stats strip and the selected
  // run's details also arrive with /runs, so hold the whole block's height.
  const RUNS_SPACE_KEY = 'il-runs-space';
  const holdRunsSpace = on => {
    const stats = get('run-stats');
    const section = get('runs-section');
    let space = 0;
    if (on) try { space = Number(localStorage.getItem(RUNS_SPACE_KEY)) || 0; } catch {}
    if (stats && on) stats.hidden = false;
    stats?.classList.toggle('is-pending', on);
    section.style.minHeight = on && space > 0 ? space + 'px' : '';
  };
  try {
    const seen = Math.min(5, Number(localStorage.getItem(RUNS_SEEN_KEY)) || 0);
    if (seen > 0) { applyRunsLayout(seen); host.style.setProperty('--runs-pending-rows', String(seen)); host.classList.add('is-pending'); holdRunsSpace(true); }
  } catch {}
  const setNotice = message => {
    const next = String(message || '');
    if (notice.textContent !== next) notice.textContent = next;
  };
  const panels = new Map();
  let polling = false;
  // A change that arrives during a refresh triggers one more refresh after it.
  let refreshAgain = false;
  const providerField = get('run-provider');
  const modelField = get('run-model');
  const effortField = get('run-effort');
  const leadProviderField = get('team-lead-provider');
  const leadModelField = get('team-lead-model');
  const leadEffortField = get('team-lead-effort');
  const workerProviderField = get('team-worker-provider');
  // Subagents may run on another provider than the lead (a relayed team).
  const workerProvider = () => workerProviderField.value || leadProviderField.value;
  function fillWorkerProviders(selected = workerProviderField.value) {
    const others = providersFor().filter(provider => provider !== leadProviderField.value);
    workerProviderField.replaceChildren(new Option('Same as lead', ''), ...others.map(provider => {
      const option = new Option(providerNames[provider], provider);
      option.dataset.provider = provider;
      return option;
    }));
    workerProviderField.value = others.includes(selected) ? selected : '';
    updateRelayNote();
  }
  function updateRelayNote() {
    const note = get('team-relay-note');
    if (!note) return;
    const mixed = Boolean(workerProviderField.value);
    note.hidden = !mixed;
    get('team-shared-row').hidden = !mixed;
    if (!mixed) get('team-shared').checked = false;
    note.textContent = mixed ? `${providerNames[leadProviderField.value]} leads and reviews; ${providerNames[workerProviderField.value]} subagents do the assignments. Reports go back to the lead. Writers use separate Git worktrees by default. Review their assignments before they start.` : '';
  }
  function refillAssignmentModels() {
    assignmentList.querySelectorAll('.team-assignment-row').forEach(row => {
      const model = row.querySelector('.team-agent-model');
      fillModels(model, workerProvider(), 'Lead chooses', model.value);
      updateAssignmentEffort(row);
    });
  }
  const assignmentList = get('team-assignments');
  const autoPlanField = get('team-auto-plan');
  const manualSettings = get('team-manual-settings');
  let assignmentSequence = 0;
  const providerNames = {codex:'ChatGPT / Codex',claude:'Claude',opencode:'OpenCode',antigravity:'Antigravity'};
  const modelsFor = provider => allModels().filter(model => model.provider === provider && !model.addon);
  const providersFor = () => [...new Set(allModels().filter(model => !model.addon).map(model => model.provider))]
    .filter(provider => providerNames[provider]);
  function fillProviders(select, selected = '') {
    const providers = providersFor();
    const fallback = providers.includes(selected) ? selected : providers.includes('codex') ? 'codex' : providers[0] || 'codex';
    select.replaceChildren(...(providers.length ? providers : ['codex']).map(provider => {
      const option = new Option(providerNames[provider], provider);
      option.dataset.provider = provider;
      return option;
    }));
    select.value = fallback;
    select.dispatchEvent(new Event('change', {bubbles:true}));
    return fallback;
  }
  function suggestedAgentName(task, index, currentNameField = null) {
    const value = String(task || '').toLowerCase();
    const categories = [
      [/\b(?:design|visual|ui|ux|layout|style|graphic)\b/, 'Designer'],
      [/\b(?:research|source|search|compare|investigate)\b/, 'Researcher'],
      [/\b(?:review|audit|inspect|analyse|analyze)\b/, 'Reviewer'],
      [/\b(?:test|verify|qa|quality)\b/, 'Tester'],
      [/\b(?:document|docs|readme|guide|copy)\b/, 'Writer'],
      [/\b(?:security|auth|permission|access)\b/, 'Security'],
      [/\b(?:api|backend|server|endpoint)\b/, 'API agent'],
      [/\b(?:data|database|schema|query)\b/, 'Data agent'],
      [/\b(?:build|implement|develop|code|fix)\b/, 'Builder'],
    ];
    const base = categories.find(([pattern]) => pattern.test(value))?.[1] || 'Agent ' + (index + 1);
    let candidate = base;
    let suffix = 2;
    const taken = new Set([...assignmentList.querySelectorAll('.team-agent-name')]
      .filter(field => field !== currentNameField).map(field => field.value.trim().toLowerCase()));
    while (taken.has(candidate.toLowerCase())) candidate = base + ' ' + suffix++;
    return candidate;
  }
  function fillModels(select, provider, defaultLabel, selected = '') {
    // Keep the same order as the chat model picker: free/agent models first,
    // then models that work without an extra key, then key-gated models.
    const models = modelsFor(provider).slice().sort((a, b) => {
      const aFree = (a.isFree || a.isAgent) ? 1 : 0;
      const bFree = (b.isFree || b.isAgent) ? 1 : 0;
      if (aFree !== bFree) return bFree - aFree;
      const aKey = a.needsApiKey ? 1 : 0;
      const bKey = b.needsApiKey ? 1 : 0;
      if (aKey !== bKey) return aKey - bKey;
      return (a.displayName || a.id).localeCompare(b.displayName || b.id);
    });
    // A provider or model that is out of usage is marked and never preselected.
    const blocked = id => (state.usageBlocks || []).some(block => block.resetAt > Date.now() && block.provider === provider && (!block.model || block.key === provider || block.model === id));
    const options = models.map(model => {
      const option = new Option(blocked(model.id) ? `${model.displayName} · out of usage` : model.displayName, model.id);
      option.dataset.provider = model.provider;
      if (model.isAgent) option.dataset.badge = 'agent';
      else if (model.isFree) option.dataset.badge = 'free';
      else if (model.needsApiKey) option.dataset.badge = 'key';
      return option;
    });
    select.replaceChildren(new Option(defaultLabel, ''), ...options);
    if (models.some(model => model.id === selected) && !blocked(selected)) select.value = selected;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function fillReasoning(select, provider, modelId, defaultLabel, selected = '') {
    const model = modelsFor(provider).find(item => item.id === modelId);
    const options = (model?.reasoning || []).map(option => {
      const value = option.reasoningEffort;
      return new Option(value[0].toUpperCase() + value.slice(1), value);
    });
    select.replaceChildren(new Option(defaultLabel, ''), ...options);
    if (options.some(option => option.value === selected)) select.value = selected;
    select.disabled = options.length === 0;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function setScheduleProviderOptions(selectedProvider = '', selectedModel = '', effort = '') {
    const providerSelect = get('schedule-provider');
    const providers = providersFor();
    const list = providers.length ? providers : ['codex'];
    const chosen = list.includes(selectedProvider) ? selectedProvider : list.includes('codex') ? 'codex' : list[0];
    if (providerSelect) {
      providerSelect.replaceChildren(...list.map(provider => {
        const option = new Option(providerNames[provider] || provider, provider);
        option.dataset.provider = provider;
        return option;
      }));
      providerSelect.value = chosen;
    }
    setScheduleModelOptions(selectedModel, effort, chosen);
  }
  function setScheduleModelOptions(selected = '', effort = '', provider = get('schedule-provider')?.value || 'codex') {
    const models = modelsFor(provider).slice().sort((a, b) => {
      const aFree = (a.isFree || a.isAgent) ? 1 : 0;
      const bFree = (b.isFree || b.isAgent) ? 1 : 0;
      if (aFree !== bFree) return bFree - aFree;
      return (a.displayName || a.id).localeCompare(b.displayName || b.id);
    });
    const field = get('schedule-model');
    field.replaceChildren(...models.map(model => {
      const label = model.isFree ? `${model.displayName || model.id} (Free)` : (model.displayName || model.id);
      return new Option(label, model.id);
    }));
    if (models.some(model => model.id === selected)) field.value = selected;
    const model = models.find(item => item.id === field.value);
    const reasoning = get('schedule-effort');
    reasoning.replaceChildren(new Option('Provider default', ''), ...(model?.reasoning || []).map(option => {
      const value = option.reasoningEffort;
      return new Option(value[0].toUpperCase() + value.slice(1), value);
    }));
    if ([...reasoning.options].some(option => option.value === effort)) reasoning.value = effort;
    reasoning.disabled = !model?.reasoning?.length;
    field.disabled = !models.length;
  }
  function setScheduleWeekdays(days = []) {
    get('schedule-weekdays').querySelectorAll('input').forEach(input => { input.checked = days.includes(Number(input.value)); });
  }
  function renderSchedules() {
    get('schedule-pause-all').textContent = scheduleData.paused ? 'Resume all' : 'Pause all';
    get('schedule-pause-all').disabled = !scheduleData.schedules.some(item => !item.archivedAt);
    get('schedule-create').disabled = !scheduleData.policyVerified;
    const status = get('schedule-status');
    status.textContent = !scheduleData.policyVerified
      ? 'Scheduling is unavailable until the installed Codex read-only sandbox passes a disposable-repository safety check.'
      : !scheduleData.available
        ? 'Scheduling is unavailable because Windows sleep detection is not active.'
        : scheduleData.paused ? 'All scheduled runs are paused.' : '';
    scheduleHost.replaceChildren();
    if (!scheduleData.schedules.length) {
      const empty = document.createElement('p'); empty.className = 'schedule-empty'; empty.textContent = 'No schedules yet.'; scheduleHost.append(empty);
    }
    for (const item of scheduleData.schedules) {
      const row = document.createElement('article'); row.className = 'schedule-row';
      const info = document.createElement('div'); info.className = 'schedule-info';
      const title = document.createElement('h3'); title.textContent = item.title;
      const detail = document.createElement('p');
      const cadence = item.cadenceKind === 'weekly' ? `Every ${item.daysOfWeek.map(day => scheduleDays[day]).join(', ')}` : 'Every day';
      const next = item.nextRunAt ? new Date(item.nextRunAt).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short', timeZone:item.timezone}) : 'No next run';
      const outcome = item.lastOutcome ? `Last: ${item.lastOutcome.state}${item.lastOutcome.finishedAt ? ` · ${new Date(item.lastOutcome.finishedAt).toLocaleString()}` : ''}` : 'No runs yet';
      const providerLabel = PROVIDER_NAMES[item.provider || 'codex'] || 'Codex';
      const modelShort = String(item.model || '').replace(/^(?:antigravity|opencode)\//i, '');
      detail.textContent = `${item.archivedAt ? 'Archived · ' : ''}${providerLabel}${modelShort ? ` (${modelShort})` : ''} · ${cadence} at ${item.timeOfDay} · ${item.timezone} · Next: ${item.archivedAt ? 'Not scheduled' : next} · ${outcome}`;
      const folder = document.createElement('small'); folder.textContent = item.cwd;
      info.append(title, detail, folder);
      const controls = document.createElement('div'); controls.className = 'schedule-row-actions';
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'btn tiny'; toggle.textContent = item.enabled ? 'Pause' : 'Enable'; toggle.disabled = Boolean(item.archivedAt) || !scheduleData.available || item.active;
      toggle.onclick = async () => {
        try {
          if (!item.enabled && !window.confirm(`Enable “${item.title}”? It will run with workspace-write Codex access, at most once per day for this schedule and three times per day across schedules. Next run: ${next}.`)) return;
          await api('/schedules/toggle', {method:'POST',body:{id:item.id,enabled:!item.enabled,confirmed:!item.enabled}}); await refreshSchedules();
        } catch(error) { setScheduleNotice(error.message); }
      };
      const run = document.createElement('button'); run.type = 'button'; run.className = 'btn tiny'; run.textContent = 'Run now'; run.disabled = Boolean(item.archivedAt) || !scheduleData.available || item.active;
      run.onclick = async () => {
        run.disabled = true;
        try { await api('/schedules/run',{method:'POST',body:{id:item.id,requestId:crypto.randomUUID()}}); await refreshSchedules(); await loadHistory(item.id); }
        catch(error) { setScheduleNotice(error.message); }
        finally { run.disabled = false; }
      };
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'btn tiny'; edit.textContent = 'Edit'; edit.onclick = () => openScheduleForm(item);
      const archive = document.createElement('button'); archive.type = 'button'; archive.className = 'btn tiny'; archive.textContent = 'Archive';
      archive.onclick = async () => { if (!window.confirm(`Archive “${item.title}”? It will stop future runs; its history will remain available.`)) return; try { await api('/schedules/archive',{method:'POST',body:{id:item.id}}); await refreshSchedules(); await loadHistory(item.id); } catch(error) { setScheduleNotice(error.message); } };
      const history = document.createElement('button'); history.type='button'; history.className='btn tiny'; history.textContent='History'; history.onclick=()=>loadHistory(item.id);
      edit.hidden = Boolean(item.archivedAt); archive.hidden = Boolean(item.archivedAt);
      controls.append(toggle,run,edit,history,archive); row.append(info,controls); scheduleHost.append(row);
    }
  }
  function setScheduleNotice(message) { get('schedule-status').textContent = String(message || ''); }
  async function refreshSchedules() {
    if (!state.connected) return;
    try { scheduleData = scheduleState(await api('/schedules')); renderSchedules(); }
    catch(error) { setScheduleNotice(error.message); }
  }
  async function loadHistory(id) {
    try {
      const result = await api(`/schedules/history?id=${encodeURIComponent(id)}&limit=50`);
      const container = get('schedule-history-items'); container.replaceChildren();
      const history = document.createElement('ol'); history.className='schedule-history-list';
      for (const item of historyOf(result)) {
        const li=document.createElement('li'); const when=document.createElement('strong'); when.textContent=`${new Date(item.dueAt).toLocaleString()} · ${item.trigger === 'manual' ? 'Run now' : 'Scheduled'} · ${item.state}`;
        const summary=document.createElement('p'); summary.textContent=item.error || item.summary || 'No summary was recorded.';
        const freshness=document.createElement('small'); freshness.textContent='Fresh thread · no prior thread memory'; li.append(when,summary,freshness); history.append(li);
      }
      if (!history.children.length) { const empty=document.createElement('p'); empty.textContent='No runs recorded yet.'; container.append(empty); }
      else container.append(history);
      const panel=get('schedule-history'); panel.hidden=false; panel.open=true;
    } catch(error) { setScheduleNotice(error.message); }
  }
  function openScheduleForm(item = null, values = {}) {
    editingScheduleId = item?.id || null;
    get('schedule-form-error').textContent = '';
    get('schedule-dialog-title').textContent = item ? 'Edit scheduled report' : 'Review scheduled report';
    get('schedule-save').textContent = item ? 'Save changes' : 'Save disabled draft';
    get('schedule-name').value = item?.title || values.title || '';
    get('schedule-cwd').value = item?.cwd || values.cwd || '';
    get('schedule-task').value = item?.task || values.task || '';
    get('schedule-cwd').dataset.verified = 'true';
    const zones = [...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])];
    const zoneField=get('schedule-timezone'); zoneField.replaceChildren(...zones.map(zone=>new Option(zone,zone)));
    const timezone=item?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    if (zones.includes(timezone)) zoneField.value=timezone;
    const scheduleProvider = item?.provider || values.provider || 'codex';
    setScheduleProviderOptions(scheduleProvider, item?.model || values.model || modelsFor(scheduleProvider)[0]?.id || '', item?.effort || values.effort || '');
    get('schedule-cadence').value=item?.cadenceKind || 'daily'; get('schedule-time').value=item?.timeOfDay || '08:00';
    setScheduleWeekdays(item?.daysOfWeek || []);
    get('schedule-weekdays').hidden=get('schedule-cadence').value !== 'weekly';
    if (!scheduleDialog.open) scheduleDialog.showModal();
  }
  get('schedule-provider')?.addEventListener('change', () => setScheduleModelOptions('', '', get('schedule-provider').value));
  get('schedule-model').addEventListener('change', () => setScheduleModelOptions(get('schedule-model').value, '', get('schedule-provider')?.value || 'codex'));
  get('schedule-cadence').addEventListener('change', () => { get('schedule-weekdays').hidden=get('schedule-cadence').value !== 'weekly'; });
  get('schedule-create').onclick = () => openScheduleForm();
  get('schedule-cancel').onclick = () => scheduleDialog.close();
  get('schedule-pause-all').onclick = async () => { try { const paused=!scheduleData.paused; await api('/schedules/pause-all',{method:'POST',body:{paused}}); await refreshSchedules(); } catch(error) { setScheduleNotice(error.message); } };
  get('schedule-browse').onclick = async () => {
    const field=get('schedule-cwd'), button=get('schedule-browse'); button.disabled=true; get('schedule-form-error').textContent='Choose the exact project folder…'; field.value=''; field.dataset.verified='false';
    try { const selected=isTauri?await invoke('pick_folder',{title:'Choose the exact project folder for this schedule',start:null}):(await api('/pick-folder',{method:'POST',body:{title:'Choose the exact project folder for this schedule'}})).path;
      if(!selected) throw Error('Choose a project folder before saving.'); const verified=await api('/folder/verify',{method:'POST',body:{path:selected}}); if(!verified?.verified||!verified.path) throw Error('The selected folder could not be verified.'); field.value=verified.path; field.dataset.verified='true'; get('schedule-form-error').textContent='';
    } catch(error) { get('schedule-form-error').textContent=error.message; } finally { button.disabled=false; }
  };
  get('schedule-form').onsubmit=async event=>{
    event.preventDefault(); const field=get('schedule-cwd');
    if(field.dataset.verified!=='true'||!field.value) { get('schedule-form-error').textContent='Choose a project folder before saving.'; return; }
    const cadenceKind=get('schedule-cadence').value;
    const daysOfWeek=cadenceKind==='weekly'?[...get('schedule-weekdays').querySelectorAll('input:checked')].map(input=>Number(input.value)):[];
    if(cadenceKind==='weekly'&&!daysOfWeek.length) { get('schedule-form-error').textContent='Choose at least one day.'; return; }
    const selectedProvider = get('schedule-provider')?.value || 'codex';
    const definition={title:get('schedule-name').value.trim(),cwd:field.value,provider:selectedProvider,model:get('schedule-model').value,effort:get('schedule-effort').value||null,task:get('schedule-task').value.trim(),policyVersion:selectedProvider==='codex'?'codex-read-only-v1':'provider-read-only-v1',cadenceKind,timeOfDay:get('schedule-time').value,daysOfWeek,timezone:get('schedule-timezone').value};
    const button=get('schedule-save'); button.disabled=true;
    try { if(editingScheduleId) await api('/schedules/update',{method:'POST',body:{id:editingScheduleId,patch:definition}}); else await api('/schedules',{method:'POST',body:definition}); scheduleDialog.close(); await refreshSchedules(); }
    catch(error) { get('schedule-form-error').textContent=error.message; } finally { button.disabled=false; }
  };
  function updateTeamLeadEffort(selected = leadEffortField.value) {
    const provider = leadProviderField.value;
    const modelId = leadModelField.value || modelsFor(provider)[0]?.id || '';
    fillReasoning(leadEffortField, provider, modelId, 'Provider default', selected);
  }
  function updateAssignmentEffort(row, selected = row.querySelector('.team-agent-effort').value) {
    const provider = workerProvider();
    const sameProvider = provider === leadProviderField.value;
    const review = row.querySelector('.team-review-only');
    review.parentElement.hidden = sameProvider || provider !== 'codex';
    if (review.parentElement.hidden) review.checked = false;
    const modelId = row.querySelector('.team-agent-model').value || (sameProvider ? leadModelField.value : '') || modelsFor(provider)[0]?.id || '';
    fillReasoning(row.querySelector('.team-agent-effort'), provider, modelId, 'Lead chooses', selected);
  }
  function addAssignment({name = '', task = '', model = '', effort = ''} = {}) {
    if (assignmentList.children.length >= 4) { get('team-error').textContent = 'A team can have up to four teammates.'; return; }
    const row = document.createElement('fieldset');
    row.className = 'team-assignment-row';
    row.dataset.assignment = String(++assignmentSequence);
    const head = document.createElement('div');
    head.className = 'team-assignment-head';
    const nameLabel = document.createElement('label');
    nameLabel.className = 'field';
    const nameTitle = document.createElement('span'); nameTitle.textContent = 'Name';
    const nameInput = document.createElement('input');
    nameInput.className = 'input team-agent-name'; nameInput.maxLength = 48; nameInput.required = true;
    nameInput.value = name; nameInput.placeholder = 'Teammate ' + (assignmentList.children.length + 1);
    nameInput.dataset.userEdited = name ? 'true' : 'false';
    nameInput.addEventListener('input', () => { nameInput.dataset.userEdited = 'true'; });
    nameLabel.append(nameTitle, nameInput);
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'icon-btn team-agent-remove'; remove.setAttribute('aria-label', 'Remove teammate'); remove.title = 'Remove teammate';
    remove.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-close"/></svg>';
    remove.addEventListener('click', () => row.remove());
    head.append(nameLabel, remove);
    const taskLabel = document.createElement('label'); taskLabel.className = 'field';
    const taskTitle = document.createElement('span'); taskTitle.textContent = 'Task';
    const taskInput = document.createElement('textarea');
    taskInput.className = 'team-agent-task'; taskInput.required = true; taskInput.maxLength = 1500; taskInput.rows = 2;
    taskInput.value = task; taskInput.placeholder = 'Describe the work and what a good result looks like.';
    taskInput.addEventListener('input', () => {
      if (nameInput.dataset.userEdited !== 'true') {
        nameInput.value = suggestedAgentName(taskInput.value, assignmentList.children.length, nameInput);
      }
    });
    taskInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      if (!taskInput.value.trim()) return;
      event.preventDefault();
      if (assignmentList.children.length >= 4) {
        get('team-error').textContent = 'A team can have up to four teammates.';
        return;
      }
      get('team-error').textContent = '';
      addAssignment();
      const next = assignmentList.lastElementChild;
      requestAnimationFrame(() => next?.querySelector('.team-agent-task')?.focus());
    });
    taskLabel.append(taskTitle, taskInput);
    const choices = document.createElement('div'); choices.className = 'team-agent-choices';
    const modelLabel = document.createElement('label'); modelLabel.className = 'field';
    const modelTitle = document.createElement('span'); modelTitle.textContent = 'Model';
    const modelSelect = document.createElement('select'); modelSelect.className = 'select team-agent-model';
    fillModels(modelSelect, workerProvider(), 'Lead chooses', model);
    modelLabel.append(modelTitle, modelSelect);
    const effortLabel = document.createElement('label'); effortLabel.className = 'field';
    const effortTitle = document.createElement('span'); effortTitle.textContent = 'Reasoning';
    const effortSelect = document.createElement('select'); effortSelect.className = 'select team-agent-effort';
    effortLabel.append(effortTitle, effortSelect);
    modelSelect.addEventListener('change', () => updateAssignmentEffort(row));
    choices.append(modelLabel, effortLabel);
    const review = document.createElement('label');
    review.innerHTML = '<input type="checkbox" class="team-review-only"> Read-only reviewer';
    row.append(head, taskLabel, choices, review);
    assignmentList.append(row);
    // These selects are created after the app's initial select upgrade pass.
    // Upgrade them now so the normal themed picker works on every new row.
    upgradeSelects();
    updateAssignmentEffort(row, effort);
  }
  function updateTeamPlanningMode() {
    const automatic = autoPlanField.checked;
    autoPlanField.setAttribute('aria-checked', String(automatic));
    manualSettings.hidden = automatic;
    manualSettings.querySelectorAll('input,textarea,select,button').forEach(control => { control.disabled = automatic; });
    get('team-mode-copy').textContent = automatic
      ? 'The lead chooses 1–4 teammates and splits up the work.'
      : 'Add each teammate’s name and task. Model and reasoning choices are optional.';
    try { localStorage.setItem('intelli-link-team-planning-mode', automatic ? 'lead' : 'manual'); } catch {}
    if (!automatic && !assignmentList.children.length) addAssignment();
    get('team-error').textContent = '';
  }
  try { autoPlanField.checked = localStorage.getItem('intelli-link-team-planning-mode') !== 'manual'; }
  catch { autoPlanField.checked = true; }
  updateTeamPlanningMode();
  autoPlanField.addEventListener('change', updateTeamPlanningMode);
  function refreshTeamModels() {
    const preferredProvider = state.chat?.provider || allModels().find(model => model.id === state.selectedModel)?.provider || 'codex';
    fillProviders(leadProviderField, preferredProvider);
    const selectedProvider = leadProviderField.value;
    const preferred = state.chat?.provider === selectedProvider ? state.chat.model
      : allModels().find(model => model.id === state.selectedModel && model.provider === selectedProvider)?.id;
    fillModels(leadModelField, selectedProvider, 'Provider default', preferred);
    updateTeamLeadEffort();
    fillWorkerProviders();
    refillAssignmentModels();
  }
  async function chooseVerifiedFolder(field, title, errorSelector) {
    const button = field.closest('form')?.querySelector(field.id === 'team-cwd' ? '#team-browse' : '#run-browse');
    if (button) button.disabled = true;
    get(errorSelector).textContent = 'Choose the exact project folder…';
    field.value = '';
    field.dataset.verified = 'false';
    try {
      const selected = isTauri
        ? await invoke('pick_folder', { title, start: null })
        : (await api('/pick-folder', {method:'POST',body:{title}})).path;
      if (!selected) { get(errorSelector).textContent = 'No folder selected. Choose a project folder before launching.'; return; }
      const verified = await api('/folder/verify', {method:'POST',body:{path:selected}});
      if (!verified?.verified || !verified.path) throw Error('The folder could not be verified by the local service.');
      field.value = verified.path;
      field.dataset.verified = 'true';
      get(errorSelector).textContent = '';
    } catch(error) {
      field.value = '';
      field.dataset.verified = 'false';
      get(errorSelector).textContent = error.message;
    } finally {
      if (button) button.disabled = false;
    }
  }
  async function verifyLaunchFolder(field) {
    if (field.dataset.verified !== 'true' || !field.value) throw Error('Choose the project folder with the folder picker before launching.');
    const result = await api('/folder/verify', {method:'POST',body:{path:field.value}});
    const normalize = value => String(value || '').replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase();
    if (!result?.verified || normalize(result.path) !== normalize(field.value)) {
      field.value = '';
      field.dataset.verified = 'false';
      throw Error('The selected folder path changed. Choose the project folder again to confirm the exact location.');
    }
    return result.path;
  }
  leadModelField.addEventListener('change', () => {
    updateTeamLeadEffort();
    assignmentList.querySelectorAll('.team-assignment-row').forEach(row => updateAssignmentEffort(row));
  });
  leadProviderField.addEventListener('change', () => {
    const previous = leadModelField.value;
    fillModels(leadModelField, leadProviderField.value, 'Provider default', previous);
    updateTeamLeadEffort();
    fillWorkerProviders();
    refillAssignmentModels();
  });
  workerProviderField.addEventListener('change', () => { updateRelayNote(); refillAssignmentModels(); });
  get('team-add-agent').addEventListener('click', () => addAssignment());
  function updateReasoning() {
    const previous = effortField.value;
    const model = modelsFor(providerField.value).find(item => item.id === modelField.value);
    const options = (model?.reasoning || []).map(option => new Option(
      option.reasoningEffort[0].toUpperCase() + option.reasoningEffort.slice(1), option.reasoningEffort));
    effortField.replaceChildren(new Option('Provider default', ''), ...options);
    if (options.some(option => option.value === previous)) effortField.value = previous;
    effortField.disabled = options.length === 0;
    effortField.dispatchEvent(new Event('change', {bubbles:true}));
  }
  modelField.onchange = updateReasoning;
  providerField.addEventListener('change', () => {
    const previous = modelField.value;
    fillModels(modelField, providerField.value, 'Provider default', previous);
    updateReasoning();
  });
  // Figma v2 "Agent runs" (24:1538): a list of rows grouped Active / Today /
  // Earlier; the selected run's details open under its row.
  let selectedId = '';
  let runFilter = 'all';
  let lastRuns = [];
  let elapsedTicker = null;
  function updateLiveElapsedTimes(now = Date.now()) {
    for (const run of lastRuns) {
      if (runGroup(run) !== 'running') continue;
      const entry = panels.get(run.id);
      if (!entry?.row.isConnected) continue;
      const label = runTimeLabel(run, now);
      const timeNode = entry.row.querySelector('.run-time');
      if (timeNode && timeNode.textContent !== label) timeNode.textContent = label;
      const inlineElapsed = entry.row.querySelector('.run-state-elapsed');
      if (inlineElapsed) {
        const timeHidden = !timeNode || timeNode.offsetWidth === 0;
        inlineElapsed.hidden = !timeHidden || !label;
        const inlineText = label ? `· ${label}` : '';
        if (inlineElapsed.textContent !== inlineText) inlineElapsed.textContent = inlineText;
      }
    }
  }
  function syncElapsedTicker() {
    const hasRunning = lastRuns.some(run => runGroup(run) === 'running');
    const visible = state.currentView === 'runs' || state.dockedViews?.has('runs');
    if (hasRunning && visible) {
      if (!document.hidden) requestAnimationFrame(() => updateLiveElapsedTimes());
      if (!elapsedTicker) {
        elapsedTicker = setInterval(() => {
          if (state.currentView !== 'runs' && !state.dockedViews?.has('runs')) {
            clearInterval(elapsedTicker);
            elapsedTicker = null;
            return;
          }
          if (document.hidden) return;
          updateLiveElapsedTimes();
        }, 1000);
      }
    } else if (elapsedTicker) {
      clearInterval(elapsedTicker);
      elapsedTicker = null;
    }
  }
  let elapsedResizeRaf = 0;
  window.addEventListener('resize', () => {
    if (elapsedResizeRaf || document.hidden) return;
    if (state.currentView !== 'runs' && !state.dockedViews?.has('runs')) return;
    if (!lastRuns.some(run => runGroup(run) === 'running')) return;
    elapsedResizeRaf = requestAnimationFrame(() => {
      elapsedResizeRaf = 0;
      updateLiveElapsedTimes();
    });
  }, { passive: true });
  // A run's details open right under its row; clicking the row again closes them.
  function selectRun(id) {
    selectedId = selectedId === id ? '' : id;
    renderSelection();
  }
  function renderSelection() {
    for (const [id, entry] of panels) {
      const on = id === selectedId;
      entry.row.classList.toggle('is-selected', on);
      entry.row.setAttribute('aria-expanded', on ? 'true' : 'false');
    }
    for (const [id, entry] of panels) if (id !== selectedId) entry.body.remove();
    const entry = panels.get(selectedId);
    if (entry?.row.isConnected && entry.row.nextElementSibling !== entry.body) entry.row.after(entry.body);
    else if (entry && !entry.row.isConnected) entry.body.remove();
  }
  function panel(run) {
    let entry = panels.get(run.id);
    if (!entry) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'run-row';
      row.dataset.runId = run.id;
      row.innerHTML = '<span class="run-mark" aria-hidden="true"></span><span class="run-summary-copy"><strong></strong><span class="run-row-meta"><span class="run-folder-badge"></span><span class="run-model-badge"></span><small class="run-snippet"></small></span></span><span class="run-time"></span><span class="run-state"></span>';
      row.onclick = () => selectRun(run.id);
      const body = document.createElement('div');
      body.className = 'run-detail';
      body.innerHTML = '<header class="run-detail-head"><span class="run-mark" aria-hidden="true"></span><div><strong class="run-detail-title"></strong><small class="run-detail-started"></small></div></header><dl class="run-meta"></dl><p class="run-description"></p><p class="run-task"></p><div class="run-steps-wrap"><h3>Steps</h3><ol class="run-steps"></ol></div><div class="run-answer"></div><details class="run-output"><summary>Command output</summary><pre tabindex="0" aria-label="Agent command output"></pre></details><div class="run-actions"><button type="button" class="btn primary run-respond" hidden>Respond / Approve</button><button type="button" class="btn run-open-chat" hidden>Open transcript</button><button type="button" class="btn quiet run-retry" hidden>Retry</button><button type="button" class="btn quiet run-interrupt"><svg class="ic" aria-hidden="true"><use href="#i-stop"/></svg>Stop</button><button type="button" class="btn quiet run-remove-worktree" hidden>Remove branch folder</button><button type="button" class="btn quiet run-schedule-action">Schedule this task</button></div>';
      entry = { row, body, run };
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'btn run-review-workspace';
      review.textContent = 'Review changes';
      review.onclick = () => openWorkspace?.(entry.run);
      body.querySelector('.run-actions').prepend(review);
      body.querySelector('.run-respond').onclick = () => { const id = entry.run.threadId; if (id) openThread?.(id); };
      body.querySelector('.run-open-chat').onclick = () => { const id = entry.run.threadId; if (id) openThread?.(id); };
      body.querySelector('.run-retry').onclick = async event => {
        const button = event.currentTarget;
        const target = entry.run;
        if (!target?.cwd || !target?.title) return;
        button.disabled = true;
        try {
          await api('/runs', {
            method: 'POST',
            body: {
              task: target.title,
              cwd: target.cwd,
              provider: target.provider || 'codex',
              model: target.model || undefined,
              effort: target.effort || undefined,
              worktree: Boolean(target.branch),
            },
          });
          await refresh();
        } catch (error) { setNotice(error.message); }
        finally { button.disabled = false; }
      };
      body.querySelector('.run-interrupt').onclick = async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await api('/runs/interrupt',{method:'POST',body:{id:entry.run.id}}); await refresh(); }
        catch(error){ setNotice(error.message); }
        finally { button.disabled = false; }
      };
      body.querySelector('.run-remove-worktree').onclick = async event => {
        const button = event.currentTarget;
        if (!window.confirm(`Remove the folder for branch ${entry.run.branch}?\n\nThe branch and its commits stay in the repository. Uncommitted changes block removal.`)) return;
        button.disabled = true;
        try { await api('/runs/remove-worktree',{method:'POST',body:{id:entry.run.id}}); await refresh(); }
        catch(error){ setNotice(error.message); }
        finally { button.disabled = false; }
      };
      body.querySelector('.run-schedule-action').onclick = () => openScheduleForm(null, {
        title: entry.run.title.slice(0, 120), task: entry.run.title, cwd: entry.run.cwd, provider: entry.run.provider || 'codex', model: entry.run.model, effort: entry.run.effort,
      });
      panels.set(run.id, entry);
    }
    entry.run = run;
    const { row, body } = entry;
    const title = run.title;
    const description = '';
    const provider = run.provider || 'codex';
    const providerName = PROVIDER_NAMES[provider] || PROVIDER_NAMES.codex;
    const group = runGroup(run);
    row.dataset.group = group;
    row.hidden = !runMatchesFilter(run, runFilter);
    row.title = run.title;
    row.querySelector('strong').textContent = title;
    body.querySelector('.run-detail-title').textContent = title;
    const markup = providerMark(provider);
    for (const mark of [row.querySelector('.run-mark'), body.querySelector('.run-mark')]) {
      if (mark.dataset.provider !== provider) { mark.innerHTML = markup; mark.dataset.provider = provider; }
    }
    const timeText = runTimeLabel(run);
    const durationText = group !== 'running' ? runDurationLabel(run) : '';
    row.querySelector('.run-time').textContent = durationText ? `${durationText} · ${timeText}` : timeText;
    const startedLabel = runTimeLabel({ ...run, state: 'completed' });
    body.querySelector('.run-detail-started').textContent = [
      startedLabel ? `Started ${startedLabel}` : '',
      durationText ? `Duration ${durationText}` : '',
    ].filter(Boolean).join(' · ');
    const descriptionNode = body.querySelector('.run-description');
    descriptionNode.textContent = description;
    descriptionNode.hidden = !description;
    // A run's own branch folder ("<repo>-agent-<id>") is named after its repo.
    const folder = String(run.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1)?.replace(/-agent-[0-9a-f]{8}$/i, '') || '';
    const modelShort = String(run.model || '').replace(/^(?:antigravity|opencode|opencode-agent)\//i, '').replace(/^(?:openai|anthropic)\//i, '');
    const folderBadge = row.querySelector('.run-folder-badge');
    folderBadge.textContent = folder;
    folderBadge.title = run.cwd || '';
    folderBadge.hidden = !folder;
    const modelBadge = row.querySelector('.run-model-badge');
    modelBadge.textContent = modelShort || providerName;
    modelBadge.title = [providerName, run.model].filter(Boolean).join(' · ');
    modelBadge.hidden = !modelBadge.textContent;
    const snippet = row.querySelector('.run-snippet');
    const snippetText = runActiveSnippet(run);
    snippet.textContent = snippetText;
    snippet.title = snippetText;
    snippet.hidden = !snippetText;
    const task = body.querySelector('.run-task');
    task.textContent = run.title;
    task.hidden = title === run.title;
    const status = row.querySelector('.run-state');
    const stateLabel = runStateLabel(run);
    // A live run keeps the working glyph beside its state until it ends.
    const working = group === 'running';
    const stateGlyph = working
      ? '<span class="work-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>'
      : group === 'attention'
        ? '<span class="run-pulse-dot is-attention" aria-hidden="true"></span>'
        : group === 'done'
          ? '<svg class="ic run-state-ic" aria-hidden="true"><use href="#i-check"/></svg>'
          : group === 'failed'
            ? '<svg class="ic run-state-ic" aria-hidden="true"><use href="#i-alert"/></svg>'
            : group === 'stopped'
              ? '<svg class="ic run-state-ic" aria-hidden="true"><use href="#i-stop"/></svg>'
              : '';
    const stateSig = `${group}:${stateLabel}`;
    if (status.dataset.stateSig !== stateSig) {
      status.innerHTML = working
        ? `${stateGlyph}<span>${stateLabel}</span><span class="run-state-elapsed" hidden></span>`
        : `${stateGlyph}<span>${stateLabel}</span>`;
      status.dataset.stateSig = stateSig;
    }
    if (working) {
      const timeNode = row.querySelector('.run-time');
      const inlineElapsed = status.querySelector('.run-state-elapsed');
      if (inlineElapsed) {
        const timeHidden = !timeNode || timeNode.offsetWidth === 0;
        inlineElapsed.hidden = !timeHidden || !timeText;
        inlineElapsed.textContent = timeText ? `· ${timeText}` : '';
      }
    }
    status.classList.toggle('is-working', working);
    status.dataset.group = group;
    const meta = body.querySelector('.run-meta');
    const access = run.policyVersion ? 'Scheduled policy' : {full:'Full access (no sandbox)',auto:'Approve for me',ask:'Ask for approval'}[run.permissionMode];
    const fields = [
      ['Agent', [providerName, run.model].filter(Boolean).join(' · ')],
      ['Folder', folder || run.cwd, run.cwd],
      ['Branch', run.branch ? run.branch + (run.worktreeRemoved ? ' (folder removed)' : '') : ''],
      ['Reasoning', run.effort ? run.effort[0].toUpperCase() + run.effort.slice(1) : ''],
      ['Access', access],
      ['Status', stateLabel],
    ];
    const signature = JSON.stringify(fields);
    if (meta.dataset.source !== signature) {
      meta.replaceChildren(...fields.filter(([,value]) => value).map(([label,value,full]) => {
        const item = document.createElement('div'), key = document.createElement('dt'), text = document.createElement('dd');
        item.dataset.field = label.toLowerCase();
        if (label === 'Status') item.dataset.group = group;
        key.textContent = label; text.textContent = value; if (full) text.title = full; item.append(key,text); return item;
      }));
      meta.dataset.source = signature;
    }
    const steps = runSteps(run);
    const stepsSignature = JSON.stringify(steps);
    const stepsList = body.querySelector('.run-steps');
    if (stepsList.dataset.source !== stepsSignature) {
      stepsList.replaceChildren(...steps.map(step => {
        const item = document.createElement('li');
        item.dataset.state = step.state;
        item.innerHTML = '<span class="run-step-mark" aria-hidden="true"></span>';
        const text = document.createElement('span');
        text.textContent = step.text;
        text.title = step.text;
        item.append(text);
        return item;
      }));
      stepsList.dataset.source = stepsSignature;
    }
    body.querySelector('.run-steps-wrap').hidden = !steps.length;
    const output = run.commands.map(item => {
      const process = item.process ? ' · process ' + item.process : '';
      const result = item.exitCode == null ? item.status : 'exit ' + item.exitCode;
      return '$ ' + item.command + '\n' + (item.output || '') + '\n[' + result + process + ']';
    }).join('\n\n') || 'No shell commands reported.';
    const pre = body.querySelector('pre');
    if (pre.textContent !== output) {
      const atEnd = pre.scrollHeight-pre.clientHeight-pre.scrollTop < 12;
      pre.textContent = output;
      if (atEnd) pre.scrollTop = pre.scrollHeight;
    }
    const answer = body.querySelector('.run-answer');
    const content = run.error || run.answer || '';
    if (answer.dataset.source !== content) {
      answer.innerHTML = DOMPurify.sanitize(marked.parse(splitMemoryCitations(content).body), RUN_ANSWER_SANITIZE);
      answer.dataset.source = content;
    }
    answer.hidden = !content;
    answer.classList.toggle('is-error', Boolean(run.error));
    body.querySelector('.run-output').hidden = !run.commands.length;
    body.querySelector('.run-respond').hidden = !(group === 'attention' && run.threadId && openThread);
    body.querySelector('.run-open-chat').hidden = !(run.threadId && openThread);
    body.querySelector('.run-retry').hidden = !['failed', 'stopped'].includes(group) || !run.cwd;
    body.querySelector('.run-interrupt').hidden = !isLiveRun(run);
    body.querySelector('.run-remove-worktree').hidden = !run.branch || run.worktreeRemoved || isLiveRun(run);
    body.querySelector('.run-review-workspace').hidden = !run.cwd || run.worktreeRemoved || !openWorkspace;
    body.querySelector('.run-schedule-action').hidden = !['completed','failed','blocked','interrupted'].includes(run.state);
  }
  function renderStats(runs) {
    const stats = runStats(runs);
    const box = get('run-stats');
    if (!box) return;
    box.hidden = !runs.length;
    for (const [key, value] of Object.entries(stats)) {
      const tile = box.querySelector(`[data-stat="${key}"] b`);
      if (tile) tile.textContent = String(value);
    }
  }
  function placeRows(runs) {
    // Working runs and the latest five finished stay in view; older ones go to History.
    const live = run => ['running', 'attention'].includes(runGroup(run));
    const finished = runs.filter(run => !live(run));
    // A filtered view searches the entire board, even when History is folded.
    const recent = runFilter === 'all' ? runs.filter(run => live(run) || finished.slice(0, 5).includes(run)) : runs;
    const older = runFilter === 'all' ? finished.slice(5) : [];
    const nodes = [];
    for (const group of runListGroups(recent)) {
      const shown = group.runs.filter(run => runMatchesFilter(run, runFilter));
      if (!shown.length) continue;
      const caption = document.createElement('h3');
      caption.className = 'run-group-caption';
      caption.textContent = group.label;
      nodes.push(caption, ...shown.map(run => panels.get(run.id).row));
    }
    const layout = JSON.stringify([runFilter, nodes.map(node => node.dataset.runId || node.textContent), older.map(run => run.id)]);
    if (host.dataset.layout !== layout) {
      host.dataset.layout = layout;
      host.replaceChildren(...nodes);
      get('run-history-list').replaceChildren(...older.map(run => panels.get(run.id).row));
    }
    get('run-history').hidden = !older.length;
    get('run-history-count').textContent = String(older.length);
    get('runs-clear').hidden = finished.length === 0;
    const filterEmpty = get('run-filter-empty');
    if (filterEmpty) filterEmpty.hidden = !runs.length || nodes.length > 0 || older.some(run => runMatchesFilter(run, runFilter));
    return recent.length;
  }
  function setFilter(next) {
    runFilter = next;
    get('run-stats').querySelector('[data-stat="attention"]')?.setAttribute('aria-pressed',String(next === 'attention'));
    for (const button of document.querySelectorAll('#runs-filter [data-runs-filter]')) {
      const on = button.dataset.runsFilter === next;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    }
    for (const run of lastRuns) panel(run);
    placeRows(lastRuns);
    renderEmptyCopy();
    renderSelection();
  }
  // Each tab says what belongs in it, whether the board is empty or only the filter is.
  function renderEmptyCopy() {
    const copy = runsEmptyCopy(runFilter);
    const title = get('runs-empty-title');
    const body = get('runs-empty-body');
    if (title) title.textContent = copy.title;
    if (body) body.textContent = copy.body;
    const filterEmpty = get('run-filter-empty');
    if (filterEmpty) filterEmpty.textContent = `${copy.title}. ${copy.body}`;
  }
  for (const button of document.querySelectorAll('#runs-filter [data-runs-filter]')) button.addEventListener('click', () => setFilter(button.dataset.runsFilter));
  get('run-stats').querySelector('[data-stat="attention"]')?.addEventListener('click',()=>{
    setFilter('attention');
    host.querySelector('[data-run-id]:not([hidden])')?.focus();
  });
  async function refresh() {
    if (state.currentView !== 'runs' && !state.dockedViews?.has('runs')) return;
    if (polling) { refreshAgain = true; return; }
    const schedules = refreshSchedules();
    get('launch-run').disabled = !state.connected;
    get('launch-team').disabled = !state.connected;
    const newRun = get('runs-new');
    if (newRun) newRun.disabled = !state.connected;
    if (!state.connected) {
      if (notice.dataset.teamOpenError === 'true') return;
      setNotice(state.status === 'connecting' ? '' : 'Open the Windows app to start work here, or connect this preview from Guide.');
      return;
    }
    polling = true;
    try {
      const [reply] = await Promise.all([api('/runs'), schedules]);
      const runs = orderRunsByActivity(runsOf(reply));
      if (notice.dataset.teamOpenError !== 'true') setNotice('');
      lastRuns = runs;
      onInventory?.(runs);
      const ids = new Set(runs.map(run=>run.id));
      for (const [id,entry] of panels) if (!ids.has(id)) { entry.row.remove(); entry.body.remove(); panels.delete(id); }
      runs.forEach(panel);
      const inView = placeRows(runs);
      renderStats(runs);
      if (selectedId && !ids.has(selectedId)) selectedId = '';
      renderSelection();
      applyRunsLayout(runs.length);
      syncElapsedTicker();
      host.classList.remove('is-pending');
      holdRunsSpace(false);
      try {
        localStorage.setItem(RUNS_SEEN_KEY, String(inView));
        localStorage.setItem(RUNS_SPACE_KEY, String(runs.length ? get('runs-section').offsetHeight : 0));
      } catch {}
    } catch(error) { setNotice(error.message); }
    finally {
      polling = false;
      if (refreshAgain) { refreshAgain = false; void refresh(); }
    }
  }
  // "New run" opens a small menu: one task, or a team.
  const newRunButton = get('runs-new');
  const newRunMenu = get('runs-new-menu');
  const closeNewRunMenu = () => { if (newRunMenu) newRunMenu.hidden = true; newRunButton?.setAttribute('aria-expanded', 'false'); };
  newRunButton?.addEventListener('click', event => {
    event.stopPropagation();
    if (!newRunMenu) return;
    if (!newRunMenu.hidden) { closeNewRunMenu(); return; }
    // A fixed menu inside a docked pane is positioned against that pane, not
    // the window, so lift it to the window root before placing it.
    const root = document.getElementById('window');
    if (root && newRunMenu.parentElement !== root) root.append(newRunMenu);
    newRunMenu.hidden = false;
    newRunButton.setAttribute('aria-expanded', 'true');
    placeNewRunMenu();
  });
  // getBoundingClientRect is in zoomed pixels; fixed left/top are not.
  function placeNewRunMenu() {
    if (!newRunMenu || newRunMenu.hidden) return;
    const zoom = parseFloat(document.body.style.zoom) || 1;
    const rect = newRunButton.getBoundingClientRect();
    const width = newRunMenu.offsetWidth;
    const viewport = window.innerWidth / zoom;
    newRunMenu.style.top = `${rect.bottom / zoom + 6}px`;
    newRunMenu.style.left = `${Math.max(8, Math.min(rect.right / zoom - width, viewport - width - 8))}px`;
  }
  window.addEventListener('resize', placeNewRunMenu);
  document.addEventListener('scroll', placeNewRunMenu, true);
  newRunMenu?.addEventListener('click', event => {
    const item = event.target.closest('[data-runs-new]');
    if (!item) return;
    closeNewRunMenu();
    get(item.dataset.runsNew === 'team' ? 'launch-team' : 'launch-run')?.click();
  });
  document.addEventListener('click', event => { if (!event.target.closest('#runs-new-menu, #runs-new')) closeNewRunMenu(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeNewRunMenu(); });
  get('runs-clear').onclick = async () => {
    if (!window.confirm('Clear finished runs from this list? Their branches and folders stay on disk.')) return;
    try { await api('/runs/clear', {method:'POST', body:{}}); await refresh(); }
    catch(error) { setNotice(error.message); }
  };
  get('launch-run').onclick = () => {
    get('run-error').textContent = '';
    get('run-cwd').value = '';
    get('run-cwd').dataset.verified = 'false';
    const preferredProvider = state.chat?.provider || allModels().find(model => model.id === state.selectedModel)?.provider || 'codex';
    fillProviders(providerField, preferredProvider);
    const previous = state.chat?.provider === providerField.value ? state.chat.model : state.selectedModel;
    fillModels(modelField, providerField.value, 'Provider default', previous);
    updateReasoning();
    dialog.showModal();
  };
  function openTeam() {
    delete notice.dataset.teamOpenError;
    setNotice('');
    get('team-error').textContent = '';
    get('team-cwd').value = '';
    get('team-cwd').dataset.verified = 'false';
    try {
      if (!teamDialog?.isConnected || typeof teamDialog.showModal !== 'function') {
        throw Error('The Launch team dialog is not available in this window. Reload Intelli-Link and try again.');
      }
      refreshTeamModels();
      if (!autoPlanField.checked && !assignmentList.children.length) addAssignment();
      if (!teamDialog.open) teamDialog.showModal();
      requestAnimationFrame(() => get('team-goal').focus());
    } catch (error) {
      notice.dataset.teamOpenError = 'true';
      setNotice('Could not open the team form: ' + error.message);
    }
  }
  get('team-open').onclick = openTeam;
  get('launch-team').onclick = openTeam;
  const closeTeamDialog = () => teamDialog.close();
  get('team-cancel').onclick = closeTeamDialog;
  get('team-cancel-secondary').onclick = closeTeamDialog;
  get('team-browse').onclick = async () => {
    await chooseVerifiedFolder(get('team-cwd'), 'Choose the exact project folder for this team', 'team-error');
  };
  get('team-form').onsubmit = async event => {
    event.preventDefault();
    const submit = get('team-submit');
    if (submit.disabled) return;
    const workerMode = autoPlanField.checked ? 'lead' : 'manual';
    const workers = workerMode === 'manual' ? [...assignmentList.querySelectorAll('.team-assignment-row')].map(row => ({
      name: row.querySelector('.team-agent-name').value.trim(),
      access: row.querySelector('.team-review-only').checked ? 'read-only' : 'write',
      task: row.querySelector('.team-agent-task').value.trim(),
      model: row.querySelector('.team-agent-model').value || undefined,
      effort: row.querySelector('.team-agent-effort').value || undefined,
    })) : [];
    if (workerMode === 'manual' && (workers.length < 1 || workers.length > 4)) {
      get('team-error').textContent = 'Add one to four teammates.';
      return;
    }
    if (workerMode === 'manual' && workers.some(member => !member.name || !member.task)) {
      get('team-error').textContent = 'Give every teammate a name and task.';
      return;
    }
    submit.disabled = true;
    get('team-error').textContent = 'Starting your team…';
    try {
      const cwd = await verifyLaunchFolder(get('team-cwd'));
      const team = await api('/teams',{method:'POST',body:{
        goal:get('team-goal').value.trim(),cwd,workerMode,workers,
        workspaceMode: workerMode === 'manual' && workerProviderField.value && get('team-shared').checked ? 'shared' : 'isolated',
        provider:leadProviderField.value,workerProvider:workerProviderField.value || undefined,
        leadModel:leadModelField.value || undefined,leadEffort:leadEffortField.value || undefined,
      }});
      if (!team.threadId || !team.team || !Array.isArray(team.team.members)) throw Error('Your team could not start. No team chat was returned.');
      state.chat = {
        provider: team.team.provider || leadProviderField.value, threadId: team.threadId, sessionId: team.team.sessionId || null,
        model: team.team.model || leadModelField.value || null, state: team.team.state || 'working', messages: [], cwd,
        team: team.team,
      };
      state.selected = team.threadId;
      state.chatCwd = cwd;
      get('team-goal').value = '';
      assignmentList.replaceChildren();
      teamDialog.close();
      navigate('chat');
    } catch(error){ get('team-error').textContent = error.message; }
    finally { submit.disabled = false; }
  };
  get('run-cancel').onclick = () => dialog.close();
  get('run-schedule').onclick = async () => {
    try {
      const cwd = await verifyLaunchFolder(get('run-cwd'));
      const task = get('run-task').value.trim();
      if (!task) throw Error('Describe the task before creating its schedule.');
      dialog.close();
      openScheduleForm(null, {title:task.slice(0,120),task,cwd,provider:providerField.value || 'codex',model:modelField.value,effort:effortField.value});
    } catch(error) { get('run-error').textContent=error.message; }
  };
  get('run-browse').onclick = async () => {
    await chooseVerifiedFolder(get('run-cwd'), 'Choose the exact project folder for this agent', 'run-error');
  };
  get('run-form').onsubmit = async event => {
    event.preventDefault();
    const submit = get('run-submit');
    if(submit.disabled) return;
    submit.disabled = true;
    get('run-error').textContent = 'Starting agent…';
    try {
      const cwd = await verifyLaunchFolder(get('run-cwd'));
      const body = {
        task:get('run-task').value,cwd,worktree:get('run-tree').checked,
        provider:providerField.value,
        model:modelField.value || undefined,
        effort:effortField.value || undefined
      };
      let run;
      try { run = await api('/runs',{method:'POST',body}); }
      catch (error) {
        if (error.status !== 409 || error.data?.code !== 'full-access-confirmation') throw error;
        if (!window.confirm(`${error.message}\n\nThe agent can read, change and delete any file your Windows account can, and run any program. Start it with full access?`)) {
          get('run-error').textContent = 'Not started. Change the permission level in Settings → Permissions to run sandboxed.';
          return;
        }
        run = await api('/runs',{method:'POST',body:{...body,confirmedFullAccess:true}});
      }
      if (run.error) throw Error(run.error + (run.branch ? ' · Worktree: '+run.cwd : ''));
      get('run-task').value = '';
      dialog.close();navigate('runs');await refresh();
    } catch(error){ get('run-error').textContent = error.message; }
    finally { submit.disabled=false; }
  };
  return {refresh,openTeam};
}
