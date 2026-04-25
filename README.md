# node-ml-fgemma

A barebones Node.js sketch that uses [FunctionGemma](https://ai.google.dev/gemma/docs/functiongemma) (Google's Gemma 3 270M variant fine-tuned for function calling) as a fast local router. Each user prompt either fires a local function or escalates to a larger local model.

Everything runs on your machine via [Ollama](https://ollama.com). No network calls.

## How routing works

```text
user input
   │
   ▼
FunctionGemma (270M, ~301MB)
   │
   ├── tool call succeeds ─▶ run handler ─▶ FunctionGemma summarises ─▶ reply
   │
   └── no tool call, OR every tool call errors
        │
        ▼
        ask_big_model  ─▶  gemma4:e2b (or whatever BIG_MODEL is set to)
        │
        ▼
       reply
```

A turn escalates to the big model when no tool *successfully* fires. That covers two cases: FunctionGemma refuses or replies in plain prose ("I cannot assist…"), and FunctionGemma routes to a tool with bogus arguments and the handler throws. Either way, the original user input is forwarded verbatim to the big model and its reply is printed under an `[escalated to …]` marker.

FunctionGemma itself sees **no cross-turn state** — it's trained for single-turn / parallel tool calls only, not multi-turn state aggregation, per the [official guidance](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices). The big model does see history (see below).

## Memory

[`history.js`](history.js) keeps an in-memory log of every turn — the user's input, the final reply they saw, and the tool calls that fired. The log is injected as a `system` prefix on every call to `ask_big_model`, whether the big model was reached by FunctionGemma routing or by the implicit escalation fallback.

**Why FunctionGemma doesn't get the history.** FunctionGemma is trained on single-turn tool calling and at 270M params produces noticeably muddled prose. Asking it to absorb a multi-turn transcript fights its training distribution. The big model is the right consumer for context.

**Bounding via lazy summarization.** Once the log's char count crosses `MEMORY_BUDGET_CHARS` (default 4000), all but the last two entries get folded into a running summary via a one-shot call to the big model: *"Write a single paragraph under 200 words that summarises the user's session so far. Keep concrete details…"* The summary plus the most recent two raw turns become the new context. Subsequent overflows fold the prior summary in too, so it stays bounded.

| Env var | Default | What it does |
| --- | --- | --- |
| `MEMORY_BUDGET_CHARS` | `4000` | Char budget for the raw log before summarization triggers. |
| `DEBUG` | unset | General debug flag. Currently: when `1`, includes tool calls/args/results in the context block sent to the big model, and prints `[memory summarized, summary=Nc]` each time the summary is rebuilt. Future modules will read the same flag. |

## Prerequisites

- Node 18+ (uses `node:readline/promises` and top-level `await`).
- [Ollama](https://ollama.com/download) v0.13.5 or later.
- The two models pulled locally:

  ```bash
  ollama pull functiongemma
  ollama pull gemma4:e2b      # or whatever you want BIG_MODEL to be
  ```

## Install

```bash
npm install
```

## Run

```bash
npm start
```

Empty line or `exit` to quit.

Override the big model:

```bash
BIG_MODEL=llama3.1:8b npm start
```

## Tests

```bash
npm test
```

[`test.js`](test.js) spawns `node index.js` for each case, pipes the prompt + `exit` over stdin, and checks the captured stdout for expected substrings (case-insensitive). Subprocess isolation means each test gets a fresh in-memory history. Set `VERBOSE=1` to dump full output for every case.

## Files

- [`index.js`](index.js) — REPL loop, the chat → tool → escalate routing, and per-turn memory recording.
- [`tools.js`](tools.js) — Tool schemas (Ollama / OpenAI-shape) and their handlers. `ask_big_model` injects history context.
- [`history.js`](history.js) — In-memory turn log with lazy summarization.
- [`test.js`](test.js) — Subprocess-based test runner.
- [`package.json`](package.json) — single dep, `ollama`.

## The four example tools

| Tool | When it fires |
| --- | --- |
| `get_time` | "what time is it?", "today's date" |
| `add_numbers(a, b)` | "add 17 and 25", "what is 3 plus 4" |
| `list_files(path)` | "show files in current dir", "list the src folder" |
| `ask_big_model(question)` | Anything else — reached either by FunctionGemma routing here directly, or via the implicit fallback |

## Adding a tool

In [`tools.js`](tools.js), add an entry to `tools` and a handler with the same name in `handlers`:

```js
{
  type: 'function',
  function: {
    name: 'my_tool',
    description: 'Concise but keyword-rich. The model only knows what you write here.',
    parameters: {
      type: 'object',
      required: ['arg1'],
      properties: {
        arg1: { type: 'string', description: '...' },
      },
    },
  },
}
```

```js
my_tool: async ({ arg1 }) => {
  // return a string; complex returns get JSON.stringify'd by the caller
}
```

The [FunctionGemma docs](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices) call out **semantic enrichment** — the description should include the words a user might use to phrase the request, not just what the function literally does. A function called `get_current_temperature` won't fire on "is it cold?" unless the description says so.

## Known limits

- **270M model = quirky NL wrap.** Tool calls are usually correct; the natural-language reply that wraps them can be muddled or terse. The deterministic data is right.
- **Reflexive refusals on creative content.** FunctionGemma sometimes refuses haiku/poem/etc. requests rather than calling `ask_big_model` directly. The fallback in `index.js` catches this so the user still gets an answer.
- **Argument hallucination.** The router occasionally invents path or argument values (e.g. `path: "Mongolia"` for "what is the capital of Mongolia"). The fallback catches this when the handler then errors.
- **Multi-turn memory is intentionally not preserved.** Each prompt is independent. If you want chat-style continuity, you'd be working against FunctionGemma's training distribution; the docs recommend fine-tuning for that.

## References

- [FunctionGemma overview](https://ai.google.dev/gemma/docs/functiongemma)
- [Formatting & best practices](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices)
- [Ollama FunctionGemma model page](https://ollama.com/library/functiongemma)
- [ollama-js calculator example](https://github.com/ollama/ollama-js/blob/main/examples/tools/calculator.ts) — the tool-call loop pattern this code follows.
