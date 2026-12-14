# Chrome Web Store Listing — Reactive Apply

Ready-to-paste metadata, descriptions, permission justifications, privacy disclosures, and upload instructions for publishing the **Reactive Apply** Chrome extension (`tooling/capture/`).

- **Uploadable CWS Package (`.zip`)**: `tooling/capture/dist/reactive-apply-chrome-webstore-v1.3.1.zip`
- **Store Graphics Directory**: `tooling/capture/dist/store-assets/`
- **Rebuild Package Command**: `pnpm exec vp run @reactive-resume/tooling#capture:build`

---

## Store Listing

### Extension Name

<!-- Must match "name" in manifest.json. Max 75 characters. -->

Reactive Apply

### Short Description

<!-- Must match "description" in manifest.json. Max 132 characters. Plain text only. -->

Capture a job posting and review it in Reactive Apply.

_(54 / 132 characters)_

### Detailed Description

<!-- Copy and paste the plain text below directly into the Chrome Web Store "Description" box.
     Chrome Web Store descriptions do NOT render Markdown or HTML. -->

```text
Save job postings from across the web into your Reactive Apply workspace in one click—without manual copy-and-paste or always-on website access.

When you find a role worth tracking or applying to, click the Reactive Apply toolbar button and choose "Capture this posting." Reactive Apply opens a pre-filled review screen with the role title, company name, location, job link, and posting description ready for you to check, edit, and save.

KEY FEATURES

• One-click job capture: Pulls the role title, company, location, clean job link, and posting description from job boards and company career pages.
• Highlight-to-capture fallback: On custom career pages without structured job details, highlight the posting text you want to keep and click capture—the extension never scrapes unrelated page menus, chats, or forms.
• Review before saving: Every captured posting opens as an editable draft in Reactive Apply so you can verify details, detect duplicates, or immediately tailor a resume and cover letter for the role.
• Clean job links: Automatically strips tracking and session parameters while keeping the job identifier intact.
• Light and dark mode interface: Adapts automatically to your system appearance preferences.

HOW IT WORKS

1. Sign in to your Reactive Apply account at https://applicant.observalabs.link in Chrome.
2. Open an individual job posting on a job board or employer career site.
3. Click the Reactive Apply icon in your Chrome toolbar and select "Capture this posting" (if a page uses a custom layout, select the job description text first).
4. Review the pre-filled fields in Reactive Apply and click "Save job."

PRIVACY BY DESIGN

• Runs only when you click: The extension uses zero background monitoring and requests no permanent permission to read websites while you browse.
• No extension data storage: No browsing history, cookies, passwords, form entries, or captured postings are stored inside the extension.
• Nothing saved without your confirmation: Captured job details stay in your browser tab until you review and save them to your Reactive Apply account.

SUPPORT & OPEN SOURCE

Reactive Apply is open-source software. For questions, bug reports, or self-hosting documentation, visit:
https://github.com/rdougla3/reactive-apply
```

### Category

<!-- Primary CWS category -->

Productivity (Workflow & Planning)

### Language

English

---

## URLs (Store Listing & Account Tabs)

- **Official URL / Homepage**: `https://applicant.observalabs.link`
- **Support URL**: `https://github.com/rdougla3/reactive-apply/issues`
- **Privacy Policy URL**: `https://applicant.observalabs.link/privacy` _(ensure the updated `/privacy` route in `apps/server/src/http/legal.ts` is deployed live before submitting)_

---

## Graphics & Assets

All upload-ready graphics are generated in `tooling/capture/dist/store-assets/` (24-bit RGB PNG without alpha for screenshots and promo tiles, and 128×128 RGBA PNG with 96×96 artwork + 16px transparent padding for the store icon):

| Asset                                          | Dimensions                      | Required    | File Path                                                                     | Status   |
| ---------------------------------------------- | ------------------------------- | ----------- | ----------------------------------------------------------------------------- | -------- |
| Store Icon                                     | 128×128 PNG                     | Yes         | `tooling/capture/dist/store-assets/store-icon-128x128.png`                    | Ready    |
| Screenshot 1 (Capture popup on posting)        | 1280×800 PNG (24-bit, no alpha) | Yes (min 1) | `tooling/capture/dist/store-assets/screenshot-1-capture-popup-1280x800.png`   | Ready    |
| Screenshot 2 (Review & Save in Reactive Apply) | 1280×800 PNG (24-bit, no alpha) | Recommended | `tooling/capture/dist/store-assets/screenshot-2-review-and-save-1280x800.png` | Ready    |
| Small Promo Tile                               | 440×280 PNG (24-bit, no alpha)  | Optional    | `tooling/capture/dist/store-assets/promo-small-440x280.png`                   | Ready    |
| Marquee Promo Tile                             | 1400×560 PNG                    | Optional    | —                                                                             | Optional |

---

## Privacy Practices Tab (Copy-Paste Answers)

### Single Purpose Description

```text
Captures job posting details from the current web page when clicked so the user can review and save the job to their Reactive Apply application tracker.
```

### Permissions Justification

| Permission  | Copy-Paste Justification                                                                                                                                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activeTab` | Grants temporary access to the currently active tab strictly when the user clicks the Reactive Apply toolbar icon and selects "Capture this posting." This allows the extension to read the job posting URL, role title, company, location, and job description on that single page without requesting persistent host permissions across websites. |
| `scripting` | Executes the bundled posting-capture script in the active tab's isolated world strictly upon user click to extract structured job posting fields (or the user's highlighted visible posting text) and open them for review in Reactive Apply.                                                                                                       |

### Host Permissions

None (`host_permissions` and `optional_host_permissions` are intentionally omitted so users receive zero install-time site-access warnings and review is fast-tracked).

### Remote Code Disclosure

- **Are you using remote code?** Select: **No, I am not using Remote code.**
- _Justification (if prompted)_: All JavaScript (`popup.js`, `content.js`, `form-fill.js`), stylesheets, icons, and fonts (`Figtree`, `Instrument Serif`) are bundled locally inside the extension archive. No external scripts or `eval()` calls are used.

---

## Privacy & Data Use Disclosures

### Data Collected / Handled

Check **only** `Website content` in the Chrome Web Store Privacy Practices questionnaire:

- [ ] **Personally identifiable information** — Not collected by the extension
- [ ] **Health information** — Not collected
- [ ] **Financial and payment information** — Not collected
- [ ] **Authentication information** — Not collected (the extension never reads cookies, tokens, or password fields)
- [ ] **Personal communications** — Not collected
- [ ] **Location** — Not collected
- [ ] **Web history** — Not collected (no background browsing or tab history is accessed; only the single job posting URL that the user explicitly clicks to capture is passed into their review draft)
- [ ] **User activity** — Not collected
- [x] **Website content** — Collected strictly on user click: extracts only the job posting title, company, location, cleaned posting URL, and job description (or user-highlighted visible posting text) from the active tab, passing it via a client-side URL fragment to `https://applicant.observalabs.link` so the user can review and optionally save the job to their account.

### Data Use Certifications (Check All 3 in Dashboard)

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

---

## Step-by-Step Submission Instructions

1. **Deploy Updated Privacy Policy First**:
   Ensure the updated `/privacy` page (`apps/server/src/http/legal.ts`, containing Section 3 _"Optional Browser Capture Extension"_) is deployed live at `https://applicant.observalabs.link/privacy` so the Chrome Web Store reviewer sees an exact match with the Data Use form.
2. **Open Chrome Web Store Developer Dashboard**:
   Sign in at `https://chrome.google.com/webstore/devconsole` (one-time $5 developer registration fee if this is your first Chrome extension; verify your developer contact email under **Account**).
3. **Upload Extension Archive**:
   Click **New Item** and upload:
   `tooling/capture/dist/reactive-apply-chrome-webstore-v1.3.1.zip`
4. **Complete Store Listing Tab**:
   - Paste **Detailed Description**, select **Category → Productivity**, and select **Language → English**.
   - Upload `store-icon-128x128.png`, `screenshot-1-capture-popup-1280x800.png`, `screenshot-2-review-and-save-1280x800.png`, and `promo-small-440x280.png` from `tooling/capture/dist/store-assets/`.
   - Fill **Official URL** (`https://applicant.observalabs.link`) and **Support URL** (`https://github.com/rdougla3/reactive-apply/issues`).
5. **Complete Privacy Practices Tab**:
   - Paste **Single Purpose Description** and the `activeTab` + `scripting` **Permissions Justifications** above.
   - Select **No, I am not using Remote code**.
   - Check **Website content** under Data Usage, check all **3 Data Use Certifications**, and confirm `https://applicant.observalabs.link/privacy` is set under your Developer Account **Privacy Policy URL**.
6. **Distribution & Submit**:
   - Set **Visibility → Public** (or **Unlisted** if testing first) and **Distribution → All regions**.
   - Click **Submit for Review** (extensions using only `activeTab` + `scripting` with zero host permissions and no remote code typically clear review within 1–3 business days).
7. **Post-Approval In-App Link (Optional Follow-Up)**:
   Once published and assigned its permanent Chrome Web Store URL (`https://chromewebstore.google.com/detail/reactive-apply/<extension-id>`), you can optionally update the `"browser helper"` link in `apps/web/src/features/applications/components/add-application-dialog.tsx` to point directly to the Chrome Web Store listing for one-click installation.

---

## Version History

### 1.3.1 (2026-12-13)

- Fixed toolbar popup sizing so the popover always opens at its full 336px width instead of clamping to Chrome's initial narrow popup viewport.

### 1.3.0

- Initial Chrome Web Store release of Reactive Apply job posting capture extension.
- Added full Manifest V3 icon suite (`16`, `32`, `48`, `128`), minimized permissions to `activeTab` + `scripting`, and removed unused/non-Chrome manifest keys for zero-warning Chrome Web Store validation.
