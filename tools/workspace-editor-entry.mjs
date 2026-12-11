import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { unifiedMergeView } from '@codemirror/merge';
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, keymap, lineNumbers, ViewPlugin } from '@codemirror/view';

const patchLines = ViewPlugin.fromClass(
  class {
    constructor(view) {
      const classes = [
        ['@@', 'workspace-patch-hunk'],
        ['+++ ', 'workspace-patch-hunk'],
        ['--- ', 'workspace-patch-hunk'],
        ['+', 'workspace-patch-add'],
        ['-', 'workspace-patch-remove'],
      ];
      const ranges = new RangeSetBuilder();
      for (let i = 1; i <= view.state.doc.lines; i++) {
        const line = view.state.doc.line(i);
        const match = classes.find(([prefix]) => line.text.startsWith(prefix));
        if (match) ranges.add(line.from, line.from, Decoration.line({ class: match[1] }));
      }
      this.decorations = ranges.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export function mountEditor(parent, { content, label, onChange, onSave, readOnly = false, original, patch = false }) {
  let separator = '\n';
  if (content.includes('\r\n') && !/[\r\n]/.test(content.replaceAll('\r\n', ''))) separator = '\r\n';
  else if (!content.includes('\n') && content.includes('\r')) separator = '\r';
  const permissions = new Compartment();
  const access = (value) => [
    EditorState.readOnly.of(value),
    EditorView.editable.of(!value),
    EditorView.contentAttributes.of({
      'aria-readonly': String(value),
      ...(value ? { tabindex: '0' } : {}),
    }),
  ];
  const view = new EditorView({
    parent,
    doc: content,
    extensions: [
      EditorState.lineSeparator.of(separator),
      EditorView.contentAttributes.of({
        'aria-label': label,
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off',
      }),
      permissions.of(access(readOnly)),
      lineNumbers(),
      onChange ? [] : EditorView.lineWrapping,
      typeof original === 'string'
        ? unifiedMergeView({ original, mergeControls: false, diffConfig: { scanLimit: 2000, timeout: 500 } })
        : [],
      patch ? patchLines : [],
      !onChange
        ? []
        : [
            history(),
            keymap.of([
              {
                key: 'Mod-s',
                run: () => {
                  onSave();
                  return true;
                },
              },
              ...defaultKeymap,
              ...historyKeymap,
            ]),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) onChange();
            }),
          ],
    ],
  });
  let scrollFrame = 0;
  let destroyed = false;

  // Locate the real vertical offset of a 1-based line, or of the deleted-chunk
  // widget rendered directly above it in unified merge view.
  function targetTopOf(number, { kind = '', merged = false } = {}) {
    const docLine = view.state.doc.line(Math.min(Math.max(1, number), view.state.doc.lines));
    const block = view.lineBlockAt(docLine.from);
    if (merged && kind === 'remove' && block.top > 0) {
      // Deleted chunks in unifiedMergeView are non-text widget blocks (type !== 0)
      // attached just before the surviving line (or at the previous line's end).
      const above = view.lineBlockAtHeight(Math.max(0, block.top - 1));
      if (above && above.type !== 0 && above.top < block.top) return above.top;
    }
    return block.top;
  }

  return {
    destroy: () => {
      destroyed = true;
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      view.destroy();
    },
    text: () => view.state.sliceDoc(),
    markerPosition: ({ line, kind, merged } = {}) => {
      const height = view.contentHeight;
      if (!height) return null;
      return Math.min(1, Math.max(0, targetTopOf(line, { kind, merged }) / height));
    },
    // Bring a 1-based line (or its preceding deleted chunk) directly into the
    // visible viewport using closed-loop DOM measurement: even in ultra-narrow
    // wrapped panes (240px+) on 800+ line files, it re-jumps until rendered and
    // then adjusts scrollTop by the exact pixel delta to place it in view.
    scrollToLine: (number, { kind = '', merged = false } = {}) => {
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      const docLine = view.state.doc.line(Math.min(Math.max(1, number), view.state.doc.lines));
      const scroller = view.scrollDOM;
      view.dispatch({
        effects: EditorView.scrollIntoView(docLine.from, { y: 'center' }),
      });
      let remaining = 20;
      let stableFrames = 0;
      const settle = () => {
        scrollFrame = 0;
        if (destroyed || !scroller.isConnected) return;
        view.requestMeasure({
          read: () => {
            const coords = view.coordsAtPos(docLine.from);
            if (!coords) return { rendered: false };
            const scrollerRect = scroller.getBoundingClientRect();
            let targetScreenY = coords.top;
            if (merged && kind === 'remove') {
              const block = view.lineBlockAt(docLine.from);
              if (block.top > 0) {
                const above = view.lineBlockAtHeight(Math.max(0, block.top - 1));
                if (above && above.type !== 0 && above.top < block.top) {
                  targetScreenY -= block.top - above.top;
                }
              }
            }
            const desiredScreenY = scrollerRect.top + Math.min(120, Math.round(scrollerRect.height * 0.25));
            return {
              rendered: true,
              delta: Math.round(targetScreenY - desiredScreenY),
              scrollTop: scroller.scrollTop,
              maxTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
            };
          },
          write: (state) => {
            if (destroyed || !scroller.isConnected) return;
            if (!state.rendered) {
              stableFrames = 0;
              view.dispatch({ effects: EditorView.scrollIntoView(docLine.from, { y: 'center' }) });
              if (--remaining > 0) scrollFrame = requestAnimationFrame(settle);
              return;
            }
            const nextTop = Math.min(state.maxTop, Math.max(0, state.scrollTop + state.delta));
            if (Math.abs(nextTop - state.scrollTop) > 3) {
              stableFrames = 0;
              scroller.scrollTop = nextTop;
              if (--remaining > 0) scrollFrame = requestAnimationFrame(settle);
            } else if (++stableFrames < 2 && --remaining > 0) {
              scrollFrame = requestAnimationFrame(settle);
            }
          },
        });
      };
      scrollFrame = requestAnimationFrame(settle);
    },
    setReadOnly: (value) => {
      if (view.state.readOnly !== value) view.dispatch({ effects: permissions.reconfigure(access(value)) });
    },
  };
}
