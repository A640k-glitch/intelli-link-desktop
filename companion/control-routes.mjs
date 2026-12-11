// Control routes: /stop (one Stop for everything the agent is doing), /process/stop, /approval and /approvals.
// Kept apart from handleRoute so they can be tested with fakes.

import { execFile } from 'node:child_process';

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createControlRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, bodyText) {
    const d = deps();
    const {
      approvals,
      emitSelectedChat,
      interruptRun,
      listRuns,
      openForms,
      openPermissions,
      ownedChats,
      parseBody,
      resolveApproval,
      rpc,
    } = d;
    if (method === 'POST' && pathname === '/process/stop') {
      const input = parseBody(bodyText);
      const session = typeof input.threadId === 'string' ? ownedChats.get(input.threadId) : null;
      const entry = session?.messages?.find((item) => item.id === `activity:${input.itemId}`);
      if (!entry?.persistent || !/^(running|in.?progress|background process started)$/i.test(entry.status || '')) {
        return { status: 409, data: { error: 'This process is no longer running.' } };
      }
      const pid = String(entry.processId || '');
      if (!/^\d+$/.test(pid))
        return { status: 409, data: { error: 'The runtime did not expose a stoppable process ID.' } };
      try {
        if (process.platform === 'win32') {
          await new Promise((resolvePromise, reject) =>
            execFile('taskkill.exe', ['/PID', pid, '/T', '/F'], { windowsHide: true, timeout: 15000 }, (error) =>
              error ? reject(error) : resolvePromise(),
            ),
          );
        } else {
          process.kill(Number(pid), 'SIGTERM');
        }
      } catch (error) {
        return { status: 502, data: { error: `Could not stop the process: ${error.message}` } };
      }
      entry.persistent = false;
      entry.status = 'Stopped';
      entry.completedAt = new Date().toISOString();
      session.updatedAt = entry.completedAt;
      emitSelectedChat(session);
      return { status: 200, data: { ok: true } };
    }

    // One control for everything the agent can be doing: a chat turn (including
    // its terminal commands), background agent runs, voice, pending approvals,
    // and an in-flight sign-in. The UI's global Stop button calls this.
    if (method === 'POST' && pathname === '/stop') {
      const input = parseBody(bodyText);
      const scope = ['chat', 'runs', 'voice', 'all'].includes(input?.scope) ? input.scope : 'all';
      const stopped = { chats: 0, runs: 0, voice: false, approvals: 0, login: false };
      if (scope === 'all' || scope === 'chat') {
        const sessions = new Set([d.chat, ...ownedChats.values()]);
        for (const session of sessions) {
          if (!session) continue;
          if (session.provider === 'codex' && session.threadId && d.child) {
            await rpc('turn/interrupt', { threadId: session.threadId }, 15000).catch(() => null);
          }
          if (['working', 'responding', 'running'].includes(String(session.state || '').toLowerCase())) {
            session.state = 'idle';
            session.updatedAt = new Date().toISOString();
            stopped.chats++;
            emitSelectedChat(session);
          }
        }
        for (const entry of [...approvals.values()]) {
          try {
            resolveApproval(entry.id, { decision: 'cancel' });
            stopped.approvals++;
          } catch {}
        }
        for (const entry of openPermissions?.list() || []) {
          try {
            await openPermissions.resolve(entry.id, { decision: 'cancel' });
            stopped.approvals++;
          } catch {}
        }
      }
      if (scope === 'all' || scope === 'runs') {
        for (const run of listRuns()) {
          if (!['starting', 'working'].includes(run.state) || !run.turnId) continue;
          await interruptRun(run.id, rpc).catch(() => null);
          stopped.runs++;
        }
      }
      if (scope === 'all' || scope === 'voice') {
        if (d.listener) {
          try {
            d.listener.kill();
            stopped.voice = true;
          } catch {}
        }
        if (d.voiceCapture) {
          try {
            d.voiceCapture.kill();
            stopped.voice = true;
          } catch {}
        }
      }
      if (scope === 'all' && d.claudeLoginProcess) {
        try {
          d.claudeLoginProcess.kill();
          stopped.login = true;
        } catch {}
      }
      return { status: 200, data: { ok: true, stopped } };
    }

    if (method === 'POST' && pathname === '/approval') {
      const body = parseBody(bodyText);
      if (body?.id === undefined) return { status: 400, data: { error: 'Missing approval id.' } };
      const id = String(body.id);
      const result = id.startsWith('opencode:')
        ? await openForms.resolve(body.id, body)
        : id.startsWith('opencode-permission:')
          ? await openPermissions.resolve(id, body)
          : resolveApproval(body.id, body);
      return { status: 200, data: { ok: true, result } };
    }

    if (method === 'GET' && pathname === '/approvals') {
      return {
        status: 200,
        data: {
          data: [...approvals.values()]
            .map((entry) => ({ id: entry.id, method: entry.method, params: entry.params }))
            .concat(openForms.list(), openPermissions.list()),
        },
      };
    }

    return null;
  }

  return { handle };
}
