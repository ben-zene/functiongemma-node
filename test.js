import { spawn } from 'node:child_process';

const cases = [
  {
    name: 'get_time fires on time question',
    prompt: 'what time is it?',
    expect: ['[tool] get_time'],
  },
  {
    name: 'math handles a "plus" phrase',
    prompt: 'what is 17 plus 25?',
    expect: ['[tool] math', '42'],
  },
  {
    name: 'math handles the + operator',
    prompt: 'what is 43 + 5?',
    expect: ['[tool] math', '48'],
  },
  {
    name: 'list_files shows the current directory',
    prompt: 'show me the files in the current directory',
    expect: ['[tool] list_files', 'index.js'],
  },
  {
    name: 'creative request escalates to big model',
    prompt: 'write a haiku about cats',
    expect: ['[escalated to'],
  },
  {
    name: 'explicit ask_big_model returns a known fact',
    prompt: 'use ask_big_model to tell me what the capital of Mongolia is',
    expect: ['Ulaanbaatar'],
  },
];

const TIMEOUT_MS = 60_000;

function runCase({ prompt }) {
  return new Promise((resolve) => {
    const child = spawn('node', ['index.js'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ out, timedOut: true });
    }, TIMEOUT_MS);
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ out, timedOut: false });
    });
    child.stdin.write(`${prompt}\nexit\n`);
    child.stdin.end();
  });
}

const verbose = process.env.VERBOSE === '1';
let pass = 0;
let fail = 0;

for (const c of cases) {
  process.stdout.write(`▸ ${c.name} ... `);
  const start = Date.now();
  const { out, timedOut } = await runCase(c);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  const lower = out.toLowerCase();
  const missing = c.expect.filter((e) => !lower.includes(e.toLowerCase()));
  if (timedOut) {
    process.stdout.write(`TIMEOUT (${elapsed}s)\n`);
    fail++;
  } else if (missing.length === 0) {
    process.stdout.write(`PASS (${elapsed}s)\n`);
    pass++;
  } else {
    process.stdout.write(`FAIL (${elapsed}s) — missing: ${missing.join(', ')}\n`);
    fail++;
  }
  if (verbose || (missing.length > 0 && !timedOut)) {
    process.stdout.write(`---\n${out.trimEnd()}\n---\n`);
  }
}

process.stdout.write(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail > 0 ? 1 : 0);
