import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_TERMINAL_PROMPT: '0',
};
const busyStates = new Set(['starting', 'working', 'responding', 'running', 'inprogress', 'in_progress']);
const fail = (message, status) => Object.assign(new Error(message), { status });

export async function workspaceGit(cwd, ...args) {
  return (
    await exec('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 10000, maxBuffer: 128 * 1024, env: gitEnv })
  ).stdout.trim();
}

export async function worktreeBase(root) {
  const baseCommit = await workspaceGit(root, 'rev-parse', '--verify', 'HEAD');
  const baseBranch = await workspaceGit(root, 'symbolic-ref', '-q', 'HEAD').catch(() => null);
  return { baseCommit, baseBranch };
}

export const workspaceBusy = (state) => busyStates.has(String(state || '').toLowerCase());

async function directory(input) {
  if (typeof input !== 'string' || !isAbsolute(input)) throw fail('Choose a project folder first.', 400);
  const root = await realpath(input).catch(() => null);
  if (!root || !(await stat(root).catch(() => null))?.isDirectory()) {
    throw fail('The project folder is unavailable.', 404);
  }
  return root;
}

function covers(root, location) {
  const rest = relative(root, location);
  return rest === '' || (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
}

async function sameDirectory(root, candidate) {
  if (typeof candidate !== 'string' || !isAbsolute(candidate)) return false;
  if (relative(root, candidate) === '') return true;
  const resolved = await realpath(candidate).catch(() => null);
  return Boolean(resolved && relative(root, resolved) === '');
}

export function createWorkspaceTargetResolver({ getRun, getProjects, getActiveWork, forbidden, isReviewing }) {
  return async ({ cwd, runId }) => {
    const run = runId ? getRun(runId) : null;
    if (runId && (!run || run.worktreeRemoved)) throw fail('This run folder is no longer available.', 404);
    const root = await directory(run?.cwd || cwd);
    if (run && !(await sameDirectory(root, run.cwd)))
      throw fail('The run folder has moved. Refresh the run before continuing.', 409);
    if (forbidden(root))
      throw fail('Choose a narrower project folder outside private app and sign-in directories.', 403);
    if (!run) {
      const projects = getProjects().filter((project) => typeof project === 'string' && isAbsolute(project));
      let allowed = projects.some((project) => relative(root, project) === '');
      if (!allowed) {
        const matches = await Promise.all(projects.map((project) => sameDirectory(root, project)));
        allowed = matches.some(Boolean);
      }
      if (!allowed) {
        throw fail('Choose and verify this project folder in Intelli-Link before opening files.', 403);
      }
    }
    if (run?.branch) {
      const branch = await workspaceGit(root, 'symbolic-ref', '-q', 'HEAD').catch(() => '');
      if (branch !== `refs/heads/${run.branch}`) throw fail('The run folder is on a different branch.', 409);
    }
    let baseRef = run?.baseCommit;
    if (run?.branch && !baseRef) {
      // Earlier runs only recorded the branch. Its creation entry identifies the initial commit.
      const log = await workspaceGit(root, 'reflog', 'show', '--format=%H%x09%gs', `refs/heads/${run.branch}`).catch(
        () => '',
      );
      const creation = log
        .split('\n')
        .at(-1)
        ?.match(/^([0-9a-f]{40,64})\tbranch: Created from /);
      baseRef = creation?.[1];
    }
    const work = getActiveWork().filter(
      (item) => workspaceBusy(item.state) && typeof item.cwd === 'string' && isAbsolute(item.cwd),
    );
    const locations = await Promise.all(work.map((item) => realpath(item.cwd).catch(() => item.cwd)));
    const busy =
      workspaceBusy(run?.state) || locations.some((location) => covers(root, location) || covers(location, root));
    return { root, baseRef, runId: run?.id, writable: !busy && !isReviewing(run?.id) };
  };
}
