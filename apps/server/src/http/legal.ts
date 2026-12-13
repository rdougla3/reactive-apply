const LEGAL_HEADERS: Record<string, string> = {
	"Content-Type": "text/html; charset=utf-8",
	"Cache-Control": "public, max-age=3600",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
	"Content-Security-Policy":
		"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function legalShell(title: string, bodyHtml: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} — Reactive Apply</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    line-height: 1.65;
    padding: 3rem 1.25rem 5rem;
    background: #f8fafc;
    color: #0f172a;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #0b0f19; color: #e2e8f0; }
    a { color: #60a5fa; }
    .card { background: #131a2a !important; border-color: #243049 !important; }
  }
  main { max-width: 46rem; margin: 0 auto; }
  .card {
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 1rem;
    padding: 2rem 2.25rem;
  }
  h1 { margin-top: 0; font-size: 1.85rem; letter-spacing: -0.02em; }
  h2 { margin-top: 1.75rem; font-size: 1.15rem; }
  p, li { font-size: 0.96rem; }
  nav { margin-bottom: 1.25rem; font-size: 0.9rem; }
</style>
</head>
<body>
  <main>
    <nav><a href="/">&larr; Back to Reactive Apply</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a></nav>
    <article class="card">
      ${bodyHtml}
      <h2>Open-source attribution</h2><p>Reactive Apply is an independent fork of <a href="https://github.com/reactive-resume/reactive-resume">Reactive Resume</a>, created by Amruth Pillai and developed by its contributors. The original resume editor, templates, exports, and career workspace are their work. The original MIT license and copyright notice are preserved.</p>
    </article>
  </main>
</body>
</html>`;
}

export function handlePrivacyPolicy(): Response {
	return new Response(
		legalShell(
			"Privacy Policy",
			`<h1>Privacy Policy</h1>
<p><strong>Effective Date:</strong> December 8, 2026</p>
<p>Reactive Apply (<code>applicant.observalabs.link</code>) helps job seekers organize applications, tailor resumes and cover letters, and track application status updates while protecting Personal Identifiable Information (PII).</p>
<h2>1. Data We Collect &amp; How It Is Protected</h2>
<ul>
  <li><strong>Account Identity:</strong> Email address and display name via Email/Password or Google Sign-In (<code>openid email profile</code>).</li>
  <li><strong>Resumes, Cover Letters &amp; Credentials:</strong> Stored with AES-256-GCM authenticated encryption at rest. Optional Bring-Your-Own-Key (BYOK) AI provider keys may be kept strictly in your browser or saved encrypted to your account.</li>
  <li><strong>Optional Hosted Link Hub:</strong> Records aggregate open and link-click counts per application referral token without storing visitor IP addresses or tracking cookies.</li>
</ul>
<h2>2. Google Workspace / Gmail API Limited Use Disclosure</h2>
<p>Connecting Gmail (<code>https://www.googleapis.com/auth/gmail.readonly</code>) is optional and requested incrementally only when you explicitly connect a mailbox. Reactive Apply's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/workspace/workspace-api-user-data-policy" rel="noopener noreferrer">Google Workspace API User Data and Developer Policy</a>, including the Limited Use requirements:</p>
<ul>
  <li>Inbox queries are restricted to recruitment and job-application status messages.</li>
  <li><strong>Zero Raw Email Retention:</strong> Raw email bodies and attachments are processed ephemerally in memory to classify application receipts, rejections, and interview/assessment inquiries, and are immediately discarded.</li>
  <li>Gmail data is never sold, used for advertising, or used to train generalized AI/ML models.</li>
</ul>
<h2>3. Optional Browser Capture Extension</h2>
<p>The Reactive Apply browser extension uses only <code>activeTab</code> and <code>scripting</code> permissions and runs strictly when you click the extension toolbar button on a page you choose:</p>
<ul>
  <li><strong>On-Click Job Posting Capture Only:</strong> Reads bounded posting fields from the active page (cleaned job URL, role title, company, location, and structured job description or your explicitly selected visible text) and ignores cookies, credentials, hidden elements, and form inputs.</li>
  <li><strong>No Extension Storage or Background Tracking:</strong> The extension stores no personal data, browsing history, or credentials and makes no background network requests.</li>
  <li><strong>User-Reviewed Handoff:</strong> Captured posting fields are passed to your browser tab on <code>applicant.observalabs.link</code> via a client-side URL fragment (never sent in HTTP requests or <code>Referer</code> headers) and are saved to your account only after you review and confirm them.</li>
</ul>
<h2>4. Data Export &amp; Deletion</h2>
<p>You may export all of your account data or permanently delete your account and revoke connected OAuth tokens at any time from Settings &rarr; Account.</p>`,
		),
		{ status: 200, headers: LEGAL_HEADERS },
	);
}

export function handleTermsOfService(): Response {
	return new Response(
		legalShell(
			"Terms of Service",
			`<h1>Terms of Service</h1>
<p><strong>Effective Date:</strong> December 8, 2026</p>
<h2>1. Use of Service</h2>
<p>Reactive Apply provides tools for authoring resumes and cover letters, tracking job applications, and managing personal career links. You retain full ownership of all resumes, cover letters, and career content you create or upload.</p>
<h2>2. User Responsibilities &amp; BYOK AI Keys</h2>
<p>When configuring Bring-Your-Own-Key (BYOK) AI connections, usage is governed by your agreement with your selected AI provider. You are responsible for reviewing generated cover letters, resumes, and application packets for accuracy prior to submitting them to employers.</p>
<h2>3. Acceptable Use</h2>
<p>You agree not to misuse public Link Hub pages, attempt unauthorized access to other accounts, or upload unlawful content. We may suspend accounts that abuse system resources or violate these terms.</p>
<h2>4. Disclaimer &amp; Termination</h2>
<p>The service is provided "as is" without warranties of employment outcomes or uninterrupted availability. You may terminate your account and delete all stored records at any time from Settings.</p>`,
		),
		{ status: 200, headers: LEGAL_HEADERS },
	);
}
