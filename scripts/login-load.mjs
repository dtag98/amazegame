import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const [target, accountsFile, countArg = '100'] = process.argv.slice(2);
assert.ok(target && accountsFile, 'Usage: npm run login-load -- <origin> <accounts.json> [1-100]');
const base = new URL(target).origin;
const count = Number(countArg);
assert.ok(Number.isInteger(count) && count >= 1 && count <= 100, 'Concurrency must be between 1 and 100.');
const accounts = JSON.parse(await readFile(accountsFile, 'utf8'));
assert.ok(Array.isArray(accounts) && accounts.length >= count, 'Provide a separate account for every concurrent login.');
const users = accounts.slice(0, count);
assert.ok(users.every(user => typeof user?.username === 'string' && typeof user.password === 'string'));
assert.equal(new Set(users.map(user => user.username)).size, count, 'Usernames must be distinct.');

const run = randomBytes(8).toString('hex');
const log = (event, fields) => console.log(JSON.stringify({ event, run, ...fields }));
const request = (path, options) => fetch(base + path, {
  redirect: 'error', signal: AbortSignal.timeout(100_000), ...options,
});

async function sessionHeaders() {
  const response = await request('/api/csrf-token');
  assert.equal(response.status, 200, 'CSRF preflight failed.');
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  const { csrfToken } = await response.json();
  assert.ok(cookie?.startsWith('csrf=') && csrfToken, 'Missing CSRF token or cookie.');
  return { Origin: base, Cookie: cookie, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' };
}

async function login(user, headers, index) {
  const trace = `${run}-${index}`;
  const started = performance.now();
  let status;
  let id;
  let cookie;
  try {
    const response = await request('/api/login', {
      method: 'POST', headers: { ...headers, 'X-Login-Load-Id': trace },
      body: JSON.stringify({ username: user.username, password: user.password }),
    });
    status = response.status;
    if (status === 200) {
      const { user: loggedIn } = await response.json();
      if (loggedIn?.username === user.username) id = loggedIn.id;
      cookie = response.headers.getSetCookie().find(value => value.startsWith('session='))?.split(';')[0];
    } else {
      await response.body?.cancel();
    }
  } catch (error) {
    status = error.name;
  }
  const ms = Math.round(performance.now() - started);
  log('login.client', { trace, status, ms });
  return { trace, status, ms, id, cookie, username: user.username };
}

async function verify(result) {
  let verified = false;
  let status;
  if (result.cookie && result.id) {
    try {
      const response = await request('/api/me', { headers: { Cookie: result.cookie } });
      status = response.status;
      if (status === 200) {
        const { user } = await response.json();
        verified = user?.id === result.id && user.username === result.username;
      } else {
        await response.body?.cancel();
      }
    } catch (error) {
      status = error.name;
    }
  }
  log('login.session', { trace: result.trace, status, verified });
  return verified;
}

async function probe(path, signal = AbortSignal.timeout(5000)) {
  const started = performance.now();
  let status;
  try {
    const response = await request(path, { signal });
    status = response.status;
    await response.body?.cancel();
  } catch (error) {
    status = error.name;
  }
  log('login.health', { path, status, ms: Math.round(performance.now() - started) });
  return status;
}

log('login.run', { base, count, startedAt: new Date().toISOString() });
const baselineHealth = await Promise.all(['/health', '/api/health'].map(path => probe(path, AbortSignal.timeout(100_000))));
assert.deepEqual(baselineHealth, [200, 200], 'Game and auth must be healthy before the burst.');
const baseline = await login(users[0], await sessionHeaders(), 0);
assert.equal(baseline.status, 200, 'Baseline login failed.');
assert.ok(await verify(baseline), 'Baseline session failed.');

const headers = [];
for (let i = 0; i < count; i += 10) {
  headers.push(...await Promise.all(users.slice(i, i + 10).map(() => sessionHeaders())));
}

const paths = ['/health', '/api/health'];
let probes;
const timer = setInterval(() => {
  if (!probes) probes = Promise.all(paths.map(path => probe(path))).finally(() => { probes = undefined; });
}, 2000);
let results;
try {
  results = await Promise.all(users.map((user, i) => login(user, headers[i], i + 1)));
} finally {
  clearInterval(timer);
  await probes;
}

const successful = results.filter(result => result.status === 200);
let verified = 0;
for (let i = 0; i < successful.length; i += 10) {
  verified += (await Promise.all(successful.slice(i, i + 10).map(verify))).filter(Boolean).length;
}
const latencies = results.map(result => result.ms).sort((a, b) => a - b);
const statuses = {};
for (const { status } of results) statuses[status] = (statuses[status] ?? 0) + 1;
log('login.summary', {
  count, statuses, verified, p50Ms: latencies[Math.ceil(count * 0.5) - 1],
  p95Ms: latencies[Math.ceil(count * 0.95) - 1], maxMs: latencies.at(-1),
});
if (verified !== count) process.exitCode = 1;
