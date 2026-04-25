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
      name: 'add_numbers',
      description:
        'Add two numbers and return the sum. Use for any addition, sum, plus, total, or "what is X plus Y" question involving two numeric values.',
      parameters: {
        type: 'object',
        required: ['a', 'b'],
        properties: {
          a: { type: 'number', description: 'The first number to add.' },
          b: { type: 'number', description: 'The second number to add.' },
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

  add_numbers: ({ a, b }) => String(Number(a) + Number(b)),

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
