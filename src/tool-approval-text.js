// Card wording for a provider tool request (Claude's can_use_tool). Plain text only.
const TOOL_APPROVAL_METHODS = new Set(['claude/can_use_tool', 'opencode/permission']);

export function isToolApproval(method) {
  return TOOL_APPROVAL_METHODS.has(method);
}

export function toolApprovalTitle(params = {}) {
  return params.tool && params.tool.toLowerCase() !== 'bash' ? `Allow ${params.tool}?` : 'Run this command?';
}

export function toolApprovalDetail(params = {}) {
  return [params.command, params.description, params.cwd ? `Working folder: ${params.cwd}` : '']
    .filter((part, index, all) => part && all.indexOf(part) === index)
    .join('\n\n');
}
