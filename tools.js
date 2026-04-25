import { promises as fs } from 'node:fs';
import path from 'node:path';
import ollama from 'ollama';
import { asContextString } from './history.js';

const BIG_MODEL = process.env.BIG_MODEL ?? 'gemma4:e2b';

export const tools = [
  {
    type: 'function',
    function: {
      name: 'get_time',
      description:
        'Get the current date and time as an ISO-8601 string. Use this whenever the user asks what time it is, the current time, today\'s date, the current date, the timestamp, or what day it is right now.',
      parameters: { type: 'object', required: [], properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'math',
      description:
        'Evaluate an arithmetic expression and return the numeric result. Use for any addition, subtraction, multiplication, or division question, including phrasings like "what is X plus Y", "X times Y", or expressions written with the + - * / operator symbols. Pass exactly the operation the user asked for — do not add, drop, or modify operators or numbers.',
      parameters: {
        type: 'object',
        required: ['expression'],
        properties: {
          expression: {
            type: 'string',
            description:
              'The exact arithmetic expression the user asked about, in standard infix form (e.g. "43 + 5", "17 + 25", "(2+3)*4"). Translate "plus" to +, "minus" to -, "times" to *, "divided by" to /. Do not invent additional operators or operands.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List the filenames inside a filesystem directory. Only call this when the user explicitly asks to list, show, or read files in a directory or folder on disk. Do not call this for places, locations, topics, or non-filesystem questions.',
      parameters: {
        type: 'object',
        required: ['path'],
        properties: {
          path: {
            type: 'string',
            description:
              'Filesystem path relative to the working directory, e.g. "." for the current directory or "src" for a subfolder. Must be a real directory name; do not pass topics, place names, or made-up paths.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_big_model',
      description:
        'Default fallback: forward the user\'s request to a larger, more capable local model and return its reply. Use this for any factual question, knowledge query, or open-ended request, including: capital cities, geography, history, science, definitions ("what is X", "who is Y", "where is Z"), creative writing (poems, stories, jokes, haiku), explanations, opinions, advice, weather, summarization, translation, code generation, or any long-form prose answer. If a question is about facts, places, or people rather than this filesystem, call this tool. If no other tool fits, call this one instead of refusing.',
      parameters: {
        type: 'object',
        required: ['question'],
        properties: {
          question: {
            type: 'string',
            description:
              'The full user request to forward verbatim to the larger model.',
          },
        },
      },
    },
  },
];

export const handlers = {
  get_time: () => new Date().toISOString(),

  math: ({ expression }) => {
    if (typeof expression !== 'string') {
      throw new Error('expression must be a string');
    }
    const expr = expression.trim();
    if (!/^[\d+\-*/%().\s]+$/.test(expr)) {
      throw new Error(
        'expression contains disallowed characters; only digits, + - * / % ( ) . and whitespace are allowed',
      );
    }
    let value;
    try {
      value = Function(`'use strict'; return (${expr});`)();
    } catch (err) {
      throw new Error(`could not evaluate "${expr}": ${err.message}`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`"${expr}" did not evaluate to a finite number`);
    }
    return String(value);
  },

  list_files: async ({ path: rel }) => {
    const cwd = process.cwd();
    const resolved = path.resolve(cwd, rel ?? '.');
    if (!resolved.startsWith(cwd)) {
      throw new Error(`refused: ${rel} escapes the working directory`);
    }
    const entries = await fs.readdir(resolved, { withFileTypes: true });
    return entries
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .join('\n');
  },

  ask_big_model: async ({ question }) => {
    const context = asContextString();
    const messages = [];
    if (context) {
      messages.push({
        role: 'system',
        content: `Context from earlier in this session:\n${context}`,
      });
    }
    messages.push({ role: 'user', content: question });
    const res = await ollama.chat({ model: BIG_MODEL, messages });
    return res.message.content;
  },
};
