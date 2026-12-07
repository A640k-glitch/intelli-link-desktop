import fs from 'node:fs';
for (const f of ['src/index.html','src/app.js','src/style.css','companion/companion.mjs']) {
  const b = fs.readFileSync(f);
  const s = b.toString('utf8');
  const bad = [];
  for (let i=0;i<s.length;i++){ if (s[i]==='\uFFFD') { bad.push(i); } }
  console.log(f, 'replacement chars:', bad.length, 'BOM:', b[0]===0xEF);
  if (bad.length) {
    for (const i of bad.slice(0,8)) console.log('   ...'+s.slice(Math.max(0,i-45),i+45).replace(/\n/g,'\\n')+'...');
  }
}
