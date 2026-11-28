import test from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Request, Response } from 'express';
import { createRateLimiter } from './http';

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  return res;
}

test('rate limiter blocks after max requests per IP and reports Retry-After', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 3, key: 't' });
  const req = { ip: '10.0.0.1', path: '/x', socket: {} } as unknown as Request;
  let passed = 0;
  const next: NextFunction = () => {
    passed += 1;
  };
  for (let i = 0; i < 5; i++) {
    const res = fakeRes();
    limiter(req, res as unknown as Response, next);
    if (i === 4) {
      assert.equal(res.statusCode, 429);
      assert.ok(Number(res.headers['Retry-After']) > 0);
    }
  }
  assert.equal(passed, 3);

  // A different IP has its own budget
  const res = fakeRes();
  limiter({ ip: '10.0.0.2', path: '/x', socket: {} } as unknown as Request, res as unknown as Response, next);
  assert.equal(passed, 4);
});
