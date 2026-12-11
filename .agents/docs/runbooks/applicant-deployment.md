# Applicant discovery deployment

The Applicant fork uses PostgreSQL through Hyperdrive. D1/FTS5 references in early design notes are superseded.
The home daemon only makes outbound HTTPS requests; the app and PDF exports keep working when it is offline.

## PostgreSQL and Hyperdrive

Provision a managed PostgreSQL instance with TLS at the provider of your choice. This procedure does not create a
billable database instance. If creating a new database, connect with the provider's administrator URL and run:

```bash
read -rs -p 'PostgreSQL administrator URL: ' POSTGRES_ADMIN_URL
psql "$POSTGRES_ADMIN_URL"
```

In psql (skip these statements when reusing an existing application database):

```sql
CREATE ROLE applicant_app LOGIN;
\password applicant_app
CREATE DATABASE applicant_dashboard OWNER applicant_app;
```

Read the new application's **direct** PostgreSQL connection string, including TLS options:

```bash
read -rs -p 'Application PostgreSQL URL: ' DATABASE_URL
export DATABASE_URL
pnpm --filter @reactive-resume/db db:migrate
pnpm exec wrangler hyperdrive create applicant-postgres --connection-string="$DATABASE_URL" --caching-disabled
unset DATABASE_URL POSTGRES_ADMIN_URL
```

The package migration command uses the exported URL; the root `db:migrate` script also loads `.env.local` and can
select a different database. The additive migration creates mail, hub, job, dismissal, and internal nonce tables.
Existing Reactive Resume tables are not dropped or rewritten. Back up a populated database before applying it.

Copy the returned Hyperdrive ID into `wrangler.jsonc`'s `HYPERDRIVE` binding. Keep query caching disabled for fresh
permission, session, dismissal, and replay checks. See [Cloudflare's caching guidance](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/).
Set `vars.APP_URL` to the final HTTPS origin and configure its Worker custom domain. Create the private upload bucket
if it does not already exist:

```bash
pnpm exec wrangler r2 bucket create applicant-dashboard
```

Keep `global_fetch_strictly_public`, Durable Object bindings/migrations, and private R2 access. Do not set `DATABASE_URL`
on the Worker; the binding supplies it. See `docs/self-hosting/cloudflare.mdx` for the base installation.

## Persistent Worker secrets

Keep the existing auth and encryption secrets when upgrading. Use Wrangler's interactive prompts; values are never
committed. The auth variable is `AUTH_SECRET`, not `BETTER_AUTH_SECRET`.

```bash
pnpm exec wrangler secret put AUTH_SECRET
pnpm exec wrangler secret put ENCRYPTION_SECRET
pnpm exec wrangler secret put INTERNAL_SYNC_SECRET
pnpm exec wrangler secret put GOOGLE_CLIENT_ID
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm exec wrangler secret put VAPID_PUBLIC_KEY
pnpm exec wrangler secret put VAPID_PRIVATE_KEY
pnpm exec wrangler secret put VAPID_SUBJECT
```

Generate independent auth/encryption/sync secrets with a password manager or `openssl rand -hex 32`. VAPID keys must
be a P-256 pair in URL-safe base64 form: public key is the uncompressed 65-byte point, private key is its 32-byte
scalar. `VAPID_SUBJECT` is a contact `mailto:` or HTTPS URL. Configure all three VAPID variables to enable browser
subscriptions. The public key endpoint returns null until the delivery configuration is complete. Gmail callbacks require the same
application account that initiated the connection; native Gmail setup opens browser settings for that account.

The Gmail-connect gate is independent of signup. Set `FLAG_DISABLE_GMAIL_CONNECT=true` and explicitly allow users
with `GMAIL_ALLOWED_EMAILS` when access should be restricted. Existing connections remain usable.

## Build, inspect, publish

### Hybrid frontend Worker

The hybrid deployment uses `applicant-dashboard-frontend`, configured in `wrangler.edge.json`. Its static assets
come from `apps/web/dist`; application requests are forwarded to the existing server through the tunnel.
Use these commands for this Worker:

```bash
pnpm build:frontend
pnpm check:frontend
pnpm deploy:frontend
```

For Cloudflare Workers Builds, connect the fork repository and select its production branch. Set the root directory
to `/`, the build command to `pnpm build:frontend`, and the deploy command to
`pnpm exec wrangler deploy --config wrangler.edge.json`. The repository pins Node 26 in `.nvmrc` and pnpm in
`package.json`. Keep development dependencies installed during the build. The default root Wrangler configuration
targets the separate full backend Worker and must not be used for this frontend deployment.

Workers Builds starts after a push to the connected branch; a local commit alone does not start a cloud build.
The hybrid Worker currently receives page HTML from the backend, so keep the backend's web bundle in sync with
the frontend asset deployment when releasing UI changes. See
[Cloudflare Git integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/).

### Docker backend continuous deployment

The hybrid backend uses `.github/workflows/backend-deploy.yml`. Only successful **push** runs of the complete CI
workflow on main request deployment. Pull requests and the manually dispatched live smoke workflow cannot deploy.
The workflow checks out the tested SHA and creates a GitHub Deployment, then waits for its result. No production
secrets or general-purpose self-hosted Actions runner are needed.

An outbound-only host agent, `tooling/deployment/backend_agent.py`, polls requests, independently verifies their
creator, CI workflow, successful conclusion, repository, branch and exact current main SHA, and fetches fresh source.
It invokes the installed host controller, not scripts or artifacts supplied by CI. Superseded commits are rejected;
main is checked again after building and before switching traffic. GitHub concurrency and host file locks serialize
rollouts. Poll failures retry; private build/application/SQL diagnostics never appear in the public Actions log.

`tooling/deployment/backend.py` fingerprints tracked Docker inputs against the **last successful image**, not the
previous commit. Web assets, SSR, shared packages, migrations, dependencies and build tooling count. Docs, CI files,
mobile-only source, daemon source, deployment tooling and tests do not. Unknown paths conservatively rebuild.
Update its input classifier when Dockerfile or build inputs change. Unchanged inputs skip building/replacement and
verify that the existing backend is still healthy. The health revision remains the last deployed source SHA.

- Ordinary release: build while the old backend serves, start a candidate on the same network/data volume, require
  three consecutive healthy responses with the exact revision and healthy database/storage, reload the stable nginx
  proxy, then check local and public health. Failure restores the previous route. Success drains and stops the old
  backend, retaining its container and image.
- Database release: changes to migrations, database package or startup schema/migration code use maintenance mode.
  Build first; then block traffic, stop the mail daemon and old backend, and take a verified custom-format PostgreSQL
  backup plus a snapshot of local uploads. Start the replacement, letting normal startup apply migrations and strict schema checks. Health remains
  accessible through the proxy while application traffic stays blocked. Only after local/public readiness succeeds
  does the controller commit the release, reopen traffic and resume the daemon.
- Failed database readiness: remove the candidate, restore the pre-migration database and local uploads, start/check the old
  backend, restore traffic and resume the daemon. No user writes are accepted between backup and that decision.
  Automatic database restore is never attempted after a release has committed and opened to users.

The proxy retains the existing backend service name and port; tunnel and daemon URLs do not change. nginx reloads
gracefully; Node drains HTTP and scheduled work before stopping. Long-lived connections may reconnect after the
bounded drain. Database changes have a maintenance window for backup, migration and readiness; ordinary releases
keep the old backend available throughout candidate checks. A private transaction journal recovers an interrupted
rollout before accepting another request. If restore fails, maintenance remains in place for operator recovery.
The host agent also monitors the active release's Docker health, since the Compose watchdog now monitors the proxy.
It waits for two minutes of unhealthy status, permits at most three restarts per hour with ten-minute cooldowns,
and never restarts a candidate or interrupts a rollout/recovery transaction.

Host installation (private config and credentials stay outside the checkout):

1. Copy `tooling/deployment/backend-config.example.json` to a private host directory; fill in repository, existing
   Docker network/data volume, backend env file, database/daemon names and local/public health URLs. Authenticate
   `gh` on the host with repository read and deployment-status write access. Use a mode-600 credential file.
2. Keep the original backend Compose definition and image as a private rollback copy. Run
   `python3 tooling/deployment/backend_install.py --config PRIVATE_CONFIG --source CHECKOUT --current-container CURRENT_BACKEND`.
   This prepares/checks a copy of the current image and installs private state and a user service; it does not switch
   traffic. Configure the proxy mount in `compose.stack.yaml` to match the private deployment directory.
3. Stop/rename the original container, replace only its Compose service with the stable proxy, and verify local and
   public health. If that fails, remove the proxy and restart the preserved original container. Keep database, data
   volume and daemon in place.
4. Enable the installed user service with `systemctl --user enable --now reactive-apply-backend-cd.service`. Enable
   user lingering so it starts after host reboot. Confirm the service can read GitHub deployment requests.

The private directory contains configuration, deployed state, transaction journal, build/deployment logs and backups.
Monitor disk use and retain backups according to the operator's policy. No backup is uploaded to Actions. A stopped
previous container is a rollback asset, not an instruction to restart it against a newly migrated live database.
This Docker installation uses local upload storage. Remote object stores need their own consistent recovery/versioning
plan before enabling automatic database rollback; the local-volume snapshot does not back up S3/R2 objects.
To update the host controller, copy the reviewed backend/controller agent scripts into its private code directory
and restart the user service between deployments; a repository push alone does not replace host control code.

Validation:

```bash
pnpm exec vp run @reactive-resume/tooling#test deployment/backend.test.ts
python3 tooling/deployment/backend_integration.py --image LOCAL_BUILT_BACKEND_IMAGE
```

The integration check creates an isolated Docker network, database and storage volume. It verifies skip, parallel
rollout, successful database replacement, and actual restoration after a candidate changes schema/data then fails.
It creates no application accounts and never uses production credentials or services.

### Full backend Worker

```bash
pnpm lingui:extract
pnpm lingui:check
pnpm check:cloudflare
pnpm deploy:cloudflare
```

Publishing is a separate deployment action. Validate on a disposable installation before production. Confirm
`/api/health`, registration, document persistence, PDF export, and the settings form after publishing.

In the Google Cloud project, enable Gmail API and configure the web OAuth client's authorized redirect URI as
`https://YOUR_ORIGIN/api/mail/gmail/callback`; keep any separate sign-in redirect URI already configured. In Google
Auth Platform, set the public home, privacy, and terms URLs after those pages are reachable. Review Audience and
verification requirements before changing publishing status. Logged-in `gcloud` access does not imply those settings
or OAuth verification are complete. OAuth consent and publishing are managed in the Google console.

## Start the daemon

The server-stack compose file already includes `compose.daemon.yaml`. Set these in its private environment:

```dotenv
APPLICANT_WORKER_URL=https://YOUR_ORIGIN
APPLICANT_INTERNAL_SYNC_SECRET=THE_SAME_INTERNAL_SYNC_SECRET_AS_THE_WORKER
APPLICANT_MAIL_SYNC_INTERVAL_SECONDS=600
APPLICANT_JOB_INGEST_INTERVAL_SECONDS=14400
```

Then validate and recreate only the daemon:

```bash
cd ~/server-stack
./serverctl config --quiet
docker compose up -d applicant-daemon
docker exec applicant-daemon python3 -c 'import json; print(json.load(open("/run/applicant-daemon/status.json")))'
```

Status contains `job_ingest` and `jobspy_available`. Discovery starts immediately, then every four hours, in a
separate child process. A scan is stopped after 30 minutes; mail keeps its ten-minute cadence. The container's
512 MiB limit includes both processes. Mail health and discovery status are reported separately.

The stdlib providers work without pip or pandas. The default boards are starter examples; set tracked boards in
Settings to choose your employers. ATS boards are fetched in full. Remotive is requested once per scan, retaining
its source link. JobSpy is optional and may be blocked by source sites.

To opt into JobSpy, run `services/daemon/setup-jobspy-venv.sh` on the host using Python 3.13 and its venv support.
Set the printed `APPLICANT_JOBSPY_PYTHONPATH` value in server-stack's private environment, then recreate the daemon.
The existing read-only source mount includes this venv; the shared runtime image is not modified. The host and
container Python minor version, architecture, and native library compatibility must match.

## Discovery behavior and checks

- Jobs are uploaded in batches of at most 100; the API accepts up to 200. Requests use v2 HMAC binding method,
  path, timestamp, random nonce, and SHA-256 body hash. A shared PostgreSQL nonce key rejects repeats across Workers.
  The existing mail protocol stays compatible. Transport response authentication is provided by HTTPS.
- Searches use saved target roles, weighted English full-text ranking, location preference boosts, and posting
  recency. Inline experience overrides saved levels; inline remote settings override saved remote-only preference.
- Pay is annual base pay (hourly × 2080, monthly × 12). Unknown periods/ranges remain unknown. Only same-currency
  known maximum pay is compared with the saved minimum; currencies are not converted. Unknown experience stays visible.
- Remote flags do not imply worldwide eligibility. Each card keeps the source's stated geographic restrictions.
- Dismissals are per account. Tailor & draft opens Apply, returns an existing matching application on retries, and
  creates nothing after a posting has expired. Existing application URLs and dismissed jobs are hidden from the feed.
- Source expiry is capped at 45 days from ingestion; another sighting refreshes this window. Expired jobs and their
  dismissals are pruned on batch ingestion, including empty batches.
- Browser subscriptions use encrypted, VAPID-authenticated delivery. Expired endpoints are removed. Delivery failure
  leaves inquiries available in Today. Register subscriptions separately on each browser; native settings open the
  relevant browser control for browser push.

Useful checks from the repository root:

```bash
pnpm test:db exec -- vp run @reactive-resume/api#test src/features/job-feed/service.integration.test.ts
pnpm exec vp run server#test src/http/job-sync.test.ts src/http/mail-sync.test.ts
python3 -m unittest discover -s services/daemon/tests -v
```

Provider references: [Greenhouse](https://docs.greenhouse.io/job-board),
[Lever](https://github.com/lever/postings-api), [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api),
[Remotive](https://github.com/remotive-com/remote-jobs-api), [JobSpy](https://github.com/speedyapply/JobSpy), and
[Web Push library](https://github.com/block65/webcrypto-web-push).

## Managed discovery rollout

The hybrid installation runs discovery in Node beside PostgreSQL. Cloudflare proxies frontend/API traffic; do not add a second Cloudflare cron or host crontab. Python retains ATS collection every four hours and mail checks every ten minutes. Backend startup/minute ticks dispatch due schedules, two bounded posting rechecks, reconciliation and daily cleanup.

1. Back up PostgreSQL. Deploy the additive migration/backend while `DISCOVERY_ENABLED=false`; existing clients and daemon behavior remain compatible.
2. Configure a random `SEARXNG_SECRET` in the private Compose environment. Start `applicant-searxng` from `compose.stack.yaml`. Its pinned image uses the repository settings, four non-paid engines and JSON output. Keep it on `applicant_net` without a published port. Development Compose alone publishes `127.0.0.1:8888`.
3. Set backend `WEB_SEARCH_SEARXNG_URL=http://applicant-searxng:8080`, `WEB_ACCESS_PROVIDER=exa`, and the private `WEB_ACCESS_API_KEY`. The backend release containers must join `applicant_net`. `.env.local` configures development only. Neither the daemon nor frontend Worker receives the Exa key.
4. Verify the Exa account's recurring credits and pricing. Keep automatic top-ups/overages disabled. Default ceilings are 8,000,000 microdollars/month ($8), 250,000/day ($0.25), five calls/account/day; environment ceilings can be lowered but cannot exceed these caps. Lite reserves 4,000/request, Auto 7,000 and Contents 1,000. Only bounded search and text requests are supported. Budget reservations persist in PostgreSQL; never clear counters during deploy/key rotation.
5. Verify SearXNG JSON and one budgeted Exa Lite/Contents probe on synthetic data. Observe container memory against its 512 MiB limit. Review the deterministic country/remote/pay fixtures and a sample of actual search relevance before enabling schedules.
6. Update the daemon with source-lease support before setting `DISCOVERY_ENABLED=true`. Deploy matching web assets, then native store builds through the existing mobile release workflow. Existing enabled discovery schedules pause until their owner reviews SearXNG/Exa sharing; their timezone, recurrence and email settings remain saved.

Monitor safe provider error classes/latency, `discovery_usage` reservations and remaining daily/monthly counters, cache freshness, source failures and due schedule lag. No raw search query, posting body or credential belongs in operational logs. Feed reads never trigger search. On outages or budget exhaustion, ATS/cached matches remain available and scheduled web retrieval reports deferred.

For rollback, turn `DISCOVERY_ENABLED=false` and restore the previous backend/web release through the existing controller. Leave additive tables and legacy IDs intact. Previously installed native apps retain old route contracts. Do not delete budgets, aliases or dismissal associations; native fixes require a new store build. Test rollback on disposable fixtures before production enablement.
