// A line break may land right after the dash of a command flag ("-" at the end
// of one line, "Value" at the start of the next). Splitting flags into their
// own pieces lets the caller keep each flag on one line without changing text.
const FLAG = /(^|\s)(--?[A-Za-z][\w-]*)/g;

export function splitCommandFlags(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(FLAG)) {
    const start = match.index + match[1].length;
    if (start > last) parts.push({ text: text.slice(last, start), flag: false });
    parts.push({ text: match[2], flag: true });
    last = start + match[2].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), flag: false });
  return parts;
}

// Wraps the flags in the prose text nodes under root. Code, links and anything
// already wrapped keep their own layout.
export function keepFlagsTogether(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('pre, code, a, .cmd-flag') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parts = splitCommandFlags(node.data);
    if (!parts.some((part) => part.flag)) continue;
    node.replaceWith(
      ...parts.map(({ text, flag }) => {
        if (!flag) return document.createTextNode(text);
        const span = document.createElement('span');
        span.className = 'cmd-flag';
        span.textContent = text;
        return span;
      }),
    );
  }
}
