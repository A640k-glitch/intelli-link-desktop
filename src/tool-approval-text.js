// Card wording for a provider tool request (Claude's can_use_tool). Plain text only.
export const TOOL_APPROVAL_METHOD = 'claude/can_use_tool';

export function toolApprovalTitle(params = {}) {
  return params.tool && params.tool !== 'Bash' ? `Allow ${params.tool}?` : 'Run this command?';
}

export function toolApprovalDetail(params = {}) {
  return [params.command, params.description, params.cwd ? `Working folder: ${params.cwd}` : '']
    .filter((part, index, all) => part && all.indexOf(part) === index)
    .join('\n\n');
}
