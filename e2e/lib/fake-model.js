// The model every agent talks to in these tests. It does what the newest message with a directive says, so a test
// writes the agent's part into what it types or asks:
//   [[run COMMAND]]  run it in the shell first
//   [[say TEXT]]     answer with TEXT: with `fusen reply` in a comment thread, otherwise in the chat
//   [[chat TEXT]]    answer with TEXT in the chat only, so a comment thread gets no reply
//   [[fail REASON]]  after any command, fail the model call with REASON, until the test says the outage is over
import { LLMock } from '@copilotkit/aimock';

const THREAD = /^\[(?<id>c_[0-9a-f]+)\]/gm;
const DIRECTIVE = /\[\[(?<name>run|say|chat|fail) (?<value>[\s\S]*?)\]\](?!\])/g;

const textOf = ({ content }) =>
  typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n');

const directives = (text, name) =>
  text
    .matchAll(DIRECTIVE)
    .filter((match) => match.groups.name === name)
    .map((match) => match.groups.value)
    .toArray();

const quote = (text) => `'${text.replaceAll("'", String.raw`'\''`)}'`;

// Each comment thread is answered with what its own newest `say` holds; a follow-up quotes the earlier ones first. A
// thread whose newest is a `chat` gets no reply.
function replyTo(id, block) {
  const newest = block
    .matchAll(DIRECTIVE)
    .filter((match) => match.groups.name === 'say' || match.groups.name === 'chat')
    .toArray()
    .at(-1);
  return newest?.groups.name === 'chat' ? [] : [`fusen reply ${id} ${quote(newest?.groups.value ?? 'noted')}`];
}

// An agent may join the message of a failed turn to the next one. So a thread handed over twice there is answered
// once, and only what follows the last hand-over can fail the call.
function plan(text) {
  const threads = text.matchAll(THREAD).toArray();
  const blocks = new Map(
    threads.map((thread, index) => [thread.groups.id, text.slice(thread.index, threads[index + 1]?.index)]),
  );
  const replies = [...blocks].flatMap(([id, block]) => replyTo(id, block));
  const said =
    directives(text, 'chat').at(-1) ?? (threads.length > 0 ? 'done' : (directives(text, 'say').at(-1) ?? 'ok'));
  const failures = directives(text.slice(threads.at(-1)?.index ?? 0), 'fail');
  return { runs: directives(text, 'run'), replies, said, failures };
}

// What you type can reach the model joined to a hand-over before it, such as that of a turn you stopped. Then only what
// you typed counts. fusen ends a hand-over with its instructions.
function newestPart(text) {
  const end = text.lastIndexOf('For each thread:');
  const typed = text.slice(end);
  return end !== -1 && typed.includes('[[') ? typed : text;
}

// Codex gives what a hook adds to a prompt as a message of its own, with the system's role.
const isInstruction = (message) => ['user', 'system'].includes(message.role) && textOf(message).includes('[[');

// The newest instruction ends at `at`. A prompt and what a hook added to it are one: they differ in role, unlike two
// prompts of which the first got no answer.
function instruction(messages, at) {
  const both = messages.slice(Math.max(at - 1, 0), at + 1);
  const isOne = both.every((message) => isInstruction(message)) && new Set(both.map(({ role }) => role)).size === 2;
  return (isOne ? both : [messages[at]]).map((message) => newestPart(textOf(message))).join('\n');
}

// A refusal agents don't wait out and try again, so the turn ends at once.
const refusal = (reason) => ({ error: { message: reason, type: 'invalid_request_error' }, status: 400 });

function answer(messages, restored) {
  const at = messages.findLastIndex((message) => isInstruction(message));
  const since = messages.slice(at + 1);
  const isOver = at === -1 || since.some((message) => message.role === 'assistant' && !message.tool_calls?.length);
  if (isOver) {
    return { content: 'ok' };
  }
  const { runs, replies, said, failures } = plan(instruction(messages, at));
  const failure = failures.find((reason) => !restored.has(reason));
  const commands = failure === undefined ? [...runs, ...replies] : runs;
  // Counted by the calls made since the instruction: the result of a command stopped earlier can arrive after it.
  const command = commands[since.flatMap((message) => message.tool_calls ?? []).length];
  if (command !== undefined) {
    return { command };
  }
  return failure === undefined ? { content: said } : refusal(failure);
}

const conversation = (model) =>
  model.getRequests().findLast((request) => request.body?.tools?.length)?.body.messages ?? [];

// How many messages of the conversation handed the agent a comment with this text, as new or as an earlier one of its
// thread. fusen quotes each comment of a hand-over after a bar, which nothing you type has.
export const handOvers = (model, body) =>
  conversation(model).filter((message) => message.role === 'user' && textOf(message).includes(`| ${body}`)).length;

// Goes by what the agent sent: `body` is a translation, without what the other form has no place for.
export const wasTold = (model, text) =>
  model.getRequests().some(({ requestBody }) => JSON.stringify({ requestBody }).includes(text));

// What the agent asked the model and got from its own commands, for reading after a failure.
export const transcript = (model) =>
  conversation(model)
    .filter((message) => message.role !== 'system' || isInstruction(message))
    .map((message) => `--- ${message.role}\n${textOf(message)}${JSON.stringify(message.tool_calls ?? '')}`)
    .join('\n');

export async function startModel({ shell, shellCall }) {
  const model = new LLMock({ port: 0, logLevel: 'silent', journalBodyCapBytes: 0 });
  const restored = new Set();
  model.on({ predicate: () => true }, (request) => {
    // Agents also ask the model side questions, such as a title for the chat, and give it no shell for those.
    const canRun = request.tools?.some((tool) => tool.function.name === shell);
    const next = canRun ? answer(request.messages, restored) : { content: 'ok' };
    return next.command === undefined ? next : { toolCalls: [shellCall(next.command)] };
  });
  await model.start();
  return Object.assign(model, { restored });
}
