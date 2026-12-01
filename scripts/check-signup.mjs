import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const origin = new URL(process.argv[2] ?? 'http://localhost:8080').origin;
const username = `signup_${randomBytes(6).toString('hex')}`;
const credentials = { username, email: `${username}@g.com`, password: 'Password!!' };

async function post(action, body, overrides = {}) {
  const csrf = await fetch(`${origin}/api/csrf-token`);
  assert.equal(csrf.status, 200);
  const { csrfToken } = await csrf.json();
  const cookie = csrf.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('csrf='));
  assert.ok(csrfToken);
  return fetch(`${origin}/api/${action}`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json', ...overrides },
    body: JSON.stringify(body),
    redirect: 'error',
  });
}

async function expectError(body, overrides, status, message) {
  const response = await post('register', body, overrides);
  assert.equal(response.status, status);
  assert.match((await response.json()).error, message);
}

await expectError(credentials, { Origin: 'https://other.invalid' }, 403, /Forbidden/);
await expectError(credentials, { Cookie: '' }, 403, /CSRF validation failed/);
await expectError(credentials, { 'X-CSRF-Token': '0'.repeat(64) }, 403, /CSRF validation failed/);
await expectError({ ...credentials, password: 'Password!' }, {}, 400, /at least 10 characters/);
await expectError({ ...credentials, password: `é${'é'.repeat(35)}a` }, {}, 400, /72 UTF-8 bytes/);

for (const account of [
  credentials,
  { username: `${username}_utf8`, email: `${username}_utf8@g.com`, password: 'é'.repeat(36) },
]) {
  const signup = await post('register', account);
  assert.equal(signup.status, 201);
  assert.equal((await signup.json()).user.username, account.username);
  const login = await post('login', { username: account.username, password: account.password });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.username, account.username);
  assert.ok(login.headers.getSetCookie().some(cookie => cookie.startsWith('session=')));
}
console.log('Signup, login, 72-byte boundary, origin and CSRF checks passed.');
