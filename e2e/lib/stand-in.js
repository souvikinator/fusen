// A stand-in for an agent, for tests of the page: it runs the same hooks as Claude Code, when the test says so.
export function standInAgent(sandbox, session) {
  const hook = (event) => ['hook', event, '--agent', 'claude', '--session', session];
  const endTurn = () => sandbox.fusen(hook('turn-ended'));

  // Starts a turn. Its listener hands over the next comments, which ends it: `handedOver` is their text.
  const startTurn = () => {
    const child = sandbox.start(hook('listen'));
    const said = [];
    child.stderr.on('data', (chunk) => {
      said.push(String(chunk));
    });
    const handedOver = new Promise((resolve) => {
      child.on('close', () => resolve(said.join('')));
    });
    return { handedOver };
  };

  const reply = (threadId, text) => sandbox.fusen(['reply', threadId, text], { FUSEN_SESSION: session });
  return { startTurn, endTurn, reply };
}
