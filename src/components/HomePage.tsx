import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bug,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  FileSpreadsheet,
  Flag,
  Fuel,
  KeyRound,
  Layers,
  Lock,
  MessageSquareCode,
  QrCode,
  Radio,
  Repeat,
  Scale,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useDebouncedCallback, useSocketEvent } from '../lib/socket';
import { RaceCar } from './RaceCar';

interface PlatformOverview {
  rubric: { version: string; weights: Record<string, number> };
  counts: { challenges: number; active_sessions: number; organizations: number; completed_assessments: number };
  averages: null | {
    total_score: number;
    components: Record<string, number>;
    dimensions: Array<{ key: string; label: string; avg: number; max: number }>;
    robustness_pass_at_3: number;
  };
  min_sample: number;
  generated_at: string;
}

function usePlatformOverview(): PlatformOverview | null {
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const load = () => {
    fetch('/api/public/overview')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setOverview(d))
      .catch(() => {});
  };
  useEffect(load, []);
  const debouncedLoad = useDebouncedCallback(load, 800);
  useSocketEvent('platform:stats-changed', debouncedLoad);
  return overview;
}

// Presentation metadata only; point values come live from the active rubric version.
const RUBRIC_COMPONENTS = [
  { key: 'prompt_quality', name: 'Prompt Quality', color: 'bg-indigo-600 dark:bg-indigo-500', summary: '5 dimensions scored on every prompt turn' },
  { key: 'test_cases', name: 'Tests & 3× Replay', color: 'bg-emerald-600 dark:bg-emerald-500', summary: 'Public + hidden suite + pass@3 stability' },
  { key: 'debug_cases', name: 'Debug Challenge', color: 'bg-amber-500 dark:bg-amber-400', summary: 'Root-cause statement + fix tests + minimal diff' },
  { key: 'prompt_improvement', name: 'Prompt Improvement', color: 'bg-sky-600 dark:bg-sky-400', summary: 'Quality gain and test progression across turns' },
] as const;

const DEFAULT_WEIGHTS: Record<string, number> = { prompt_quality: 40, prompt_improvement: 10, test_cases: 30, debug_cases: 20 };

const DIMENSION_LABELS = [
  { key: 'goal_clarity', name: 'Goal Clarity' },
  { key: 'io_constraints', name: 'I/O & Constraints' },
  { key: 'edge_cases_examples', name: 'Edge Cases & Examples' },
  { key: 'context_relevance', name: 'Context & Conciseness' },
  { key: 'verification_criteria', name: 'Verification Criteria' },
];

const FLOW_STEPS = [
  { step: '01', title: 'Prompt the AI', line: 'State goals, constraints and edge cases in a 3-pane IDE with a live AI pair.' },
  { step: '02', title: 'Run sandbox tests', line: 'Execute against public examples and a hidden suite in isolated JS & Python sandboxes.' },
  { step: '03', title: 'Diagnose a bug', line: 'A seeded bug lands in your own passing code. Explain the root cause before fixing.' },
  { step: '04', title: 'Get the scorecard', line: 'Every point links to the exact prompt, diff or test run that earned it.' },
];

const FEATURES = [
  { icon: MessageSquareCode, tag: 'Scoring', title: 'Per-prompt grading', line: 'Each prompt is judged on clarity, constraints, edge cases, conciseness and verification.' },
  { icon: Code2, tag: 'Execution', title: 'Real test runs', line: 'Sandboxed JavaScript & Python with hidden tests and a 3× robustness replay.' },
  { icon: Bug, tag: 'Debugging', title: 'Root-cause gate', line: 'Fix controls unlock only after a one-line diagnosis of the injected bug.' },
  { icon: Flag, tag: 'New', title: 'Race Replay', line: 'Watch a whole cohort race from first prompt to submission, with a ghost of the best run.' },
  { icon: Fuel, tag: 'New', title: 'Token Grand Prix', line: 'Candidates drive, tokens are fuel. Sharp prompts gain ground, waste slows you down.' },
  { icon: ShieldCheck, tag: 'New', title: 'AI guardrails', line: 'Blocks test & solution exfiltration, jailbreaks and unsafe code; redacts secrets.' },
];

const SAFEGUARDS = [
  { icon: Scale, title: 'Median-of-3 judging', line: 'Three independent rubric runs per prompt; disagreement is flagged, not hidden.' },
  { icon: Layers, title: 'Unique seeded bugs', line: 'Mutations target each candidate’s own passing code, so answers cannot be shared.' },
  { icon: Lock, title: 'Guarded assistant', line: 'Hidden tests, reference solutions and grading can’t be extracted from the AI.' },
  { icon: Repeat, title: 'Robustness replay', line: 'Final prompts are replayed 3× to separate reliable engineering from lucky runs.' },
];

const DRIVE_WORKFLOW = [
  { icon: Users, label: 'Upload a roster from Excel or CSV' },
  { icon: QrCode, label: 'Randomised challenges, unique QR & access codes' },
  { icon: Radio, label: 'Email + SMS invites with live delivery tracking' },
  { icon: ClipboardCheck, label: 'Watch candidates start, test and submit in real time' },
  { icon: FileSpreadsheet, label: 'Export the full cohort report to Excel' },
];

/** Looping illustration of the Race Replay view (not real candidate data). */
function HeroRacePreview() {
  const lanes = [
    { color: '#2563eb', label: 'Submit: 8/8 tests', speed: 9.5, delay: 0 },
    { color: '#0d9488', label: 'Fix run: 8/8 tests', speed: 11, delay: 0.6 },
    { color: '#ca8a04', label: 'Run: 6/8 tests', speed: 13, delay: 1.2 },
    { color: '#dc2626', label: 'Slowed: weak prompt', speed: 16, delay: 0.3 },
  ];
  return (
    <div className="relative rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl shadow-indigo-500/5 overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-2.5">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">Race Replay</span>
        <span className="text-[10.5px] text-slate-400">Illustration</span>
      </div>
      <div className="px-4 py-3 space-y-3">
        <div className="relative h-3 text-[10px] text-slate-400">
          <span className="absolute left-[75%] -translate-x-1/2">Tests pass</span>
          <span className="absolute right-0">Finish</span>
        </div>
        {lanes.map((lane, i) => (
          <div key={lane.color} className="flex items-center gap-3">
            <span className="font-mono text-[10px] text-slate-400 w-5">P{i + 1}</span>
            <span className="h-4 w-1 rounded-full" style={{ background: lane.color }} />
            <div className="relative h-9 flex-1">
              <div className="absolute inset-y-0 left-[75%] border-l border-dashed border-slate-300 dark:border-slate-700" />
              <div
                className="absolute inset-y-0 right-0 w-1.5 opacity-70"
                style={{ background: 'repeating-conic-gradient(#0f172a 0 25%, #fff 0 50%) 0 0 / 6px 6px' }}
              />
              <div className="absolute left-0 right-1.5 top-[24px] h-px bg-slate-200 dark:bg-slate-800" />
              <div
                className="pp-race-car absolute top-0 flex flex-col items-end"
                style={{ animationDuration: `${lane.speed}s`, animationDelay: `${lane.delay}s` }}
              >
                <span className="whitespace-nowrap text-[9.5px] text-slate-500 dark:text-slate-400">{lane.label}</span>
                <RaceCar color={lane.color} width={34} />
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-3 border-t border-slate-200 dark:border-slate-800 text-center text-[10.5px] text-slate-500 dark:text-slate-400">
        <div className="py-2">Prompts → speed</div>
        <div className="py-2 border-x border-slate-200 dark:border-slate-800">Tests → distance</div>
        <div className="py-2">Tokens → fuel</div>
      </div>
    </div>
  );
}

export function HomePage() {
  const { setPublicView } = useAppStore();
  const overview = usePlatformOverview();
  const weights = overview?.rubric.weights ?? DEFAULT_WEIGHTS;
  const totalPoints = Object.values(weights).reduce((a, b) => a + b, 0) || 100;
  const rubricRows = RUBRIC_COMPONENTS.map((c) => ({ ...c, points: weights[c.key] ?? 0 }));
  const pqWeight = weights.prompt_quality ?? 40;
  const dims = DIMENSION_LABELS.map((d) => {
    const live = overview?.averages?.dimensions.find((x) => x.key === d.key);
    return { ...d, max: live?.max ?? pqWeight / DIMENSION_LABELS.length, avg: live?.avg ?? null };
  });
  const dimsTotal = overview?.averages ? Math.round(dims.reduce((s, d) => s + (d.avg ?? 0), 0) * 10) / 10 : null;
  const completed = overview?.counts.completed_assessments ?? null;

  const heroStats = [
    { value: `${totalPoints}`, label: 'point explainable rubric' },
    { value: completed === null ? '—' : completed.toLocaleString(), label: 'assessments scored' },
    { value: overview ? overview.counts.active_sessions.toLocaleString() : '—', label: 'in progress now' },
    { value: overview ? overview.counts.challenges.toLocaleString() : '—', label: 'validated challenges' },
  ];

  return (
    <div className="bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <style>{`
        @keyframes pp-race { 0% { left: 6%; } 70% { left: 100%; } 100% { left: 100%; } }
        .pp-race-car { transform: translateX(-100%); animation: pp-race linear infinite; }
        @media (prefers-reduced-motion: reduce) { .pp-race-car { animation: none; left: 70%; } }
      `}</style>

      {/* ============ HERO ============ */}
      <section className="relative overflow-hidden border-b border-slate-200 dark:border-slate-800">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_20%_0%,rgba(79,70,229,0.10),transparent),radial-gradient(40%_40%_at_90%_20%,rgba(239,68,68,0.06),transparent)] dark:bg-[radial-gradient(60%_50%_at_20%_0%,rgba(99,102,241,0.18),transparent),radial-gradient(40%_40%_at_90%_20%,rgba(239,68,68,0.10),transparent)]"
        />
        <div className="relative mx-auto max-w-6xl px-6 py-16 sm:py-24 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/40 px-3 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
              <Sparkles className="h-3.5 w-3.5" /> AI-assisted coding assessment
            </div>
            <h1 className="mt-5 font-display text-4xl sm:text-5xl lg:text-[3.4rem] font-bold tracking-tight leading-[1.05]">
              Score the collaboration,
              <br />
              <span className="text-indigo-600 dark:text-indigo-400">not just the code.</span>
            </h1>
            <p className="mt-5 text-base sm:text-lg text-slate-600 dark:text-slate-400 max-w-xl leading-relaxed">
              PromptProof measures how engineers prompt, test and debug with an AI pair, then backs every point with
              evidence your hiring team can click through.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setPublicView('signup')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-white px-5 py-3 text-sm font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors"
              >
                Get started free <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setPublicView('login')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/70 px-5 py-3 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => setPublicView('access-code')}
                className="inline-flex items-center gap-1.5 px-2 py-3 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400"
              >
                <KeyRound className="h-4 w-4" /> I have an access code
              </button>
            </div>

            <dl className="mt-10 grid grid-cols-2 sm:grid-cols-4 gap-6 border-t border-slate-200 dark:border-slate-800 pt-6">
              {heroStats.map((s) => (
                <div key={s.label}>
                  <dt className="sr-only">{s.label}</dt>
                  <dd className="font-mono text-2xl font-bold tabular-nums">{s.value}</dd>
                  <div className="mt-0.5 text-[11px] leading-tight text-slate-500 dark:text-slate-400">{s.label}</div>
                </div>
              ))}
            </dl>
          </div>

          <div className="lg:col-span-6">
            <HeroRacePreview />
          </div>
        </div>
      </section>

      {/* ============ HOW IT WORKS ============ */}
      <section id="how-it-works" className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30">
        <div className="mx-auto max-w-6xl px-6 py-20 space-y-10">
          <div className="max-w-2xl">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">How it works</div>
            <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight">One workspace. Four clear stages.</h2>
          </div>
          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {FLOW_STEPS.map((item) => (
              <li key={item.step} className="relative rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <div className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400">{item.step}</div>
                <h3 className="mt-2 text-sm font-semibold">{item.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">{item.line}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ============ FEATURES ============ */}
      <section className="border-b border-slate-200 dark:border-slate-800">
        <div className="mx-auto max-w-6xl px-6 py-20 space-y-10">
          <div className="max-w-2xl">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">Platform</div>
            <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight">Everything you need to hire for the AI era.</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              const isNew = f.tag === 'New';
              return (
                <div key={f.title} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
                  <div className="flex items-center justify-between">
                    <span
                      className={`h-9 w-9 rounded-lg flex items-center justify-center ${
                        isNew ? 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-400'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                        isNew ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {f.tag}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold">{f.title}</h3>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">{f.line}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ============ SCORING MODEL (live) ============ */}
      <section className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30">
        <div className="mx-auto max-w-6xl px-6 py-20 space-y-10">
          <div className="max-w-2xl">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">Scoring model</div>
            <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight">Transparent math. No black-box scores.</h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Every session is graded out of {totalPoints} points. Token efficiency is tracked separately, so thorough
              prompting is never penalised.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
                  <span>Total assessment score</span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {totalPoints} pts{overview ? ` · rubric ${overview.rubric.version}` : ''}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-slate-200 dark:bg-slate-800">
                  {rubricRows.map((item) => (
                    <div key={item.name} style={{ width: `${(item.points / totalPoints) * 100}%` }} className={item.color} title={`${item.name}: ${item.points} pts`} />
                  ))}
                </div>
              </div>
              <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
                {rubricRows.map((item) => (
                  <div key={item.name} className="py-3.5 first:pt-0 last:pb-0 flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <span aria-hidden="true" className={`mt-1.5 h-2.5 w-2.5 rounded-sm shrink-0 ${item.color}`} />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold">{item.name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{item.summary}</div>
                      </div>
                    </div>
                    <span className="font-mono text-sm font-bold tabular-nums shrink-0">
                      {overview?.averages ? (
                        <span className="mr-2 text-xs font-normal text-slate-500">avg {overview.averages.components[item.key] ?? 0} /</span>
                      ) : null}
                      {item.points} pts
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3.5">
                <div>
                  <div className="text-xs font-semibold">Per-prompt rubric</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {overview?.averages ? `Live platform average · ${completed} scored` : 'Deterministic checks + 3-run median judge'}
                  </div>
                </div>
                <span className="font-mono text-sm font-bold tabular-nums text-indigo-600 dark:text-indigo-400">
                  {dimsTotal === null ? `— / ${pqWeight}` : `${dimsTotal} / ${pqWeight}`}
                </span>
              </div>
              <div className="space-y-3.5">
                {dims.map((dim) => (
                  <div key={dim.key} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300">{dim.name}</span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {dim.avg === null ? '—' : dim.avg} / {dim.max}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-indigo-600 dark:bg-indigo-400 transition-[width] duration-700"
                        style={{ width: `${dim.avg === null ? 0 : (dim.avg / dim.max) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              {overview && !overview.averages && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Platform averages appear once {overview.min_sample} assessments are scored
                  {completed !== null ? ` (${completed} so far)` : ''}.
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ============ FAIRNESS & SAFETY ============ */}
      <section className="border-b border-slate-200 dark:border-slate-800">
        <div className="mx-auto max-w-6xl px-6 py-20 space-y-10">
          <div className="max-w-2xl">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">Fair & safe</div>
            <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight">Designed to keep AI assessments honest.</h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {SAFEGUARDS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                  <Icon className="h-5 w-5 text-slate-700 dark:text-slate-300" />
                  <h3 className="text-sm font-semibold">{item.title}</h3>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">{item.line}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ============ FOR HIRING TEAMS ============ */}
      <section className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30">
        <div className="mx-auto max-w-6xl px-6 py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5 space-y-5">
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-indigo-600 dark:text-indigo-400">For hiring teams</div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">Run a placement drive in minutes.</h2>
            <ul className="space-y-3">
              {DRIVE_WORKFLOW.map((step) => {
                const Icon = step.icon;
                return (
                  <li key={step.label} className="flex items-center gap-3 text-sm text-slate-700 dark:text-slate-300">
                    <span className="h-8 w-8 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex items-center justify-center shrink-0 text-indigo-600 dark:text-indigo-400">
                      <Icon className="h-4 w-4" />
                    </span>
                    {step.label}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="text-xs font-semibold">Live platform snapshot</div>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
                Anonymised · updates live
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {[
                ['Assessments scored', overview ? overview.counts.completed_assessments.toLocaleString() : '—'],
                ['In progress now', overview ? overview.counts.active_sessions.toLocaleString() : '—'],
                ['Hiring teams', overview ? overview.counts.organizations.toLocaleString() : '—'],
                ['Average score', overview?.averages ? `${overview.averages.total_score} / ${totalPoints}` : '—'],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border border-slate-100 dark:border-slate-800 px-3 py-2.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
                  <div className="mt-0.5 font-mono text-base font-semibold tabular-nums">{value}</div>
                </div>
              ))}
            </div>
            <div className="flex items-start gap-2 rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-xs text-slate-600 dark:text-slate-400">
              <CheckCircle2 className="h-4 w-4 mt-0.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              Each organisation sees only its own candidates. Efficiency, integrity signals and session replays stay private to
              evaluators.
            </div>
          </div>
        </div>
      </section>

      {/* ============ CTA ============ */}
      <section>
        <div className="mx-auto max-w-6xl px-6 py-16">
          <div className="rounded-2xl bg-slate-900 dark:bg-slate-900 border border-slate-800 px-8 py-10 flex flex-col md:flex-row md:items-center justify-between gap-6 text-white">
            <div>
              <h2 className="font-display text-2xl font-bold">Ready to see how your candidates really work with AI?</h2>
              <p className="mt-1.5 text-sm text-slate-400">Create an organisation, upload a roster and send your first invites today.</p>
            </div>
            <div className="flex flex-wrap gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setPublicView('signup')}
                className="rounded-lg bg-white px-5 py-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-200"
              >
                Create account
              </button>
              <button
                type="button"
                onClick={() => setPublicView('login')}
                className="rounded-lg border border-slate-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Sign in
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ============ FOOTER ============ */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
        <div className="mx-auto max-w-6xl px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <span className="font-display font-bold text-slate-900 dark:text-white">PromptProof</span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span>AI-assisted coding assessment</span>
          </div>
          <div className="flex items-center gap-5">
            <button type="button" onClick={() => setPublicView('login')} className="hover:text-slate-900 dark:hover:text-white">Sign in</button>
            <button type="button" onClick={() => setPublicView('signup')} className="hover:text-slate-900 dark:hover:text-white">Sign up</button>
            <button type="button" onClick={() => setPublicView('access-code')} className="hover:text-slate-900 dark:hover:text-white">Access code</button>
          </div>
        </div>
      </footer>
    </div>
  );
}
