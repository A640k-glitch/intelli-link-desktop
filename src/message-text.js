// Cleans agent replies before they are shown.
//
// Codex appends an <oai-mem-citation> block listing the memory notes a reply
// drew on, plus internal rollout ids. Shown raw it reads as noise, so it is
// taken out of the text and returned as a short list of sources.

const CITATION_BLOCK = /<oai-mem-citation>([\s\S]*?)(?:<\/oai-mem-citation>|$)/g;

function parseEntries(block) {
  const entries = block.match(/<citation_entries>([\s\S]*?)(?:<\/citation_entries>|$)/)?.[1] || '';
  return entries.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [ref, ...rest] = line.split('|');
    const note = rest.join('|').match(/note=\[([^\]]*)\]/)?.[1]?.trim() || '';
    const [, file = ref, lines = ''] = ref.trim().match(/^(.*?)(?::(\d+(?:-\d+)?))?$/) || [];
    return { file: file.trim(), lines, note };
  }).filter(entry => entry.file);
}

export function splitMemoryCitations(text) {
  const citations = [];
  const body = String(text || '').replace(CITATION_BLOCK, (_, block) => {
    citations.push(...parseEntries(block));
    return '';
  }).trimEnd();
  return { body, citations };
}
