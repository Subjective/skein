const pty = require('node-pty'); const fs = require('fs'); const path = require('path');
const dll = process.argv[2] === 'dll'; const out = path.join(__dirname, `read-${process.argv[2]}.txt`);
const p = pty.spawn(process.env.PY, [path.join(__dirname, 'read.py')], { useConpty: true, useConptyDll: dll, cols: 100, rows: 30, env: { ...process.env, OUT: out } });
let got = '', started = false;
p.onData(d => { got += d; if (!started && got.includes('READY')) { started = true; run(); } });
async function run() {
  for (let i = 0; i < 8; i++) { p.write(`\x1b[<0;${3 + i};63M`); p.write(`\x1b[<0;${3 + i};63m`); await new Promise(r => setTimeout(r, 200)); }
  p.write('\x1b[<64;5;5M'.repeat(20)); await new Promise(r => setTimeout(r, 300));
  p.write('\x1b'); await new Promise(r => setTimeout(r, 300));
  await new Promise(r => setTimeout(r, 1000));
  console.log(`=== ${process.argv[2]}  modes ${JSON.stringify([...new Set(got.match(/\x1b\[\?[\d;]+[hl]/g) || [])])}`);
  console.log(fs.readFileSync(out, 'utf8')); p.kill(); process.exit(0);
}
setTimeout(() => { console.log('timeout', JSON.stringify(got.slice(-300))); process.exit(1); }, 20000);
