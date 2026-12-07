import fs from 'node:fs';
const s = fs.readFileSync('src/index.html','utf8').split('\n');
for (const n of [1250]) console.log(JSON.stringify(s[n-1]));
