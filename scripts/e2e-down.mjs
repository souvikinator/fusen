import { connect, driverFor, waitFor } from './e2e-lib.mjs';

const RETURN_MS = 40_000;

const barSays = (shell) =>
  shell(
    `return { stopped: !!q('.status .dot.stopped'), text: q('.status .state.stopped')?.textContent ?? '', dot: q('.status .dot')?.className ?? '' }`,
  );

// The owner's page learns from its own live connection that fusen stopped, and that it is back.
export async function serverDown({ check, fusen, chrome, shots, shellURL }) {
  const owner = driverFor(await connect(await chrome.newTab()), shots);
  await owner.start();
  await owner.cdp('Page.navigate', { url: shellURL });
  await waitFor(() => owner.shell(`return !!q('.status .dot')`));
  const before = await barSays(owner.shell);
  check(
    'while fusen runs, the bar shows the agent and no stopped message',
    !before.stopped && before.text === '',
    JSON.stringify(before),
  );

  fusen('stop');
  const down = await waitFor(async () => {
    const seen = await barSays(owner.shell);
    return seen.stopped && seen;
  });
  check(
    'when fusen stops, the open page shows a red ring and "fusen isn’t running"',
    down && down.text === 'fusen isn’t running',
    JSON.stringify(down),
  );

  fusen('open', 'report.html', '--session', 'e2e', '--title', 'Latency RCA');
  const back = await waitFor(async () => {
    const seen = await barSays(owner.shell);
    return !seen.stopped && seen.dot !== '' && seen;
  }, RETURN_MS);
  check('when fusen is back, the bar returns to the agent state', back && back.text === '', JSON.stringify(back));
  owner.close();
}
