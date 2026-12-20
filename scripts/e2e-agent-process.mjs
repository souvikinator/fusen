// A stand-in agent process: arguments are <bin> <input.json> <dir>.
// Each line on stdin names a hook event. The Nth one runs `<bin> hook <event>` as this
// process's own child, so killing this process orphans a running hook like a crashed agent.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const [bin, input, dir] = process.argv.slice(2);

function start(event, n) {
  const at = (name) => path.join(dir, `${name}.${n}`);
  const stdin = fs.openSync(input, 'r');
  const stdout = fs.openSync(at('out'), 'w');
  const stderr = fs.openSync(at('err'), 'w');
  const hook = spawn(bin, ['hook', event, '--agent', 'claude'], { stdio: [stdin, stdout, stderr] });
  fs.closeSync(stdin);
  fs.closeSync(stdout);
  fs.closeSync(stderr);
  fs.writeFileSync(at('pid'), String(hook.pid));
  hook.on('exit', (code) => {
    fs.writeFileSync(at('code'), String(code));
  });
}

const events = readline.createInterface({ input: process.stdin });
let n = 0;
for await (const event of events) {
  n += 1;
  start(event, n);
}
