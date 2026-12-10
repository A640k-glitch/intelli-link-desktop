// DOMPurify options for Markdown that a model wrote. An agent answer can be steered by text it read
// (prompt injection), so it may format text but never draw forms, inputs, styles or media. The default
// DOMPurify profile keeps style attributes and form controls, which the CSP's inline styles would let
// paint a fake full-window dialog over the app.
export const RUN_ANSWER_SANITIZE = Object.freeze({
  ALLOWED_TAGS: [
    'p',
    'br',
    'a',
    'strong',
    'em',
    'del',
    'code',
    'pre',
    'blockquote',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'hr',
  ],
  ALLOWED_ATTR: ['href', 'title', 'start'],
});
