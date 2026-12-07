import { readFileSync } from 'node:fs';

const read = name => JSON.parse(readFileSync(new URL(`./codex-schema/${name}`, import.meta.url), 'utf8'));
const methods = file => {
  const schema = read(file);
  const found = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    const method = node.properties?.method?.enum?.[0];
    if (method) found.add(method);
    for (const value of Object.values(node)) walk(value);
  };
  walk(schema);
  return [...found].sort();
};

for (const file of ['ClientRequest.json', 'ServerRequest.json', 'ServerNotification.json']) {
  console.log(`\n### ${file}`);
  console.log(methods(file).join('\n'));
}

const v2 = read('codex_app_server_protocol.v2.schemas.json');
const names = Object.keys(v2.definitions || {});
console.log(`\n### v2 definitions (${names.length})`);
console.log(names.filter(name => /Thread|Turn|Model|Account|Item|Approval|Review|Plan|Token/i.test(name)).join('\n'));
