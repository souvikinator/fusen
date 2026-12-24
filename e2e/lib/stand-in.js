// A stand-in for an agent, for tests of the page: it runs the same hooks as Claude Code, when the test says so.
export function standInAgent(sandbox, session) {
  const hook = (event) => ['hook', event, '--agent', 'claude', '--session', session];
  // Each turn has a name, as Claude Code's have: its hooks don't wait for each other, so a turn's end can reach fusen
  // before its start.
  let turns = 0;
  const details = () => JSON.stringify({ prompt_id: `turn-${turns}` });
  const endTurn = () => sandbox.fusen(hook('turn-ended'), {}, details());

  // Starts a turn. Its listener hands over the next comments, which ends it: `handedOver` is their text.
  const startTurn = () => {
    turns += 1;
    const child = sandbox.start(hook('listen'), details());
    const said = [];
    child.stderr.on('data', (chunk) => {
      said.push(String(chunk));
    });
    const handedOver = new Promise((resolve) => {
      child.on('close', () => resolve(said.join('')));
    });
    return { handedOver };
  };

  // A turn that nobody waits behind: its listener gives up at once, so what is asked next stays with fusen.
  const startDeafTurn = () => {
    turns += 1;
    return sandbox.fusen([...hook('listen'), '--timeout', '1ms'], {}, details());
  };

  const reply = (threadId, text) => sandbox.fusen(['reply', threadId, text], { FUSEN_SESSION: session });
  return { startTurn, startDeafTurn, endTurn, reply };
}
