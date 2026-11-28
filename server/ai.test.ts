import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// Local mock of Groq's OpenAI-compatible endpoint; set before importing ai.ts.
const requests: Array<{ model: string; response_format?: { type: string }; auth: string }> = [];
let failNextWith429 = 0;
let failPrimary = false;

const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw);
    requests.push({ model: body.model, response_format: body.response_format, auth: String(req.headers.authorization) });
    if (failNextWith429 > 0) {
      failNextWith429--;
      res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
      res.end('{"error":{"message":"rate limited"}}');
      return;
    }
    if (failPrimary && body.model === 'primary-model') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"model decommissioned"}}');
      return;
    }
    const system: string = body.messages[0].content;
    let content: string;
    if (body.response_format?.type === 'json_object' && system.includes('"score"')) {
      content = '{"score": 7.5, "rationale": "Identified the boundary flip."}';
    } else if (body.response_format?.type === 'json_object') {
      content =
        '```json\n{"goal_clarity":3,"io_constraints":3.5,"edge_cases_examples":2,"context_relevance":3,"verification_criteria":2.5,' +
        '"quotes":{"goal_clarity":"Implement mergeIntervals"},"rationales":{"goal_clarity":"Clear target."},"summary_note":"Add edge cases."}\n```';
    } else {
      content = 'Here you go:\n```javascript\nfunction solve(x) { return x; }\n```';
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      })
    );
  });
});
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
const port = (mock.address() as AddressInfo).port;

process.env.GROQ_BASE_URL = `http://127.0.0.1:${port}/openai/v1`;
process.env.GROQ_API_KEY = 'gsk_test';
process.env.GROQ_PRIMARY_MODEL = 'primary-model';
process.env.GROQ_FAST_MODEL = 'fast-model';
const ai = await import('./ai');

test.after(() => mock.close());

test('chat assistant uses primary model, bearer auth, real usage and extracts code', async () => {
  requests.length = 0;
  const res = await ai.generateCandidateAssistance({
    systemInstruction: 'sys',
    optimizedContentsText: 'write solve',
    naiveFullText: 'write solve '.repeat(200),
    l1CacheEnabled: false,
    turnIndex: 1,
  });
  assert.equal(requests[0].model, 'primary-model');
  assert.equal(requests[0].auth, 'Bearer gsk_test');
  assert.equal(res.code, 'function solve(x) { return x; }');
  assert.equal(res.tokens_in, 120);
  assert.equal(res.tokens_out, 30);
  assert.equal(res.fallback_used, false);
  assert.ok(res.naive_tokens >= res.billable_tokens);
});

test('falls back to fast model when primary errors', async () => {
  requests.length = 0;
  failPrimary = true;
  const res = await ai.generateCandidateAssistance({
    systemInstruction: 'sys',
    optimizedContentsText: 'x',
    naiveFullText: 'x',
    l1CacheEnabled: false,
    turnIndex: 1,
  });
  failPrimary = false;
  assert.equal(res.fallback_used, true);
  assert.equal(res.model, 'fast-model');
});

test('retries after 429 rate limit', async () => {
  requests.length = 0;
  failNextWith429 = 1;
  const summary = await ai.generateRollingSummary('[Turn 1 user]: hello');
  assert.ok(summary.length > 0);
  assert.equal(requests.length, 2);
});

test('3x hybrid judge uses JSON mode and tolerates fenced JSON', async () => {
  requests.length = 0;
  const { dimensions } = await ai.runHybridPromptJudge({
    challengeTitle: 'Merge Intervals',
    userTurns: [{ turn_index: 1, content: 'Implement mergeIntervals(intervals) in JavaScript.' }],
  });
  assert.equal(requests.length, 3);
  assert.ok(requests.every((r) => r.response_format?.type === 'json_object'));
  const goal = dimensions.find((d) => d.key === 'goal_clarity')!;
  assert.deepEqual(goal.llm_runs, [3, 3, 3]);
  assert.equal(goal.llm_score, 3);
  assert.equal(dimensions.length, 5);
});

test('per-turn judge and root-cause judge parse structured scores', async () => {
  const turn = await ai.scoreSinglePromptTurnWithLLM({
    challengeTitle: 'X',
    phase: 'generate',
    promptText: 'do it',
    turnIndex: 1,
  });
  assert.equal(turn?.io_constraints, 3.5);
  assert.equal(turn?.summary_note, 'Add edge cases.');

  const rc = await ai.judgeRootCauseStatement({
    statement: 'The < was flipped to <= so equal boundaries merge wrongly',
    mutationTitle: 'Boundary flip',
    mutationDescription: '',
    originalLine: 'a < b',
    mutatedLine: 'a <= b',
    lineNumber: 3,
  });
  assert.equal(rc?.score, 7.5);
});
