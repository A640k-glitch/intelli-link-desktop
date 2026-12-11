import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolApprovalDetail, toolApprovalTitle } from './tool-approval-text.js';

test('shell requests ask to run the command; other tools name the tool', () => {
  assert.equal(toolApprovalTitle({ tool: 'Bash' }), 'Run this command?');
  assert.equal(toolApprovalTitle({ tool: 'Edit' }), 'Allow Edit?');
  assert.equal(toolApprovalTitle({}), 'Run this command?');
});

test('detail lists the command, the reason and the folder without repeats', () => {
  assert.equal(
    toolApprovalDetail({ command: 'npm test', description: 'Run tests', cwd: 'C:/w' }),
    'npm test\n\nRun tests\n\nWorking folder: C:/w',
  );
  assert.equal(toolApprovalDetail({ command: 'ls', description: 'ls' }), 'ls');
});
