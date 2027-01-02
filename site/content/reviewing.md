---
title: Review a page
group: Reviewing
weight: 10
lead: "Comment on any part of a page, ask the agent to change it, and see what it changed."
description: "Review an agent-written HTML page with fusen: comment on text or any element, send it to your agent, follow its progress, and use keyboard shortcuts."
aliases: ["/toolbar/"]
---

{{< shot name="thread" alt="An incident report open in fusen: a comment on “2.4 s” with the agent's answer, and the toolbar at the bottom" >}}

## Leave a comment

<ol class="steps">
<li>

### Point at something

Select some text. Or press <kbd>C</kbd> and click anything: a chart, a table cell, a button. Your
comment stays on that spot, even when the page changes. If that part is removed or moved elsewhere, a dashed
pin stays where it was, and the [Comments list](#the-comments-list) says so.

</li>
<li>

### Write it

Say what should change, or ask a question. If you pressed <kbd>C</kbd> and clicked the wrong thing, click the
right one: the comment you are writing moves there with its text.

</li>
<li>

### Choose who gets it

Click the arrow on the send button:

{{< shot name="ask" alt="The send button's menu: Comment, Ask agent, and Ask agent privately, each with who sees it" narrow="true" >}}

| Choice                  | What happens                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| **Comment**             | It stays on the page. The agent isn't asked                                                     |
| **Ask agent**           | Your agent gets it now                                                                          |
| **Ask agent privately** | The agent gets it, and only you see the answer. [More](../collaborate/#ask-the-agent-privately) |

Only you can ask the agent. People you share the page with can comment and reply.

To have the agent work through plain comments too, tell it in its chat, for example "go through all
the comments on the page". It reads them with `fusen comments`.

</li>
</ol>

## Follow the agent

A label on the thread tells you where your question is:

| Label                    | What it means                                   |
| ------------------------ | ----------------------------------------------- |
| `Going to the agent`     | The agent will pick it up in a moment           |
| `Goes to the agent next` | The agent is busy and takes it next             |
| `Waits for the agent`    | No agent is listening yet                       |
| `Agent is on it`         | The agent has it. The pin pulses while it works |
| `No answer`              | The agent stopped before it answered            |

Stuck on `Waits for the agent`? See [Troubleshooting](../troubleshooting/#the-agent-isnt-connected).

### When the agent stops without answering

If the agent's turn ends before it answers (you pressed <kbd>Esc</kbd>, the model's API failed, or the
agent was closed), the thread says `No answer`, with the same label on its pin and in the Comments
list. Open the thread and press **Ask again** to send the same question once more. fusen never sends
it by itself, so a failing API can't loop. If the agent answers anyway, the label goes away. People you
share the page with never see this.

## See what changed

When the agent edits the file, the page reloads by itself. Your comments stay in place. A small
bar next to the toolbar takes you through each change, one at a time.

### Before and after

fusen takes a photo of the part you comment on. When that part says something else later, or goes away,
fusen takes another one, and the thread shows **Before** and **After**. Click the arrow under a photo to
open or fold it. A change in looks alone gets no new photo.

The photo is drawn from the page itself, so nothing else on your screen is in it. On a shared page,
[others see photos too](../sharing/#comments-and-photos).

## Close a thread

Happy with the answer? Click ✓ on the thread. Only you can do this. The agent can't close threads.

## The toolbar

{{< shot name="toolbar" alt="The toolbar: grip, fusen mark and page name, add comment, Comments with 3 and a red dot, Share, more, a collaborator's face and the agent's green dot" >}}

From left to right:

| Part          | What it does                                                                        |
| ------------- | ----------------------------------------------------------------------------------- |
| **Grip**      | Drag it to move the toolbar to any edge. Press <kbd>Home</kbd> on it to put it back |
| **Page name** | Opens [your pages](../pages/)                                                       |
| **+**         | Adds a comment                                                                      |
| **Comments**  | Lists every thread. A red dot means there is something new                          |
| **Share**     | Puts a copy online. See [Share a page](../sharing/)                                 |
| **⋯**         | More: dark page, hide the toolbar, and update fusen when there is a new version     |
| **Faces**     | The other people who have the page open                                             |
| **Dot**       | Shows what the agent is doing                                                       |

The dot is green when the agent is listening, and turns into **Working** while it works. A grey ring
means the agent isn't connected, and a red ring that fusen isn't running: see
[Troubleshooting](../troubleshooting/#the-agent-isnt-connected).

{{< shot name="menu" alt="The more menu above the toolbar: Dark page, Hide toolbar, and a link to the fusen website" narrow="true" >}}

## The comments list

{{< shot name="comments" alt="The Comments list: Open, Resolved and All tabs, with the thread that has news first" narrow="true" >}}

Click **Comments** to see every thread. New replies are at the top. Click a thread to jump to it.

## Keyboard shortcuts

On a page:

| Key                               | What it does                 |
| --------------------------------- | ---------------------------- |
| <kbd>C</kbd>                      | Comment: then click a spot   |
| <kbd>V</kbd>                      | Stop commenting and browse   |
| <kbd>P</kbd>                      | Open [your pages](../pages/) |
| <kbd>Esc</kbd>                    | Close what's open            |
| <kbd>Enter</kbd>                  | Send                         |
| <kbd>Shift</kbd> <kbd>Enter</kbd> | Start a new line             |

In [your pages](../pages/):

| Key                                                              | What it does          |
| ---------------------------------------------------------------- | --------------------- |
| <kbd>↑</kbd> <kbd>↓</kbd>                                        | Move through the list |
| <kbd>Enter</kbd>                                                 | Open the page         |
| <kbd>⌘</kbd> <kbd>⌫</kbd> (<kbd>Ctrl</kbd> <kbd>Backspace</kbd>) | Remove the page       |
