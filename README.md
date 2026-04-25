# functiongemma-node

A barebones Node.js sketch that uses [FunctionGemma](https://ai.google.dev/gemma/docs/functiongemma) (Google's Gemma 3 270M variant fine-tuned for function calling) as a fast local router. Each user prompt either fires a local function or escalates to a larger local model.

Everything runs on your machine via [Ollama](https://ollama.com). No network calls.

**Goal.** A starting point for adding local-first ML and a natural-language interface to current or future projects. The router, escalation fallback, memory, and tool registry are intentionally small enough to lift out and rewire into something else — a CLI that wraps your existing scripts, an editor command palette, a desktop sidecar — without dragging a framework along with them.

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

## Performance

Rough timings observed on an M-series Mac with both models warm in Ollama:

| Path | Latency |
| --- | --- |
| Local tool (`get_time`, `add_numbers`, `list_files`) | ~0.5s |
| Big-model fact lookup (`gemma4:e2b`) | ~2–3s |
| Big-model creative generation | ~5–6s |
| Cold start (first call after model unload) | +5–10s for the load |

Ollama keeps each model resident for ~5 minutes after last use (by default), so a session of mixed prompts feels close to the warm numbers above. The router/big-model split is the whole point: trivia and tool calls return in the warm-tool tier, only the genuinely-hard prompts pay the big-model tier.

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
| `math(expression)` | "what is 17 plus 25?", "43 + 5", "(2+3)*4" |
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

## Swapping out Ollama

Ollama is the simplest path because it ships the FunctionGemma chat template (the `<start_function_declaration>`, `<escape>` tokens documented in the [formatting guide](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices)) and converts standard OpenAI-shape `tools` into it for you. Nothing about this repo is locked to it though — the integration surface is just two calls in [`tools.js`](tools.js) and [`index.js`](index.js):

```js
ollama.chat({ model, messages, tools }) // → { message: { content, tool_calls } }
```

Drop-in alternatives:

- **[llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server`** with its OpenAI-compatible `/v1/chat/completions`. Run with `--jinja` and a chat template that knows the FunctionGemma tokens, then point an `openai` client at `http://127.0.0.1:8080/v1`.
- **[node-llama-cpp](https://node-llama-cpp.withcat.ai/)** for in-process inference (no daemon, single process). Its tool-calling API is grammar-based — you'd hand-wire the FunctionGemma chat template that Ollama hides for us.
- **[MLX / mlx-lm](https://github.com/ml-explore/mlx-lm)** on Apple Silicon. Python-side; expose via its built-in `mlx_lm.server` (also OpenAI-compatible).
- **[LM Studio](https://lmstudio.ai/)** if you want a GUI in front of an OpenAI-compatible local server.

The two things you give up by leaving Ollama are (1) the built-in FunctionGemma chat template and (2) the standard OpenAI tool-call serialization. Both are documented; redoing them is a few hours of work, not architectural.

**Routing the big model to the cloud.** Common variant: keep FunctionGemma local for the fast/private routing tier, but let `ask_big_model` hit a hosted API (Anthropic, OpenAI, Gemini, Groq, etc.) instead of a second local model. The handler in [`tools.js`](tools.js) is a single function — swap the `ollama.chat` call for an SDK call (or `fetch` against an OpenAI-compatible `/v1/chat/completions`) and you've got a local-router / cloud-thinker hybrid. Routing decisions and tool execution still stay on-device; only the prompts that genuinely need bigger reasoning leave the machine.

## References

- [FunctionGemma overview](https://ai.google.dev/gemma/docs/functiongemma)
- [Formatting & best practices](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices)
- [Ollama FunctionGemma model page](https://ollama.com/library/functiongemma)
- [ollama-js calculator example](https://github.com/ollama/ollama-js/blob/main/examples/tools/calculator.ts) — the tool-call loop pattern this code follows.

## License

MIT — see [LICENSE](LICENSE).
