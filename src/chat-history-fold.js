// When the Chats list folds behind its button instead of sitting beside the
// messages. Outside panel view a narrow chat view folds it; in panel view it
// stays open (compacted in chat-history-pane.css) until the messages beside
// it would get narrower than MIN_MESSAGES_WIDTH.
export const MIN_MESSAGES_WIDTH = 340;
const NARROW_CHAT_WIDTH = 580;

export function chatHistoryFolds(width, { panelView, listWidth }) {
  if (!panelView) return width <= NARROW_CHAT_WIDTH;
  return width - listWidth < MIN_MESSAGES_WIDTH;
}
