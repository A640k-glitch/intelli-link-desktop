import { readFileSync } from 'node:fs';

const v2 = JSON.parse(readFileSync(new URL('./codex-schema/codex_app_server_protocol.v2.schemas.json', import.meta.url), 'utf8'));
const defs = v2.definitions;

const show = name => {
  console.log(`\n===== ${name} =====`);
  console.log(JSON.stringify(defs[name], null, 1));
};

for (const name of [
  'ThreadStartParams',
  'TurnStartParams',
  'TurnSteerParams',
  'TurnInterruptParams',
  'Model',
  'ModelListResponse',
  'GetAccountResponse',
  'Account',
  'LoginAccountParams',
  'LoginAccountResponse',
  'ThreadItem',
  'TurnStartResponse',
  'ThreadReadResponse',
  'ThreadResumeResponse',
  'AskForApproval',
  'ApprovalsReviewer',
  'ThreadStartResponse',
  'ThreadStatus',
  'TurnStatus',
  'ThreadTokenUsage',
]) show(name);

const read = name => JSON.parse(readFileSync(new URL(`./codex-schema/${name}`, import.meta.url), 'utf8'));
for (const name of ['CommandExecutionRequestApprovalParams', 'FileChangeRequestApprovalParams', 'PermissionsRequestApprovalParams', 'ToolRequestUserInputParams', 'ApplyPatchApprovalParams', 'ExecCommandApprovalParams']) {
  console.log(`\n===== ${name} =====`);
  console.log(JSON.stringify(read(`${name}.json`), null, 1).slice(0, 9000));
}
