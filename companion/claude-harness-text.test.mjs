import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readClaudeTranscript } from './claude-history.mjs';

test('text the Claude harness injects into user turns is not shown as the user speaking', async t => {
  const home = await mkdtemp(join(tmpdir(), 'il-claude-harness-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, '.claude', 'projects', 'C--work');
  await mkdir(folder, { recursive: true });
  const sessionId = '3a6786ba-1958-48d1-9792-d193ac5f89d9';
  const user = (uuid, content) => ({ type: 'user', uuid, sessionId, cwd: 'C:\\work', timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content } });
  await writeFile(join(folder, sessionId + '.jsonl'), [
    user('u1', '## The user forked this session from another session\nThe user forked this session at this point to ask something on the side.'),
    user('u2', '<system-reminder>\nInternal note for the model.\n</system-reminder>\nPlease fix the header'),
    user('u3', '<task-notification>\n<task-id>bun7nva60</task-id>\n<tool-use-id>toolu_01V</tool-use-id>\n<status>completed</status>\n<summary>Background command "Start app" completed (exit code 0)</summary>\n</task-notification>'),
    user('u4', '<command-name>/goal</command-name>\n<command-message>goal</command-message>'),
    user('u5', '<local-command-stdout>Goal set</local-command-stdout>'),
    { type: 'assistant', uuid: 'a1', sessionId, timestamp: '2026-12-01T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed.' }] } },
  ].map(line => JSON.stringify(line)).join('\n'));

  const transcript = await readClaudeTranscript({ sessionId, home });
  // Slash commands read as the user typed them; notifications and command output are not the user speaking.
  assert.deepEqual(transcript.messages.map(message => message.text), ['Please fix the header', '/goal', 'Fixed.']);
});
