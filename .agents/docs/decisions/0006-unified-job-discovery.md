# Unified job discovery: SearXNG, Exa and Matched jobs

Status: Accepted. Implemented behind `DISCOVERY_ENABLED`; production enablement and native store distribution are separate rollout steps.

Date: December 10, 2026.

## Outcome

Replace the separate New roles and Matched jobs sections with one **Matched jobs** feed on web and mobile. Keep
the existing ATS collection and scheduled custom searches as complementary sources. Search through private
SearXNG first, use centrally funded Exa within a hard free-tier budget, and require no user API keys for discovery.

Carry over New roles' provenance, expandable explanations, new-result counts, schedule controls, bulk save/dismiss,
and optional digest delivery. Preserve Matched jobs' shared collection, filters, salary normalization and deterministic
ranking. Saving a job creates a Saved application; tailoring remains a separate optional action. Discovery never
submits applications or changes an application's stage automatically.

This record defines the approved architecture. It does not establish that production is running the feature. The implementation uses the starting defaults below; Exa mode and lower spending ceilings are operator-configurable. Cache lifetimes, concurrency and scoring weights are versioned code constants.

## Current implementation and gaps

| Area         | Existing behavior                                                                                                                                          | Consolidation work                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| New roles    | Per-account career opportunities populated by scheduled web searches; records query/check provenance, supports bulk review and notices.                    | Route its collection and review state into the unified posting model without losing ownership or historical IDs.                        |
| Matched jobs | Shared job_posting pool populated by the Python daemon; PostgreSQL full-text ranking plus preference filters.                                              | Add public web discoveries, source observations, per-account review state, freshness checks and stronger explanations.                  |
| Matching     | Both feeds call the same word-based matchPosting helper.                                                                                                   | Keep one shared scorer; combining the UI alone does not improve relevance.                                                              |
| Scheduling   | Node career scheduler ticks immediately and every minute. Python checks mail every ten minutes and starts ATS ingestion at startup, then every four hours. | Keep distinct owners and coordinate durable work through PostgreSQL.                                                                    |
| Search       | WEB_SEARCH_SEARXNG_URL overrides provider search; otherwise the selected provider is used.                                                                 | Add an explicit operator-owned SearXNG-to-Exa fallback policy. It does not exist today.                                                 |
| Reading      | General readPage tries the selected provider first, then the direct reader; discovery explicitly tries the direct reader first.                            | Centralize discovery's direct-first policy and reuse public posting content. Do not unintentionally change unrelated assistant reading. |
| Cost control | Per-user request limiting exists. No durable shared search cache or global Exa spending ledger exists.                                                     | Add cross-process caching, request coalescing, fair scheduling and atomic budget reservations before central funding.                   |
| Freshness    | Daemon normalization assigns a 45-day expiry; ingestion refreshes it when seen again. Missing jobs are not immediately closed.                             | Reconcile complete source snapshots and distinguish last seen, last checked, publication and expiry.                                    |

Primary code owners:

- [Feed service](../../../packages/api/src/features/job-feed/service.ts) and [ingestion](../../../packages/api/src/features/job-feed/internal-sync.ts).
- [Career scheduling and discovery](../../../packages/api/src/features/career/jobs.ts) and [matching](../../../packages/api/src/features/career/matching.ts).
- [Search/reading boundary](../../../packages/api/src/features/web-access/service.ts), [SearXNG](../../../packages/api/src/features/web-access/searxng.ts) and [Exa](../../../packages/api/src/features/web-access/exa.ts).
- [Posting validation](../../../packages/api/src/features/applications/posting.ts).
- [Python scheduler](../../../services/daemon/daemon.py) and [ATS collectors](../../../services/daemon/job_ingest.py).
- [Web Today](../../../apps/web/src/features/career/today.tsx), [web feed](../../../apps/web/src/features/job-feed/recommended-feed.tsx) and [mobile feed](../../../apps/mobile/src/features/job-feed/feed.tsx).

## Deployment and configuration

Run a private SearXNG container beside the Node backend on the existing application network. Pin its image to a
reviewed release/digest, enable JSON search output, configure non-paid upstream engines, and expose no public
search endpoint or host port. Node reaches it by its internal service name. Start with one concurrent search and
an aggregate maximum of one search per second; tune from measured upstream error rates. Container memory limits
must be measured on the existing host before production rollout.

Use existing server configuration names:

- WEB_SEARCH_SEARXNG_URL: internal SearXNG base URL, without the search path.
- WEB_ACCESS_PROVIDER=exa.
- WEB_ACCESS_API_KEY: server-owned Exa key, using the existing configuration contract.

The local .env.local file is for development. Production requires equivalent configuration in the backend's
private deployment environment; a local key neither configures production nor establishes that its account has
credits. Never copy secrets into this document, source, frontend assets, logs, Python job payloads or Cloudflare
frontend bindings. Exa access belongs to Node; the Python daemon does not need the key.

Add proposed operator settings to environment validation, .env.example and deployment aliases during implementation:
discovery enablement, Exa search mode, monthly/daily budgets, scheduling concurrency, and cache/freshness TTLs.
Include configuration revisions in cache keys and task fingerprints where relevant. Keep policy values server-side.

Discovery becomes server-managed in Settings on both clients. Remove discovery's key-entry requirement and explain
which services receive queries/URLs before enabling scheduled searches. Preserve existing personal credentials and
unrelated AI/Web access settings; changing discovery funding does not authorize deleting them. Discovery provider
selection must no longer depend on an individual user's selected web provider. Generic assistant access can keep its
existing provider policy, but any use of the centrally funded Exa key must pass through the same global budget.

## Searches and fallback policy

### Query formation and ownership

1. Use saved target roles, locations, search countries and optional employer constraints. Preserve enabled custom
   discovery queries and their recurrence. Do not send resumes, application answers, Knowledge or inbox content.
2. Use one query per selected role/location/country combination, with a job-posting suffix. Initial automatic searches
   use up to three role/location combinations per subscriber per day and the existing maximum of three countries.
   Rotate additional combinations fairly across later days; do not silently ignore profiles after a global first-25 cap.
3. Canonicalize case, Unicode and whitespace, but preserve quoted phrases, exclusions and place names. Include
   country, query-template version, locale where it affects text, provider/mode and result limit in the request key.
4. Coalesce identical structured queries across subscribers. Their identities, subscriptions, schedules and dismissals
   remain private. Free-form custom queries use an account-scoped cache initially; arbitrary text is not automatically
   treated as a safe shared query. Query hashes are not anonymization and must not appear in public analytics.
5. New scheduled web searches require the user's existing discovery opt-in. A key being available does not enable
   previously disabled schedules. Existing schedules keep their timezones, recurrence and enabled/email intent.
   If recorded recipient approval does not cover SearXNG/Exa, require confirmation of the new discovery policy before
   the first external request; unrelated follow-up/interview schedules continue normally.

### Retrieval sequence

Database/cache lookup -> SearXNG -> conditional Exa -> posting validation -> canonical pool -> per-account ranking.

- Search the existing eligible posting pool and fresh search cache immediately. A page visit never forces an external
  request; an explicit search uses cached matches first and can enqueue bounded background discovery.
- On a cache miss, search SearXNG. Keep useful results when some engines fail. Recognize its all-engines-failed
  empty response as an error, not a clean zero-result search.
- Call Exa only for SearXNG timeout/unavailability/rate limiting, or a successful search with no usable individual
  posting links after known listing-page filtering. A low relevance score alone does not trigger another provider.
- Permit at most one Exa fallback per normalized query/country per 24 hours, regardless of subscriber count or refreshes.
  Do not fan out to both providers routinely. Track which provider actually returned each result.
- Use Exa Lite, initially five links per request and no generated answer, summary, highlights, research or agent calls.
  Lite supports userLocation and does not live-fetch result pages. Validate its regional relevance before launch.
  Auto may be enabled explicitly after comparison, with its higher price reserved in the budget; there is no silent
  Lite-to-Auto upgrade. Never treat an index timestamp as a fresh employer availability check.
- Validate candidate URLs through the existing public-target boundary and posting reader. Try public board evidence
  or the built-in reader first. Use a budgeted Exa Contents request only when direct reading cannot produce adequate
  posting content, then cache the bounded public text. Reject board lists, login/challenge pages and ambiguous multi-job pages.
- Preserve the existing generic search limits and old DTOs. Add discovery-specific bounds if needed; do not expand
  all assistant searches as a side effect. Initial maximum: five candidates per country, ten validated jobs per search
  batch, and bounded read concurrency of two.
- Return stale cached candidates with their true check dates when refresh fails. Budget exhaustion defers external
  discovery while collected ATS jobs and existing matches remain available. Never fall through to a billed model-native search.

The historical [coverage baseline](../research/job-discovery-coverage-baseline.md) found employer-hosted copies
that search found but the posting validator refused. Include employer-domain/ATS-ID reconciliation in this work;
do not spend extra Exa queries compensating for an overly narrow validator. Accept employer copies only with
structured evidence or a verified ATS identifier, not arbitrary careers-page text.

## Cron, backend and daemon jobs

| Job                        | Owner and trigger                                                   | Starting cadence                                                                       | Durable behavior                                                                                                    |
| -------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Schedule dispatch          | Existing Node career scheduler                                      | Startup tick, then every 60 seconds                                                    | Claims due career jobs; preserves local time and existing daylight-saving/missed-run rules.                         |
| Shared web search          | Node discovery worker, queued by due subscribers or explicit search | Subscriber's saved schedule; suggested default once daily                              | One durable work item per normalized query/cache window; all eligible subscribers reuse its result.                 |
| ATS collection             | Existing Python daemon                                              | Check due state at startup, then every four hours                                      | Claim a persisted source-run lease through authenticated internal APIs; reuse recent successful run after restarts. |
| Email sync                 | Existing Python daemon                                              | Every ten minutes                                                                      | Independent child/process boundaries remain; job searches never block mail.                                         |
| Public posting recheck     | Node worker for web jobs; board snapshots for ATS jobs              | Web jobs every 24 hours while actively recommended; ATS checks follow successful scans | Bounded queue, direct-first reads, no new search required. Prioritize jobs users are about to save.                 |
| Digest preparation         | Existing Node scheduling/notification owners                        | User's chosen delivery time                                                            | Compute newly eligible, unseen canonical jobs; one digest per account/window, not per provider run.                 |
| Cleanup and reconciliation | Node maintenance job                                                | Daily                                                                                  | Prune expired caches, reconcile budget reservations and expire abandoned leases; chunk work.                        |

The current hybrid Cloudflare frontend serves assets and proxies requests. It does not run these discovery jobs.
Do not add a second Cloudflare Cron Trigger or host crontab for the same deployment. Other supported deployment
targets may invoke the same backend dispatcher through their existing authenticated cron entry point, with
PostgreSQL leases preventing duplicate work; that is a deployment alternative, not another scheduler to enable here.

Extend existing career jobs and leases instead of installing another queue service. Introduce shared discovery work
only where per-account career jobs cannot coalesce one provider request. Use database uniqueness for the work key,
short claim transactions and lease tokens; do network I/O outside transactions, then condition completion on the
still-current lease. Start with one external search worker and two posting readers. Recover abandoned work after a
five-minute lease; renew for longer bounded runs and discard late results from superseded leases.

Use round-robin scheduling across distinct queries/accounts. Retry transient failures with backoff and a bounded
attempt count; respect Retry-After. Circuit-break SearXNG after three consecutive failed requests for ten minutes,
then allow one recovery probe. Exa auth/quota errors disable Exa until operator recovery/reset; 429 is temporary.
Record source failures separately from a successfully completed scan. Preserve graceful backend drain and the
deployment controller's pause/resume of daemon writes during database maintenance.

## Canonical data, ownership and migration

Use the shared job_posting table as the canonical public posting owner. Add concepts rather than maintaining two
independent feeds:

| Record                            | Purpose                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Canonical posting                 | Stable job identity, normalized public content, evidence, freshness and open/closed/unknown state.             |
| Source observation / URL alias    | ATS provider and requisition ID, alternate URLs, search engine, first/last observed, checked time and scan ID. |
| Per-account job state             | First eligible/seen time, dismissal, tracked application and notification watermark.                           |
| Discovery subscription/work/cache | Private query association, scheduling, shared request coordination and bounded cached responses.               |
| Provider usage ledger             | Atomic request reservation, reserved/actual cost, status and budget period.                                    |

Add a workplace state of remote/hybrid/onsite/unknown and explicit allowed/excluded countries when supported by
source evidence. Keep the existing isRemote boolean as a compatibility projection; an old false value does not
establish onsite work. Track salary currency/period confidence and publication-date provenance alongside the value.

Prefer a verified ATS provider/company/requisition ID for deduplication; otherwise use the existing safe canonical URL.
Retain query parameters that identify a job. Merge employer-hosted/ATS copies only with identity evidence. Do not
merge distinct requisitions merely because company and title match. Store SearXNG/Exa as discovery methods,
separately from the employer/ATS source. Existing external keys and URLs remain aliases.

Backfill career opportunities through an idempotent, chunked migration. Preserve original first-seen/check dates,
dismissals, tracked application links and notice references. Consolidate existing jobPostingDismissal rows into the
same account state; a dismissal through either old feed hides the canonical job. Dismissal applies per account,
never globally. Preserve historical opportunity IDs as adapters into the new owner. Keep old tables/routes until
installed mobile clients no longer need them; avoid a destructive migration in this release.

Historical records with unknown provenance remain account-private until a new public read verifies their content.
Never publish old private notes, queries or account metadata into the shared pool. Account export includes the new
private associations, review state and subscriptions; account deletion cascades those records without deleting the
shared public job for other users. Cache retention must not prevent account deletion.

Retain canonical identity tombstones while dismissals or tracked associations reference them. Cleanup may remove
expired public content and source payloads, but must not cascade away review state and later resurrect the same
requisition as a new recommendation. Existing application snapshots retain their own posting text.

Route save, dismiss and restore from both legacy APIs and the unified API through one service. Lock the user and
resolve all canonical aliases before checking existing applications, so double clicks, two feeds, the extension and
manual URL entry do not create duplicate applications. Keep the user's stage, notes and submitted documents intact.
Retain per-account exclusion checks at read/save time even when a ranking snapshot is cached.

## Caching and freshness

Use PostgreSQL as the durable baseline for caches, leases and budgets. Redis may accelerate lookups but cannot be
the only budget/lease store or fall back to unenforced per-process spending after failure. Do not add Redis as a
required dependency for this deployment. Fail closed for paid requests if durable coordination is unavailable.

| Cached item                   | Key includes                                                                                           | Fresh lifetime             | Stale/error handling                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| Search links/snippets         | Provider/mode, normalized query, country, relevant locale, template/config version and ownership scope | 24 hours                   | Up to seven days for display on provider failure, with a stale timestamp; no false successful refresh.    |
| Clean zero-result search      | Same search key                                                                                        | Six hours                  | Distinct from provider errors; Exa fallback still limited to once per 24 hours.                           |
| Provider failure              | Provider and safe failure class; query scope where relevant                                            | 5–30 minutes/backoff       | Do not cache an error as no jobs found.                                                                   |
| Validated public posting text | Canonical job/URL, reader/parser version and content fingerprint                                       | 24 hours                   | Retain up to seven days while rechecking; older unverified web jobs leave the default feed until checked. |
| Ranking snapshot              | User ID, preference revision, scoring version, feed-data revision, filters and page/cursor             | Ten minutes                | Invalidate after preference, dismissal, save/restore or posting-status changes.                           |
| Source snapshot               | Provider/board and completed run ID                                                                    | Until next successful scan | Only a complete successful snapshot may contribute evidence that a job disappeared.                       |

Keep only bounded normalized results/content in the cache, not complete raw HTML or provider error bodies. Maximum
content size follows the existing posting bounds. Deduplicate concurrent misses with the durable work lease; one
cache waiter cancelling must not cancel shared work needed by other subscribers. Shared work requires at least one
still-authorized subscriber before sending a request. Changing consent/configuration invalidates pending work.

For complete ATS board scans, mark a missing posting unavailable after two consecutive complete successful scans.
A partial/capped scan, source timeout, parse failure or provider outage cannot close jobs. Explicit closed status,
validThrough in the past, or a confirmed gone posting endpoint can retire immediately; an ambiguous 404 or failed
read schedules confirmation. Reopening the same requisition preserves dismissals and tracked state.

Store employer publication date only when provided; otherwise leave it unknown. Keep firstSeenAt, lastSeenAt,
lastCheckedAt and provider retrieval time separate. A 45-day retention expiry is a cleanup bound, not evidence of
open status. On save, revalidate checks older than 24 hours; show any unresolved availability uncertainty rather
than claiming it is verified. Deleting/closing source data must not remove an existing application.

## Relevance scoring

Keep ranking deterministic, shared by web/mobile and explainable without an LLM, embeddings or a resume upload.
Implement one pure scorer in the job/career domain and version it. Distinguish **preference relevance**, **evidence
coverage** and **availability**. A score is an ordering heuristic, never a hiring probability or eligibility guarantee.

### Eligibility and candidate retrieval

- Exclude account-dismissed/already-tracked jobs, confirmed closed jobs and explicit excluded keywords/levels.
- Remote only includes confirmed remote roles; unknown workplace type stays visible in the general feed with a
  label and is excluded by that explicit filter. Do not interpret the existing false default as confirmed onsite.
- Exclude a confirmed geographic contradiction: for example, a US-only remote job for a search restricted to Germany.
  Country targeting in a search API is a localization hint, not proof of work eligibility or work authorization.
- Apply minimum salary only when amounts have the same currency and comparable annual base periods. Keep unknown
  or incomparable pay visible and labeled. Never infer pay from an equity number, benefit budget or currency-free text.
- Retrieve a bounded candidate set using the existing weighted PostgreSQL GIN index, title tokens/curated synonyms
  and allowed locations. Replace strict quoted-title phrase gating with broader candidate retrieval, then rerank.
  Start with 200 candidates, ordered toward title matches; measure recall before choosing a larger cap.

### Initial score, maximum 100

| Dimension          | Weight | Starting rule                                                                                                                                                                                              |
| ------------------ | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role/title         |     40 | Exact normalized target-title phrase: 40; explicit curated synonym/abbreviation: 32; all significant title terms: 28; partial title overlap: up to 20. Description-only keyword hits contribute at most 8. |
| Location/workplace |     25 | Explicit target-city match or remote geography including the target country: 25; compatible target-country match: 20; unknown geography/workplace: 0 plus an uncertainty label.                            |
| Experience         |     15 | Explicit requested level: 15; compatible adjacent level when not excluded: 7; unknown: 0. Explicit exclusions remain hard filters.                                                                         |
| Compensation       |     10 | Comparable stated minimum meets preference: 10; range overlaps the preference: 6; unknown/incomparable: 0. Entire known range below the minimum is filtered.                                               |
| Freshness          |     10 | Last confirmed active within two days: 10; within seven days: 7; within fourteen days: 3; older/unknown: 0. Ingestion time alone earns no availability points.                                             |

Only preference dimensions the user configured enter the denominator; unknown job data still scores zero within an
applicable dimension. Normalize the weighted result to 0–100. If no meaningful preferences exist, use a general
freshness/source ordering and prompt for preferences rather than display an inflated match percentage. For configured
target roles, cap description-only matches at 30 overall so fresh, well-paid but unrelated jobs cannot dominate.

Evidence coverage reports which applicable dimensions are known, independently of score. Do not normalize unknown
salary/location out of the denominator and accidentally reward missing data. Title relevance leads tie-breaking,
then latest confirmed activity, actual publication date when known, and stable canonical ID. Use a versioned ranking
snapshot/cursor so repeated pages do not shuffle mid-review.

Expose short explanations such as "Title matches platform engineer", "Remote in Germany", "Salary not listed" and
"Checked today". Expand for the posting source and check date. Initial weights are hypotheses: evaluate a fixed,
hand-labeled set across engineering and non-engineering roles, countries, seniority, remote restrictions, missing pay
and currencies. Compare precision in the first ten results and relevant-posting recall against the current scorer.

## Exa budget and no-cost controls

Published Exa Starter allowance, checked December 10, 2026: $10 recurring monthly credits. Listed prices are $0.004
per Lite search, $0.007 per Auto search and $0.001 per Contents page/content type. These are dated planning inputs,
not guaranteed permanent prices or proof of this key's account plan. Verify the account and current rates before
enabling requests. No paid subscription, top-up or automatic overage is part of this plan.

- Initial application ceiling: **$8/month and $0.25/day**, including searches, page text, retries and connection probes.
  The lower remaining limit wins. The unused allowance is a safety reserve, not permission for another service to spend it.
- Use a dedicated key for this application and reconcile provider-reported usage/balance where available. Account
  usage outside this key is not protected by an application ledger; operator dashboard checks remain necessary.
- Atomically reserve the maximum permitted cost before each network call in PostgreSQL. Persist reservations across
  restarts and parallel workers. Reconcile actual usage when supplied. Retain a conservative charge for timeouts or
  crashes where the provider may have received the request; do not blindly refund abandoned reservations.
- Cap result counts and accepted request options; deny model-selected expensive operations. Separate connection tests
  from pure status reads. Query waiters share the one reservation for their coalesced request.
- Cap Exa fallback requests attributable to one account at five per day, with fair access for other accounts; shared
  structured-query results need only one provider reservation. Add abuse limits to new custom queries and forced refresh.
- Stop paid-provider calls when any ceiling is reached or the provider reports insufficient credit. Continue SearXNG,
  ATS ingestion and cached feed reads. Persist deferred work and show a factual retrieval status rather than an empty feed.
- Budget periods must match the provider's verified renewal policy. Never reset the ledger on deployment, key rotation
  or account sign-in. Review configured unit costs when provider pricing changes.

Illustrative maximum: $8 would fund 2,000 Lite searches if no extraction or other calls consumed that budget. A
query across three countries is three requests. Twenty accounts searching daily in three countries would make
1,800 requests over 30 days before sharing/cache savings or extraction; the daily budget also constrains bursts.
Track real distinct-query demand instead of promising a fixed number of users from the free allowance.

## Product and compatibility

Render one Matched jobs section with compact rows, filters, an expandable reason/source/check-date view and
bulk Save/Not for me actions. Show a small number of results on Today with See all. Preserve Undo behavior and
offer separate Open application and Tailor actions after save. Retain new-today/unseen counts and delivery schedules
without implying that every result has a newly published date.

Deduplicate notices by account, canonical posting and delivery window. Do not notify again when another provider
finds the same job or an unchanged posting is refreshed. Preserve the existing notification/email owners, verified-email
requirements and user opt-ins. Existing New roles links and old notification URLs must reach the unified feed.

Provide additive API fields for provenance, availability, uncertainty, match reasons, score/scoring version and
retrieval status. Existing career opportunities/track/dismiss routes become compatibility adapters; old jobFeed
routes keep their response shapes and semantics. Old clients must read/write the same private state. Deploy the
backend before updated web/mobile UI, and release native store builds. No OTA shortcut or new mobile parity exception.

## Delivery sequence and acceptance

| Phase                                 | Deliverable                                                                                                                                                                            | Exit checks                                                                                                                                                      |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Contracts and infrastructure       | Pin/private-network SearXNG; shared server credentials; explicit discovery policy; schema additions for canonical identity, observations, account state, cache/work and budget ledger. | JSON health probe, secrets absent from assets/logs, migration tested on populated fixtures, additive DTOs, Exa disabled until durable budget enforcement exists. |
| 2. Retrieval and coordination         | Direct-first posting reads, coalesced SearXNG searches, bounded Lite/Contents fallback, cross-process cache/leases, fair queue and budget reservations.                                | Concurrent identical requests produce one external call; failure/zero-result/partial-engine semantics correct; budget survives restarts and races.               |
| 3. Unified persistence and scheduling | Backfill opportunity/dismissal/application associations; route ATS and web ingestion to one canonical owner; preserve legacy API adapters and schedules.                               | No lost dismissals/tracked jobs, no duplicate saves across entry points, timezone/DST behavior unchanged, safe retry after migration or worker interruption.     |
| 4. Scoring and UI parity              | Shared versioned scorer, freshness reconciliation, one feed on web/mobile, bulk review, provenance and unseen counts.                                                                  | Ranking benchmark reviewed; countries/remote/pay unknowns handled; existing installed clients work against new backend; web/native behavior tests pass.          |
| 5. Delivery and rollout               | Unified digest, operational metrics, staged deployment and native releases.                                                                                                            | Quiet notifications, empty-provider/budget-exhausted modes, rollback rehearsal, bounded live provider checks and updated guides/screenshots.                     |

Use unit tests for scoring, canonical identity and cache keys; database integration tests for leases, budget races,
backfill/idempotency and account deletion/export; daemon fixtures for complete/partial/capped scans; mocked HTTP
tests for provider errors, unsupported Lite options, SSRF/DNS/redirect protection and cancellation. Use focused web
and native tests for duplicate suppression, unknown fields and bulk review. Run DB suites through test:db, not skipped.

Before enabling the new feed, run bounded live checks on a dedicated test account: SearXNG JSON search, Exa Lite
regional search and one Contents read, with all Exa calls counted in the ledger. Include employer-hosted postings
from the historical coverage gap and a confirmed closed role. Do not use production-user resumes or applications.
Live probes must reserve their costs through the same durable budget code. Never expose probe keys, query content or result text in logs.

Monitor provider latency/error class, cache-hit rate, coalesced request count, unique active jobs, listing rejection
reasons, stale/closed jobs, relevance benchmark results, reserved/used Exa budget and digest duplicates. Record safe
operational metadata, not API keys, raw custom queries, page contents or user documents. A generic healthy container
does not establish that every source is succeeding.

Update the existing web-access contribution guide, job-search self-hosting guide, finding-roles guide, career
workspace reference, settings copy, environment examples and web/native screenshots as the implementation ships.
Revise the historical ATS no-go conclusion explicitly as superseded by the already-shipped ATS feed; retain its
coverage observations and limitations. Do not rewrite historical measurements as current provider benchmarks.

Roll out with a temporary server-owned cutover switch: shadow-compare canonical data/ranking first without duplicate
external requests or notices, then switch new clients to the unified feed. Rollback restores the prior UI and read
adapters while retaining additive schema, migrated review state and budget records. It must not resume a second
discovery producer or re-notify the backfill. Remove the temporary switch after web/native adoption and reconciliation.

## External references

- [Exa pricing](https://exa.ai/pricing): recurring allowance and unit rates, checked December 10, 2026.
- [Exa Search API](https://exa.ai/docs/reference/search): Lite options, country localization and index freshness.
- [SearXNG Search API](https://docs.searxng.org/dev/search_api.html): JSON format, query and language parameters.
- [SearXNG container installation](https://docs.searxng.org/admin/installation-docker.html): private deployment setup.
- [SearXNG limiter](https://docs.searxng.org/admin/searx.limiter.html): upstream throttling and CAPTCHA behavior.

## Implementation boundaries

The additive migration introduces cache/usage/budget/alias tables, posting evidence and legacy association/seen/consent fields. Historical opportunities remain private adapters; reconciliation is lazy and chunked rather than a bulk publication migration. Ranking snapshots last ten minutes and include pool/review/application/preference revisions. The feed is bounded to 200 candidates and 50 returned results; See all expands that bounded list, with no paginated cursor yet.

Provider coordination serializes searches with one-second spacing, allows two public readers, and opens a ten-minute circuit after three failures. Retry-After is bounded to one hour. Exa auth/quota failures suspend the source for a day; operators can recover credentials without resetting accumulated budget counters. Usage rows record maximum reservations rather than provider-confirmed settlements; uncertain requests remain charged. Cleanup removes at most 500 expired rows per category per daily run. Web rechecks process two due rows per tick, under active approved subscriptions.

Account-private associations deduplicate scheduled digests across canonical jobs. Existing in-app and optional verified-email notification delivery remain the owners. The new count is bounded to the returned feed and UTC today. Local-day count semantics, pagination and provider-reported settlement can be added without changing legacy contracts.

SearXNG is pinned and private in production Compose, with a loopback-only development port. Rollout configuration and rollback procedure are in [the deployment runbook](../runbooks/applicant-deployment.md#managed-discovery-rollout). Native changes require store builds; an Expo bundle is not device verification.
