// The model every agent talks to in these tests. It does what the newest message with a directive says, so a test
// writes the agent's part into what it types or asks:
//   [[run COMMAND]]  run it in the shell first
//   [[say TEXT]]     answer with TEXT: with `fusen reply` in a comment thread, otherwise in the chat
import { LLMock } from '@copilotkit/aimock';

const THREAD = /^\[(?<id>c_[0-9a-f]+)\]/gm;
const DIRECTIVE = /\[\[(?<name>run|say) (?<value>[\s\S]*?)\]\](?!\])/g;

const textOf = ({ content }) =>
  typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n');

const directives = (text, name) =>
  text
    .matchAll(DIRECTIVE)
    .filter((match) => match.groups.name === name)
    .map((match) => match.groups.value)
    .toArray();

const quote = (text) => `'${text.replaceAll("'", String.raw`'\''`)}'`;

// Each comment thread is answered with what its own newest `say` holds; a follow-up quotes the earlier ones first.
function plan(text) {
  const threads = text.matchAll(THREAD).toArray();
  const replies = threads.map((thread, index) => {
    const block = text.slice(thread.index, threads[index + 1]?.index);
    return `fusen reply ${thread.groups.id} ${quote(directives(block, 'say').at(-1) ?? 'noted')}`;
  });
  const said = threads.length > 0 ? 'done' : (directives(text, 'say').at(-1) ?? 'ok');
  return { commands: [...directives(text, 'run'), ...replies], said };
}

// Codex gives what a hook adds to a prompt as a message of its own, with the system's role.
const isInstruction = (message) => ['user', 'system'].includes(message.role) && textOf(message).includes('[[');

// The newest instruction starts at `at`. A prompt and what a hook added to it are one: they differ in role, unlike two
// prompts of which the first got no answer.
function instruction(messages, at) {
  const both = messages.slice(Math.max(at - 1, 0), at + 1);
  const isOne = both.every((message) => isInstruction(message)) && new Set(both.map(({ role }) => role)).size === 2;
  return (isOne ? both : [messages[at]]).map((message) => textOf(message)).join('\n');
}

function answer(messages) {
  const at = messages.findLastIndex((message) => isInstruction(message));
  const since = messages.slice(at + 1);
  const isOver = at === -1 || since.some((message) => message.role === 'assistant' && !message.tool_calls?.length);
  if (isOver) {
    return { content: 'ok' };
  }
  const { commands, said } = plan(instruction(messages, at));
  // Counted by the calls made since the instruction: the result of a command stopped earlier can arrive after it.
  const command = commands[since.flatMap((message) => message.tool_calls ?? []).length];
  return command === undefined ? { content: said } : { command };
}

const conversation = (model) =>
  model.getRequests().findLast((request) => request.body?.tools?.length)?.body.messages ?? [];

// How many messages of the conversation handed the agent a comment with this text, as new or as an earlier one of its
// thread. fusen quotes each comment of a hand-over after a bar, which nothing you type has.
export const handOvers = (model, body) =>
  conversation(model).filter((message) => message.role === 'user' && textOf(message).includes(`| ${body}`)).length;

// What the agent asked the model and got from its own commands, for reading after a failure.
export const transcript = (model) =>
  conversation(model)
    .filter((message) => message.role !== 'system')
    .map((message) => `--- ${message.role}\n${textOf(message)}${JSON.stringify(message.tool_calls ?? '')}`)
    .join('\n');

export async function startModel({ shell, shellCall }) {
  const model = new LLMock({ port: 0, logLevel: 'silent' });
  model.on({ predicate: () => true }, (request) => {
    // Agents also ask the model side questions, such as a title for the chat, and give it no shell for those.
    const canRun = request.tools?.some((tool) => tool.function.name === shell);
    const next = canRun ? answer(request.messages) : { content: 'ok' };
    return next.command === undefined ? next : { toolCalls: [shellCall(next.command)] };
  });
  await model.start();
  return model;
}
