# CSE312 Multiplayer 3D Web Game

A small, modular multiplayer browser game starter. The browser client uses Vite, JavaScript, and Three.js. Docker Compose runs Nginx, an Express authentication service, an Express/Colyseus game service, and PostgreSQL.

## Run locally

1. Install Docker Desktop with Compose.
2. Copy `.env.example` to `.env` and set strong, unique database passwords (`POSTGRES_PASSWORD` and `APP_DB_PASSWORD`). Keep `.env` and generated signing keys private.
3. Run `docker compose up --build` from this directory.
4. Open `http://localhost:8080`. Sign in, select **Connect to Game**, then join or create a lobby. The host starts the game for everyone in that lobby. Nginx routes `/api/` to authentication and `/colyseus/` WebSocket traffic to the game server. The Vite build is served by the game server. Set `PUBLIC_ORIGIN` to the exact browser origin including the port.

Lobbies live in the game server's memory and disappear when empty. Multiplayer supports text chat, proximity voice, and a shared mimic. Press **V** or use the mic button to toggle live voice and mimic recording. Nearby players can hear you, and the mimic can react to speech or replay short clips. The game keeps clips temporarily in match memory and removes yours when you turn off your mic or leave. Players and the mimic can block each other in corridors.

Caught players and anyone joining an **In Progress** lobby spectate survivors in first person and can voice chat anywhere in the room with other spectators. Your mic toggle carries through capture and respawn. Text chat is available in the waiting lobby and to spectators. Completed mimic clips can still play after their speaker is caught, until expiry or the next round. When everyone is caught, the camera freezes. The default restart is automatic after ten seconds, and the host can select manual restarts before starting. The next round respawns all connected players in spread-out spots.

Set `DEV_ACCOUNT_IDS` on the game service to a comma-separated list of account IDs from the `accounts` table. Those accounts can create lobbies labeled **Dev**. Anyone can join, and an authorized host can open the minimap, use the mimic controls, and press **B** to force a replay of the latest saved clip. Leave the list empty to disable dev lobby creation.

The first authentication service startup generates an RSA key pair in the Compose `jwt-keys` volume. The game server waits for the auth health check and verifies tokens using only the public key. HSTS is disabled for local HTTP and enabled when `COOKIE_SECURE=true`.

## Deploy to Render

If registration returns `403 Forbidden`, check the public game service's `PUBLIC_ORIGIN` in Render. It must match the browser's exact origin. For a service at `https://amazegame-1.onrender.com/`, set it to `https://amazegame-1.onrender.com`. The game service falls back to Render's `RENDER_EXTERNAL_URL` when `PUBLIC_ORIGIN` is unset. If the auth service enforces its own origin check, set its `PUBLIC_ORIGIN` to the same value.

Run `node scripts/check-signup.mjs http://localhost:8080` against a test deployment to check signup, login, the password length limits, and origin and CSRF rejection. This creates two disposable test accounts.

The deployed game is at [amazegame.onrender.com](https://amazegame.onrender.com/). Render redirects public HTTP requests on port 80 to HTTPS on port 443, preserving the original path and query string. Docker Compose serves local development over HTTP on port 8080.

Run the live redirect checks from the repository root with Node.js 20 or later:

```sh
node scripts/check-https-redirect.mjs https://amazegame.onrender.com
```

Use the Blueprint in `render.yaml` from Render's **New + > Blueprint** flow. It creates the private auth service, the public game service (which proxies `/api/*` to auth), a PostgreSQL database, and a generated shared JWT secret. The deployment uses the same game URL for the browser origin and secure cookies; no values from `.env` need to be copied to Render. The Compose deployment continues to use its local RSA key volume.

The Blueprint uses paid plans for the private auth service and persistent database. The game service uses Render's free plan and can spin down while idle; choose a paid web plan in `render.yaml` if you need it continuously available for WebSocket sessions. Keep `.env` local and do not commit it.

For a free trial with separate containers, create both auth and game as **public Free Web Services** instead of creating a private auth service. Configure `AUTH_SERVICE_URL` on the game service to the auth service's public HTTPS URL, and set the same `JWT_SECRET` on both services. Set auth's `PUBLIC_ORIGIN` to the game service URL and leave `TRUST_PROXY_ORIGIN` unset so auth continues enforcing the browser origin. A free Render Postgres database can be used for a short demo, but it expires after 30 days. Free web services can spin down while idle, and the auth service's first request after spin-down may be slow.

## Login load test findings

### Reproduce and trace a 100-player login burst

Use Node.js 20+ and an isolated local or staging deployment. Provision 100 distinct test accounts and put their credentials in a private JSON file outside the repository, as an array of objects with `username` and `password`. Set `LOGIN_LOAD_DIAGNOSTICS=true` in the local Compose `.env` file or in both Render service environments, then recreate or redeploy those services to enable server-side traces.

```sh
npm run login-load -- http://localhost:8080 /path/to/test-accounts.json
```

Pass the staging HTTPS origin to test Render. The optional third argument sets the concurrency from 1 to 100. The script checks both health endpoints and one login before the burst, then runs the logins together, samples health while they run, and verifies returned sessions. It prints request IDs, HTTP outcomes, and p50/p95 latency and exits nonzero if any session fails verification. The script does not create accounts.

Filter service logs by the run ID in `login.run`. Auth logs break down database and connection-pool time, password verification, and JWT signing. The public game proxy logs when it receives upstream headers or loses the connection. The default local Nginx route sends login directly to auth, so use the Nginx error log for proxy failures in Compose. Slow auth probes with healthy game probes and long password times point to auth saturation. Slow database and pool times point to the lookup path and should be compared with Postgres and auth CPU metrics. A client gateway error with no matching auth start points to a failure before the auth handler, or to a request it could not start processing before the deadline. Disable diagnostic logging after the run.

### Login overload handling

The auth service reserves one login attempt per username while it waits or runs. Overlapping attempts receive `429` with `Retry-After`. After three incorrect attempts, the cooldown grows from one second to at most 30 seconds. Each auth process runs up to two password jobs at once, with separate queues for login and registration. Each queue holds up to 60 jobs, and a full queue or a wait past 30 seconds returns `503` with `Retry-After`. Login traces report queue time separately from database and password time.

The limit protects auth from overload. It does not increase the number of passwords the service can verify per second. Multiple auth replicas need a shared atomic reservation and failure counter to enforce the same per-username guard across replicas.

After adding the queue, a local 100-account burst produced 69 verified sessions and 31 auth `503` responses, with zero gateway timeouts. The earlier instrumented run produced 75 verified sessions and 25 gateway timeouts. The queue made overload explicit and retryable. The service still needs more password verification capacity to serve all 100 logins in one burst.

### Prior results

The instrumented local run returned 75 successes with verified sessions and 25 Nginx `504` timeouts. Game health stayed responsive while auth health probes timed out. Across all 100 auth traces, p95 was 12.49 s for the password comparison phase, 1.17 s for the database and pool phase, and 17 ms for JWT signing. These are elapsed times under concurrent load, including time spent waiting for the auth event loop. Auth used roughly one CPU core during a sample while Postgres was mostly idle.

In a burst of 100 concurrent logins, local Docker Compose returned 70 successes and 30 Nginx `504` timeouts. All 70 successful sessions matched the expected account. Render returned 20 successes and 80 `502` responses, and all 20 immediate session checks returned `502`. The deployed test used two accounts across 100 independent sessions. Auth health returned `200` after the burst.

The [Render Blueprint](render.yaml) allocates 0.1 CPU to the public game service and 0.5 CPU to the private auth service. The game service proxies login traffic, and auth runs the CPU intensive password comparisons. During the local burst, auth used roughly one full core while Postgres was mostly idle. This makes auth CPU saturation the leading hypothesis. The game service's CPU limit and a cold start can also affect latency. The live HTTP responses alone cannot identify which component returned the `502` responses. [Render compute plans](https://render.com/docs/compute-plans)

Check CPU and memory for both Render services and correlate their logs with the failed requests. If auth reaches its allocation, give auth more CPU or replicas, and benchmark native asynchronous bcrypt with the existing password hashes and cost. Upgrade the public service if its metrics show saturation or cold starts are a problem. Rerun a warm 100 login burst on staging and compare success rate, session validation, and p95 latency. [Render metrics](https://render.com/docs/service-metrics) · [Native bcrypt](https://github.com/kelektiv/node.bcrypt.js#why-is-async-mode-recommended-over-sync-mode)

## Layout


```text
client/                 Vite and Three.js browser client
server/auth/            Express auth API, PostgreSQL access, JWT signing
server/game/            Express static hosting and Colyseus room
shared/                 Shared protocol constants
nginx/                  Reverse proxy and security headers
database/               Least-privilege database initialization
scripts/                RSA key initialization
docker-compose.yml      Four-service local deployment
```

## Security implemented

- Helmet response headers, CSP, no `X-Powered-By`, and conditional HSTS.
- Authentication uses RS256 JWTs in HttpOnly cookies, strict algorithm/issuer/audience/expiry checks, short token lifetime, bcrypt password hashes, generic login errors, and rate limits.
- State-changing auth routes require an allowed `Origin` and a synchronizer CSRF token obtained from `GET /api/csrf-token`. The token is kept in a readable, SameSite cookie and must be echoed in `X-CSRF-Token`; the session JWT remains HttpOnly. Registration and login are protected too.
- Explicit origin allowlists for HTTP and WebSocket connections. WebSocket room joins require a valid JWT, and game messages are size/frequency limited and validated server-side. The server owns player positions and ignores client identity/position claims.
- PostgreSQL statements are parameterized. The app connects as a non-superuser limited to the application database/schema. Request sizes, fields, and username/email/password formats are constrained; errors returned to clients do not include SQL or stack details.
- User supplied names/messages are validated and displayed using `textContent`; no `innerHTML` or dynamic code execution is used.

## Security checks

Run `npm ci --prefix server/game` and `npm install --prefix client --no-package-lock`, then run `npm test` from the repository root. The suite includes client game session tests and WebSocket handshake and lobby tests against a local game server on an ephemeral port. The server tests use a temporary RSA key pair and require neither Docker nor a database.

After `docker compose up --build`, run `npm run security-check` from the repository root. The script exercises auth headers, registration/login, parameterized SQL behavior, XSS payload handling, CSRF enforcement, origin rejection, JWT rejection, rate limiting, cookie authentication, size limits, and WebSocket authentication/origin checks against the running local stack. It needs Node.js 20+ on the host. The checks create disposable test accounts in the configured database; stop/reset the local stack with `docker compose down -v` if you want to remove all local data.

These checks cover the local development configuration, not a production penetration test. Production deployment still requires HTTPS, protected environment secrets, key backup/rotation, monitoring, and review of the exact deployment origin and CSP needs. The sample game is a starter: gameplay rules and persistence are not included.
