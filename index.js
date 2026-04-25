import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import ollama from 'ollama';
import { tools, handlers } from './tools.js';
import * as history from './history.js';

const ROUTER_MODEL = 'functiongemma';
const MAX_TOOL_HOPS = 5;
const SYSTEM_PROMPT =
  'You are a model that can do function calling with the following functions';

async function turn(userInput) {
  // FunctionGemma is trained for single-turn + parallel tool calls only,
  // not multi-turn state aggregation, so each user input starts fresh.
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userInput },
  ];
  let toolSucceeded = false;
  const turnTools = [];
  let finalReply = null;

  loop: for (let hop = 0; hop < MAX_TOOL_HOPS; hop++) {
    const res = await ollama.chat({
      model: ROUTER_MODEL,
      messages,
      tools,
    });
    messages.push(res.message);

    const calls = res.message.tool_calls ?? [];
    if (calls.length === 0) {
      if (!toolSucceeded) {
        // Router didn't successfully route to a tool — fall back to the
        // big model with the user's original input.
        stdout.write(`[escalated to ${process.env.BIG_MODEL ?? 'gemma4:e2b'}]\n`);
        finalReply = await handlers.ask_big_model({ question: userInput });
      } else {
        finalReply = res.message.content;
      }
      break loop;
    }

    for (const call of calls) {
      const { name } = call.function;
      let args = call.function.arguments ?? {};
      // FunctionGemma sometimes routes to ask_big_model without filling
      // in the question — backfill from the user's original input so the
      // big model isn't asked nothing.
      if (name === 'ask_big_model' && !args.question) {
        args = { ...args, question: userInput };
      }
      stdout.write(`[tool] ${name}(${JSON.stringify(args)})\n`);
      const handler = handlers[name];
      let result;
      if (!handler) {
        result = `error: no handler for ${name}`;
      } else {
        try {
          result = await handler(args);
          toolSucceeded = true;
        } catch (err) {
          result = `error: ${err.message}`;
        }
      }
      turnTools.push({ name, args, result: String(result) });
      messages.push({ role: 'tool', content: String(result) });
    }
  }

  if (finalReply == null) {
    finalReply = `[router gave up after ${MAX_TOOL_HOPS} tool hops]`;
  }
  stdout.write(`${finalReply}\n`);

  history.record({ user: userInput, reply: finalReply, tools: turnTools });
  try {
    await history.maybeSummarize();
  } catch (err) {
    stdout.write(`[memory summarize failed: ${err.message}]\n`);
  }
}

const rl = readline.createInterface({
  input: stdin,
  output: stdout,
  terminal: stdin.isTTY,
});
stdout.write(`functiongemma router — empty line or "exit" to quit\n`);

const showPrompt = () => stdin.isTTY && stdout.write('> ');
showPrompt();

for await (const line of rl) {
  if (!line.trim() || line.trim() === 'exit') break;
  try {
    await turn(line);
  } catch (err) {
    stdout.write(`[error] ${err.message}\n`);
  }
  showPrompt();
}

rl.close();
