# Co-pilot evaluations

Ten requests (French and English) that the AI co-pilot must turn into a correct diagram, and a scorer that checks the result. They measure whether a change to the prompts, the tool descriptions or the review steps makes the co-pilot better or worse.

## Files

- `cases.json`: each case has a `request` (the text sent to the co-pilot) and `expect`, what any correct diagram drawn from it must contain.
- `score.mjs`: `scoreDiagram(shapes, expect)` reads the result of the `get_shapes` MCP tool and returns `{ passed, checks }`.
- `../scripts/eval-copilot.mjs`: runs the cases with a real model in the real editor.
- `results/`: one JSON file per run (not committed).

## What `expect` can hold

| Key | Meaning |
| --- | --- |
| `lanes`, `tasks` | Names that must appear. Each entry is a list of keyword alternatives (`pay\|pai\|regl`), case and accents ignored. |
| `pools` | Minimum number of pools. |
| `messageFlows` | Minimum number of message flows. |
| `gateways`, `parallelGateways` | Minimum number of gateways (any kind, or parallel only). |
| `endEvents` | Minimum number of end events. |
| `timers` | Minimum number of timer events. |
| `loops` | `true` when the sequence flows must form a cycle. |

The expectations are deliberately loose: they check the structure the request asks for, not one particular drawing.

## Running

The scorer is tested without a model (`npm test` runs `test/evals.test.mjs`). A real run calls the model for every case, so it is meant to be started by hand, for example before a release:

```sh
npm ci && (cd mcp && npm ci)
ANTHROPIC_API_KEY=... node scripts/eval-copilot.mjs
```

Options:

- `--model <id>`: the model to use (default `claude-sonnet-5-5`).
- `--case <id>`: run one case only.
- `--no-assist`: turn off the critique, self-correction and review, to measure what they add.

The script starts the MCP server (port 3333, with the key on the server side) and the editor (port 5173), sends each request to the co-pilot in Chromium through Playwright, waits for the end of the answer, reads the diagram through the MCP server and scores it. It prints one line per case and writes `evals/results/<date>.json`. Nothing is sent anywhere else than the model provider.
