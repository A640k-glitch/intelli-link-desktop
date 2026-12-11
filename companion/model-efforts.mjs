export const modelSupportsEffort = (model, effort) =>
  Boolean(model?.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === effort));
