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
        ? unifiedMergeView({ original, mergeControls: false, diffConfig: { scanLimit: 500, timeout: 50 } })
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
  return {
    destroy: () => view.destroy(),
    text: () => view.state.sliceDoc(),
    // Bring a 1-based line into view, a third of the way down.
    scrollToLine: (number) => {
      const line = view.state.doc.line(Math.min(Math.max(1, number), view.state.doc.lines));
      view.dispatch({
        effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: view.dom.clientHeight / 3 }),
      });
    },
    setReadOnly: (value) => {
      if (view.state.readOnly !== value) view.dispatch({ effects: permissions.reconfigure(access(value)) });
    },
  };
}
