import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as history from './thread-history.mjs';

test('OpenCode synthetic rows and synthetic text parts are never authored by the user', () => {
  assert.equal(history.openCodeUserText({type:'synthetic',text:'Provider-generated follow-up'}), null);
  assert.equal(history.openCodeUserText({info:{role:'user'},parts:[{type:'text',synthetic:true,text:'Provider-added file context'}]}), null);
  assert.equal(history.openCodeUserText({info:{role:'user'},parts:[{type:'text',text:'Actual question'},{type:'text',synthetic:true,text:'Extra context'}]}), 'Actual question');
  assert.equal(history.openCodeUserText({type:'user',payload:{text:'A real question'}}), 'A real question');
});

test('Codex environment setup records stay out of the human transcript', () => {
  assert.equal(history.displayUserText('# AGENTS.md instructions for D:\\work\n\n<INSTRUCTIONS>\nRules\n</INSTRUCTIONS>\n<environment_context>cwd</environment_context>'), '');
  assert.equal(history.displayUserText('# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Design\n</INSTRUCTIONS>'), '');
  assert.equal(history.displayUserText('You are the lead of an agent team. You supervise.\n\nShared goal: Add a health route\n\nProject folder: C:\\repo'), 'Agent team: Add a health route');
  assert.equal(history.displayUserText('Run this as an agent team inside this one parent conversation.\n\nShared goal: Fix login\n\nProject folder: C:\\repo'), 'Agent team: Fix login');
  assert.equal(history.displayUserText('## Subagent reports, round 2 of 3\n\n### Scout (completed)\nDone'), 'Subagent reports, round 2');
  assert.equal(history.displayUserText('<html>How can I style this tag?</html>'), '<html>How can I style this tag?</html>');
  assert.equal(history.displayUserText('Explain the heading ## My request: in this document'), 'Explain the heading ## My request: in this document');
});
