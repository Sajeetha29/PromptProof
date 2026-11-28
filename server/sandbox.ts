import { spawn } from 'node:child_process';
import type { SupportedLanguage, TestCase, TestResultItem } from '../src/lib/types';

export interface SandboxExecutionSummary {
  public_passed: number;
  public_total: number;
  hidden_passed: number;
  hidden_total: number;
  results: TestResultItem[];
  console_output: string;
}

// Extract entry function name from JS signature like "function isValid(s)" or "function mergeIntervals(intervals)"
export function extractEntryName(signature: string): string {
  const mJs = signature.match(/(?:function|class)\s+([a-zA-Z0-9_]+)/);
  if (mJs) return mJs[1];
  const mPy = signature.match(/(?:def|class)\s+([a-zA-Z0-9_]+)/);
  if (mPy) return mPy[1];
  return 'solve';
}

// Isolated Node.js VM harness executed in a separate child process with empty env and strict timeout
const JS_RUNNER_SCRIPT = `
const vm = require('node:vm');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(raw);
    const { code, entryName, tests } = payload;
    const logs = [];

    const sandbox = {
      console: {
        log: (...args) => logs.push(args.map((a) => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ')),
        error: (...args) => logs.push('ERR: ' + args.map((a) => String(a)).join(' ')),
        warn: (...args) => logs.push('WARN: ' + args.map((a) => String(a)).join(' ')),
      },
      Math, JSON, Array, Object, Map, Set, Number, String, Boolean, RegExp, Date, Error, TypeError, RangeError, parseInt, parseFloat, isNaN, isFinite, Infinity, NaN, undefined,
    };

    const context = vm.createContext(sandbox);
    const wrappedCode = code + '\\n;globalThis.__ENTRY__ = typeof ' + entryName + ' !== "undefined" ? ' + entryName + ' : null;';
    try {
      vm.runInContext(wrappedCode, context, { timeout: 1200 });
    } catch (compileErr) {
      const errMsg = compileErr && compileErr.message ? compileErr.message : String(compileErr);
      const failedResults = tests.map((t) => ({
        test_id: t.id,
        name: t.name,
        category: t.category,
        is_hidden: Boolean(t.is_hidden),
        passed: false,
        runtime_ms: 0,
        input: t.input,
        expected: t.expected_output,
        actual: 'Compile/Syntax Error',
        error: errMsg,
      }));
      process.stdout.write(JSON.stringify({ results: failedResults, console_output: 'Syntax/Load Error: ' + errMsg }));
      return;
    }

    const fn = context.__ENTRY__;
    if (typeof fn !== 'function') {
      const msg = 'Expected function or class "' + entryName + '" to be defined.';
      const failedResults = tests.map((t) => ({
        test_id: t.id,
        name: t.name,
        category: t.category,
        is_hidden: Boolean(t.is_hidden),
        passed: false,
        runtime_ms: 0,
        input: t.input,
        expected: t.expected_output,
        actual: 'undefined',
        error: msg,
      }));
      process.stdout.write(JSON.stringify({ results: failedResults, console_output: msg }));
      return;
    }

    const results = [];
    for (const t of tests) {
      const start = Date.now();
      try {
        const args = JSON.parse(t.input);
        const expectedVal = JSON.parse(t.expected_output);
        context.__ARGS__ = args;
        const actualVal = vm.runInContext('globalThis.__ENTRY__(...globalThis.__ARGS__)', context, { timeout: 600 });
        const passed = JSON.stringify(actualVal) === JSON.stringify(expectedVal);
        results.push({
          test_id: t.id,
          name: t.name,
          category: t.category,
          is_hidden: Boolean(t.is_hidden),
          passed,
          runtime_ms: Math.max(1, Date.now() - start),
          input: t.input,
          expected: t.expected_output,
          actual: JSON.stringify(actualVal),
          error: passed ? undefined : 'Expected ' + JSON.stringify(expectedVal) + ', got ' + JSON.stringify(actualVal),
        });
      } catch (runErr) {
        const msg = runErr && runErr.message ? runErr.message : String(runErr);
        results.push({
          test_id: t.id,
          name: t.name,
          category: t.category,
          is_hidden: Boolean(t.is_hidden),
          passed: false,
          runtime_ms: Math.max(1, Date.now() - start),
          input: t.input,
          expected: t.expected_output,
          actual: 'Runtime Error',
          error: msg,
        });
      }
    }

    process.stdout.write(JSON.stringify({ results, console_output: logs.join('\\n') }));
  } catch (fatal) {
    process.stdout.write(JSON.stringify({ results: [], console_output: String(fatal) }));
  }
});
`;

// Isolated Python 3 harness using python3 -I with restricted builtins & stdin JSON payload
const PY_RUNNER_SCRIPT = `
import json, sys, time, io, contextlib

raw = sys.stdin.read()
payload = json.loads(raw)
code = payload["code"]
entry_name = payload["entryName"]
tests = payload["tests"]

safe_builtins = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "filter": filter, "float": float, "int": int,
    "isinstance": isinstance, "len": len, "list": list, "map": map,
    "max": max, "min": min, "print": print, "range": range, "reversed": reversed,
    "round": round, "set": set, "sorted": sorted, "str": str, "sum": sum,
    "tuple": tuple, "zip": zip, "Exception": Exception, "ValueError": ValueError,
    "KeyError": KeyError, "IndexError": IndexError, "TypeError": TypeError,
    "__build_class__": __build_class__, "__name__": "__main__",
    "__import__": lambda name, *args, **kwargs: __import__(name, *args, **kwargs) if name in ("collections", "math", "heapq", "bisect", "itertools", "functools", "typing", "re") else (_ for _ in ()).throw(ImportError("Restricted module: " + name))
}

ns = {"__builtins__": safe_builtins}
stdout_buf = io.StringIO()

try:
    with contextlib.redirect_stdout(stdout_buf):
        exec(compile(code, "<candidate>", "exec"), ns, ns)
except Exception as e:
    err_msg = f"{type(e).__name__}: {e}"
    res = [{
        "test_id": t["id"], "name": t["name"], "category": t["category"],
        "is_hidden": bool(t["is_hidden"]), "passed": False, "runtime_ms": 0,
        "input": t["input"], "expected": t["expected_output"],
        "actual": "Syntax/Load Error", "error": err_msg
    } for t in tests]
    print(json.dumps({"results": res, "console_output": err_msg}))
    sys.exit(0)

fn = ns.get(entry_name)
if not callable(fn):
    msg = f'Expected function "{entry_name}" to be defined.'
    res = [{
        "test_id": t["id"], "name": t["name"], "category": t["category"],
        "is_hidden": bool(t["is_hidden"]), "passed": False, "runtime_ms": 0,
        "input": t["input"], "expected": t["expected_output"],
        "actual": "undefined", "error": msg
    } for t in tests]
    print(json.dumps({"results": res, "console_output": msg}))
    sys.exit(0)

results = []
for t in tests:
    start = time.time()
    try:
        args = json.loads(t["input"])
        expected = json.loads(t["expected_output"])
        with contextlib.redirect_stdout(stdout_buf):
            actual = fn(*args)
        passed = actual == expected
        results.push_item = {
            "test_id": t["id"], "name": t["name"], "category": t["category"],
            "is_hidden": bool(t["is_hidden"]), "passed": passed,
            "runtime_ms": max(1, int((time.time() - start) * 1000)),
            "input": t["input"], "expected": t["expected_output"],
            "actual": json.dumps(actual),
            "error": None if passed else f"Expected {json.dumps(expected)}, got {json.dumps(actual)}"
        }
        results.append(results.push_item)
    except Exception as e:
        results.append({
            "test_id": t["id"], "name": t["name"], "category": t["category"],
            "is_hidden": bool(t["is_hidden"]), "passed": False,
            "runtime_ms": max(1, int((time.time() - start) * 1000)),
            "input": t["input"], "expected": t["expected_output"],
            "actual": "Runtime Error", "error": f"{type(e).__name__}: {e}"
        })

print(json.dumps({"results": results, "console_output": stdout_buf.getvalue()}))
`;

function spawnSandboxed(
  command: string,
  args: string[],
  stdinPayload: string,
  timeoutMs = 2800
): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: {},
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stdout: '', stderr: err.message, timedOut: false });
    });

    child.stdin.write(stdinPayload);
    child.stdin.end();
  });
}

// Strip sensitive hidden test details before sending to browser clients (Limitation 8)
export function sanitizeResultsForClient(results: TestResultItem[]): TestResultItem[] {
  return results.map((r) => {
    if (r.is_hidden) {
      return {
        test_id: r.test_id,
        name: r.name,
        category: r.category,
        is_hidden: true,
        passed: r.passed,
        runtime_ms: r.runtime_ms,
      };
    }
    return r;
  });
}

export async function executeInSandbox(params: {
  language: SupportedLanguage;
  code: string;
  signature: string;
  testCases: TestCase[];
  redactHidden?: boolean;
}): Promise<SandboxExecutionSummary> {
  const entryName = extractEntryName(params.signature);
  const payload = JSON.stringify({
    code: params.code,
    entryName,
    tests: params.testCases,
  });

  const cmd = params.language === 'python' ? 'python3' : process.execPath;
  const args =
    params.language === 'python'
      ? ['-I', '-c', PY_RUNNER_SCRIPT]
      : ['--max-old-space-size=128', '-e', JS_RUNNER_SCRIPT];

  const { stdout, stderr, timedOut } = await spawnSandboxed(cmd, args, payload, 2800);

  let rawResults: TestResultItem[] = [];
  let consoleOutput = '';

  if (timedOut) {
    consoleOutput = 'Execution timed out (>2800ms). Possible infinite loop or excessive complexity.';
    rawResults = params.testCases.map((t) => ({
      test_id: t.id,
      name: t.name,
      category: t.category,
      is_hidden: Boolean(t.is_hidden),
      passed: false,
      runtime_ms: 2800,
      input: t.input,
      expected: t.expected_output,
      actual: 'Timeout',
      error: 'Time Limit Exceeded (2800ms)',
    }));
  } else {
    try {
      const parsed = JSON.parse(stdout.trim());
      rawResults = Array.isArray(parsed.results) ? parsed.results : [];
      consoleOutput = String(parsed.console_output || '');
    } catch {
      consoleOutput = stderr || stdout || 'Sandbox execution failed to return structured output.';
      rawResults = params.testCases.map((t) => ({
        test_id: t.id,
        name: t.name,
        category: t.category,
        is_hidden: Boolean(t.is_hidden),
        passed: false,
        runtime_ms: 0,
        input: t.input,
        expected: t.expected_output,
        actual: 'Execution Error',
        error: consoleOutput.slice(0, 240),
      }));
    }
  }

  const publicResults = rawResults.filter((r) => !r.is_hidden);
  const hiddenResults = rawResults.filter((r) => r.is_hidden);
  const finalResults = params.redactHidden !== false ? sanitizeResultsForClient(rawResults) : rawResults;

  return {
    public_passed: publicResults.filter((r) => r.passed).length,
    public_total: publicResults.length,
    hidden_passed: hiddenResults.filter((r) => r.passed).length,
    hidden_total: hiddenResults.length,
    results: finalResults,
    console_output: consoleOutput,
  };
}
