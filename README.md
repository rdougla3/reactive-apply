# Reactive Apply

<p align="center"><img src="apps/web/public/icon/light.svg" alt="Reactive Apply RA logo" width="144" /></p>

**Connect your inbox. Discover opportunities. Keep your job search moving.**

Reactive Apply extends [Reactive Resume](https://github.com/reactive-resume/reactive-resume) with email integration, built-in job discovery, and automated application tracking. It connects the work you prepare with the responses that arrive, instead of relying entirely on manual tracker updates.

## Start with your email

1. Create an account and open **Settings → Preferences → Mail sync and push alerts**.
2. Connect Gmail when enabled for your account, or connect an IMAP mailbox with an app password.
3. Save your target roles, locations, and preferences. Review matched jobs in **Today**.
4. Choose **Tailor & draft**, prepare your resume and cover letter, and apply with the employer.
5. Recognized receipt emails can move matching drafts to **Applied**. Interview invitations and assessments surface in **Today**. Confirm unmatched receipts before adding them.

Mailbox sync is periodic and depends on the background service. Classification can need correction; keep checking your mailbox for urgent messages. Finding a job does not submit an application, and reading a message does not send a reply. Email integration is optional.

## What comes from the original project

**Full credit goes to Amruth Pillai and the Reactive Resume contributors** for the original application: its resume editor, templates, document exports, application workspace, career tools, and the extensive infrastructure this fork builds on. Reactive Apply is an independent fork, not the official Reactive Resume service or an endorsement by its authors.

- [Original Reactive Resume repository](https://github.com/reactive-resume/reactive-resume)
- [Original project website](https://rxresu.me)
- [Upstream documentation](https://docs.rxresu.me)
- [Support the upstream project](https://opencollective.com/reactive-resume/donate)
- [MIT license and original copyright notice](LICENSE)

Reactive Apply adds Gmail/IMAP ingestion, receipt matching, employer-request triage, optional browser push alerts, direct ATS job discovery, ranked job recommendations, and an email-first setup experience. The supplied RA mark identifies this fork.

## Development and deployment

Node 26 and pnpm are pinned in `.nvmrc` and `package.json`. Existing `@reactive-resume/*` workspace names, database formats, and client compatibility identifiers remain in place.

```bash
pnpm install
pnpm dev
pnpm build:frontend
pnpm check:frontend
```

The hybrid deployment serves static assets through a Cloudflare frontend Worker and runs the backend, PostgreSQL, and outbound-only Python daemon on the home server. Pushes to this repository's `main` branch build and deploy the frontend Worker; rebuild the backend's web bundle for UI releases as described in the [deployment runbook](.agents/docs/runbooks/applicant-deployment.md).

See [development documentation](docs/contributing/development.mdx), [the deployment runbook](.agents/docs/runbooks/applicant-deployment.md), and [the source attribution notice](NOTICE.md).
