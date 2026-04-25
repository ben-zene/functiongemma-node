import ollama from 'ollama';

const BIG_MODEL = process.env.BIG_MODEL ?? 'gemma4:e2b';
const DEBUG = process.env.DEBUG === '1';
const MEMORY_BUDGET_CHARS = Number(process.env.MEMORY_BUDGET_CHARS ?? 4000);
const KEEP_RECENT = 2;

let entries = [];
let summary = null;

export function record(entry) {
  entries.push(entry);
}

export function asContextString() {
  if (!summary && entries.length === 0) return '';
  const parts = [];
  if (summary) parts.push(`Earlier conversation summary:\n${summary}`);
  if (entries.length) {
    parts.push(`Recent turns:\n${entries.map(formatEntry).join('\n')}`);
  }
  return parts.join('\n\n');
}

export async function maybeSummarize() {
  const totalChars =
    (summary?.length ?? 0) +
    entries.reduce((n, e) => n + JSON.stringify(e).length, 0);
  if (totalChars <= MEMORY_BUDGET_CHARS) return;

  const toFold = entries.slice(0, -KEEP_RECENT);
  if (toFold.length === 0) return;
  const keep = entries.slice(-KEEP_RECENT);

  const prior = summary ? `Existing summary:\n${summary}\n\n` : '';
  const transcript = toFold.map(formatEntry).join('\n');
  const prompt =
    `${prior}New turns to fold in:\n${transcript}\n\n` +
    `Write a single paragraph under 200 words that summarises the user's session so far. ` +
    `Keep concrete details (numbers, filenames, places asked about, decisions made). ` +
    `Output only the summary text.`;

  const res = await ollama.chat({
    model: BIG_MODEL,
    messages: [{ role: 'user', content: prompt }],
  });
  summary = res.message.content.trim();
  entries = keep;
  if (DEBUG) {
    process.stdout.write(`[memory summarized, summary=${summary.length}c]\n`);
  }
}

function formatEntry({ user, reply, tools }) {
  const lines = [`User: ${user}`];
  if (DEBUG && tools?.length) {
    for (const t of tools) {
      lines.push(
        `  [tool] ${t.name}(${JSON.stringify(t.args)}) -> ${truncate(t.result, 200)}`,
      );
    }
  }
  lines.push(`Assistant: ${truncate(reply, 500)}`);
  return lines.join('\n');
}

function truncate(s, n) {
  const str = String(s ?? '');
  return str.length > n ? str.slice(0, n) + '…' : str;
}
