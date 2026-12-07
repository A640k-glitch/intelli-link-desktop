import test from 'node:test';
import assert from 'node:assert/strict';
import { splitMemoryCitations } from './message-text.js';

const reply = `I'd verify the current behavior first.

<oai-mem-citation>
<citation_entries>
MEMORY.md:33-38|note=[prior Sessions lifecycle context]
</citation_entries>
<rollout_ids>
01a23651-11a6-79f3-a1f1-fbc219c6012e
</rollout_ids>
</oai-mem-citation>`;

test('a Codex memory citation block is taken out of the reply and turned into readable sources', () => {
  assert.deepEqual(splitMemoryCitations(reply), {
    body: "I'd verify the current behavior first.",
    citations: [{ file: 'MEMORY.md', lines: '33-38', note: 'prior Sessions lifecycle context' }],
  });
});

test('while a reply is still streaming, a half-written citation block is hidden rather than shown raw', () => {
  const streaming = 'Done.\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:3';
  assert.equal(splitMemoryCitations(streaming).body, 'Done.');
});

test('a reply without citations comes back unchanged', () => {
  assert.deepEqual(splitMemoryCitations('Plain answer with `code`.'), { body: 'Plain answer with `code`.', citations: [] });
});
