import assert from 'node:assert/strict';
import { test } from 'node:test';

const origin = new URL(process.argv[2]);
assert.equal(origin.protocol, 'https:', 'Pass the public HTTPS origin as the argument.');
assert.equal(origin.href, `${origin.origin}/`, 'Pass an origin without a path or credentials.');
assert.equal(origin.port, '', 'HTTPS must use port 443.');

for (const path of ['/', '/health', '/redirect-check/nested%20path?probe=a%2Fb&probe=2']) {
  test(`Port 80 redirects ${path} to the same URL on port 443`, async () => {
    const expected = new URL(path, origin);
    const source = new URL(expected);
    source.protocol = 'http:';

    const response = await fetch(source, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    await response.body?.cancel();

    assert.ok([301, 302, 303, 307, 308].includes(response.status), `Expected a redirect, got ${response.status}.`);
    assert.equal(response.headers.get('location'), expected.href);
  });
}

test('HTTPS serves the health endpoint on port 443 without another redirect', async () => {
  const response = await fetch(new URL('/health', origin), {
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });
  await response.body?.cancel();
  assert.equal(response.status, 200);
});
