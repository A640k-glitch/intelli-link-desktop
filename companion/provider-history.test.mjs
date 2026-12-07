import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

test('local provider history survives an incomplete live list and reopens with its original provider', { timeout: 120_000 }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'il-history-ipc-'));
  const cli = join(base, '.codex');
  const claude = join(base, '.claude', 'projects', 'project');
  await mkdir(cli, {recursive:true});
  await mkdir(claude, {recursive:true});
  const threadId = randomUUID();
  const codexId = randomUUID();
  await writeFile(join(claude, threadId + '.jsonl'), [
    {type:'user',isMeta:true,sessionId:threadId,cwd:base,message:{role:'user',content:'Injected instructions'}},
    {type:'user',sessionId:threadId,cwd:base,message:{role:'user',content:'Original question'}},
    {type:'assistant',sessionId:threadId,cwd:base,message:{role:'assistant',content:'The fixture answer',model:'claude-sonnet'}},
  ].map(x=>JSON.stringify(x)).join('\n'));
  const db = new DatabaseSync(join(cli, 'state_5.sqlite'));
  db.exec('create table threads(id text, title text, cwd text, source text, model text, created_at integer, updated_at integer, archived integer, rollout_path text)');
  db.prepare('insert into threads values(?,?,?,?,?,?,?,?,?)').run(codexId,'Codex fixture',base,'vscode','gpt-test',100,100,0,join(base,'codex.jsonl'));
  db.close();
  await writeFile(join(base,'codex.jsonl'),JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'text',text:'Codex fixture answer'}]}}));
  const child = spawn(process.execPath, ['companion/companion.mjs','--ipc'], {windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,HOME:base,USERPROFILE:base,CODEX_HOME:cli,INTELLI_LINK_CODEX:join(process.cwd(),'tools','mock-codex.cmd'),CLAUDE_CONFIG_DIR:join(base,'.claude'),INTELLI_LINK_DISABLE_OPENCODE:'1'}});
  // Closing stdin lets the companion stop its own child processes before the
  // fixture folder is removed; Windows refuses to delete a folder still in use.
  t.after(async()=>{
    if(child.exitCode===null){const done=once(child,'exit');child.stdin.end();const timer=setTimeout(()=>child.kill(),5000);await done;clearTimeout(timer);}
    await rm(base,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  });
  const lines = createInterface({input:child.stdout});
  let seq = 0;
  async function request(path, body) {
    const id=++seq;
    const response = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{lines.off('line',onLine);reject(Error('Timed out: '+path));},45000);
      function onLine(line) {
        const msg=JSON.parse(line);
        if(msg.type!=='res'||msg.id!==id)return;
        clearTimeout(timer);lines.off('line',onLine);
        if(msg.status!==200)reject(Error(path+' returned '+msg.status));
        else resolve(typeof msg.body==='string'?JSON.parse(msg.body):msg.body);
      }
      lines.on('line',onLine);
    });
    child.stdin.write(JSON.stringify({type:'req',id,path,method:body?'POST':'GET',body:body?JSON.stringify(body):null})+'\n');
    return response;
  }
  const listed=await request('/threads');
  assert.ok(listed.data.some(x=>x.id===codexId), 'Codex fixture is discoverable even with an empty live page');
  const external=listed.data.find(x=>x.id===threadId);
  assert.equal(external?.name,'Original question');
  assert.equal((await request('/live?id='+threadId)).messages.at(-1).text,'The fixture answer');
  const chat=await request('/chat/select',{threadId,provider:'claude'});
  assert.equal(chat.provider,'claude');
  assert.equal(chat.sessionId,threadId);
  assert.deepEqual(chat.messages.map(m=>m.text),['Original question','The fixture answer']);
});
