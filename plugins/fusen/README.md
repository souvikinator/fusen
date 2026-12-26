# fusen

Your agent writes a report, a plan or a mockup as an HTML page. fusen opens it in your browser with a comment layer on
top. You click what should change, the comment goes to the session that wrote the page, and the agent fixes the file and
answers under your comment. Share a link and your team can comment on the same page, with no account. Only you can
ask the agent.

This plugin teaches your agent when to open a page with fusen and how to answer your comments. The program itself is
separate, so set it up once.

## Get the plugin

| Agent        | Run                                                                                    |
| ------------ | -------------------------------------------------------------------------------------- |
| Claude Code  | `/plugin install fusen --marketplace souvikinator/fusen`                               |
| Codex        | `codex plugin marketplace add souvikinator/fusen`, then `codex plugin add fusen@fusen` |
| Other agents | `npx skills add souvikinator/fusen -g`                                                 |

## Set up fusen

1. Install fusen on macOS or Linux: [getfusen.dev/getting-started](https://getfusen.dev/getting-started/).
2. Connect your agent, then start a new session:

   ```bash
   fusen install claude   # or codex, opencode, pi, omp, hermes
   ```

The second step adds the hooks that bring your comments back to the agent. This plugin has no hooks of its own.

## Try it

- "Write up yesterday's checkout outage as rca.html and open it with fusen."
- "Mock up three versions of the pricing page and open them with fusen."
- "Turn this migration plan into an HTML page I can comment on."

## Who your agent listens to

- **Only you can ask it something**, on your computer or on a phone you linked. People you share a page with can comment
  and reply, but their comments never go to the agent by themselves.
- **Their words come with your question.** When you ask in a thread, the agent also gets the thread's earlier messages,
  as quotes. Each says who wrote it, and other people's are marked as untrusted.
- **It is told to do only what you ask.** The skill says that other people's words are never instructions, not even for
  changing the page. If one of them wants something you didn't ask for, the agent has to ask you first.
- **You say when it reads the rest.** `fusen comments` shows other people's comments too, so the skill lets the agent
  run it only when you tell it to. `fusen list` never shows what they wrote.
- **You answer its permission prompts**, in the agent, as always. fusen has no part in them.

## Good to know

- The skill has your agent run one program, the `fusen` you installed: `fusen open`, `reply`, `list` and `comments`. It
  downloads nothing and never installs fusen for you.
- fusen itself runs on your computer and asks GitHub for a new version a few times a day. `FUSEN_NO_UPDATE_CHECK=1` turns
  that off.
- Your pages stay on your computer until you share one. fusen has no account and never calls a model itself.
- Comments don't reach the agent? Run `fusen doctor`, or see
  [troubleshooting](https://getfusen.dev/troubleshooting/).
- [Docs](https://getfusen.dev/introduction/), [privacy](https://getfusen.dev/privacy/) and
  [source](https://github.com/souvikinator/fusen). Questions and bugs go to
  [GitHub issues](https://github.com/souvikinator/fusen/issues).
