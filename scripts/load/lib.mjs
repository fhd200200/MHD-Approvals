// Helpers for the load tests: API calls, timing and a fixed-concurrency runner.
// Run against a test server only: the scenarios create users, collections and data.

export const BASE = process.env.LOAD_URL ?? "http://127.0.0.1:13000";
export const ADMIN = {
  account: process.env.LOAD_ADMIN ?? "admin@nocobase.com",
  password: process.env.LOAD_ADMIN_PASSWORD ?? "admin123",
};
export const PASSWORD = "Load1234!";

/** Calls an action; returns `{ ok, status, data, meta, error, ms }` (never throws on HTTP errors). */
export async function call(token, action, body = {}) {
  const started = performance.now();
  const res = await fetch(`${BASE}/api/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Authenticator": "basic",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  const ms = performance.now() - started;
  return {
    ok: res.ok,
    status: res.status,
    data: json.data,
    meta: json.meta,
    error: json.errors?.[0],
    ms,
  };
}

/** Like `call`, but throws when the call fails (for setup steps). */
export async function must(token, action, body = {}) {
  const r = await call(token, action, body);
  if (!r.ok) throw new Error(`${action}: ${r.status} ${JSON.stringify(r.error)}`);
  return r.data;
}

export async function signIn(account, password = PASSWORD) {
  return (await must(null, "auth:signIn", { account, password })).token;
}

/**
 * Runs `total` tasks with at most `concurrency` in flight. Each task returns a call
 * result; returns the timing summary.
 */
export async function run(label, total, concurrency, task) {
  const results = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, total) }, async () => {
      while (next < total) {
        const i = next++;
        try {
          results.push(await task(i));
        } catch (error) {
          results.push({ ok: false, status: 0, error: { message: String(error) }, ms: 0 });
        }
      }
    }),
  );
  return summary(label, results, performance.now() - started, concurrency);
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summary(label, results, wallMs, concurrency = 1) {
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const failed = results.filter((r) => !r.ok);
  const codes = {};
  for (const r of failed) {
    const key = r.error?.code ?? String(r.status);
    codes[key] = (codes[key] ?? 0) + 1;
  }
  return {
    label,
    requests: results.length,
    concurrency,
    failed: failed.length,
    errors: codes,
    perSecond: Math.round((results.length / wallMs) * 1000 * 10) / 10,
    p50: Math.round(percentile(times, 50)),
    p95: Math.round(percentile(times, 95)),
    max: Math.round(times.at(-1) ?? 0),
  };
}

export function print(s) {
  const errors = Object.keys(s.errors).length ? ` errors=${JSON.stringify(s.errors)}` : "";
  console.log(
    `${s.label.padEnd(48)} n=${String(s.requests).padStart(5)} c=${String(s.concurrency).padStart(3)} ` +
      `ok=${String(s.requests - s.failed).padStart(5)} rps=${String(s.perSecond).padStart(6)} ` +
      `p50=${String(s.p50).padStart(5)}ms p95=${String(s.p95).padStart(5)}ms max=${String(s.max).padStart(5)}ms${errors}`,
  );
}

/**
 * Results of calls sent in pairs at once (`[a1, a2, b1, b2, …]`): each pair must have
 * exactly one success, and the other call must fail with `code`. Prints the outcome and
 * sets a failing exit code on any other result.
 */
export function checkPairs(results, code) {
  let good = 0;
  for (let i = 0; i < results.length; i += 2) {
    const pair = [results[i], results[i + 1]];
    const passed = pair.filter((r) => r.ok);
    const lost = pair.find((r) => !r.ok);
    if (passed.length === 1 && lost?.error?.code === code) {
      good++;
      continue;
    }
    process.exitCode = 1;
    console.log(
      `  !! pair ${i / 2 + 1}: ${passed.length} passed, the other: ${lost ? (lost.error?.code ?? lost.status) : "none"}`,
    );
  }
  console.log(`  -> ${good} of ${results.length / 2} pairs: one passed, one ${code}`);
}
