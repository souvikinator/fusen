// A stand-in agent process. Every hook it is told to run is its own child, as a real agent's are, so killing it leaves
// a running hook behind the way a crashed agent does. Arguments: the fusen to run and the session id.
import { spawn } from 'node:child_process';

const [program, session] = process.argv.slice(2);

process.on('message', ({ id, event }) => {
  const hook = spawn(program, ['hook', event, '--agent', 'claude']);
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) {
    hook[name].on('data', (chunk) => {
      said[name] += chunk;
    });
  }
  hook.on('spawn', () => process.send({ id, pid: hook.pid }));
  hook.on('close', (code) => process.send({ id, code, ...said }));
  // Agents give a hook its details as input and then close it.
  hook.stdin.end(JSON.stringify({ session_id: session }));
});
