# Changelog

## v1.3.2 (2026-12-28)

### Fixed
- **Show Only Currently Open Mail Tabs**: `discoverOutlookAccounts()` and the dashboard now display **only currently open (`online`) tabs** — closed accounts no longer linger in the Account Bar, Campaign Wizard, Popup, or Settings, and closing a tab immediately removes it via `tabs.onRemoved`.
- **Single Account per Mail Session (No Duplicate Zoho/Gmail Tabs)**: Replaced volatile `tab-<tabId>@host` fallback keys with deterministic session-scoped keys (`zoho-account@zoho.<region>`, `gmail-u<N>@mail.google.com`, `outlook-account@<host>`), automatically deduplicating multiple Zoho Workplace/Mail tabs across Chrome windows into **1 account**, cleaning up legacy `tab-*` zombies, and migrating saved campaigns & sender profiles seamlessly.
- **Zoho Mail Tab Priority & Email Detection**: Always prefers a live Zoho Mail (`mail.zoho.*`) tab over a Zoho Workplace Dashboard (`workplace.zoho.*`) tab when binding or sending, and expands Zoho email detection across `<meta>` tags, header selectors, and `localStorage`/`sessionStorage`.

## v1.3.1 (2026-12-28)

### Fixed
- **Zoho/Gmail Account Safety Check False Mismatch**: Synthetic placeholder addresses (`tab-<id>@workplace.zoho.com`) created before a tab's real email is detected are no longer passed as `expectedEmail` or allowed to trigger `ACCOUNT_MISMATCH` errors against the signed-in account.
- **Duplicate "Scan Tabs" Entries**: Deduplicated tab scanning by `tab.id` and purged stale/superseded `tab-<id>@...` placeholders from IndexedDB so a single open tab no longer accumulates multiple entries.

### Changed
- **Strict Firefox vs. Chrome Split**:
  - **Chrome build (`dist-chrome/`)**: strictly limited to **Gmail** and **Zoho Mail**.
  - **Firefox build (`dist/`)**: strictly limited to **Outlook**.
  - Enforced build-target provider isolation in both `accountRegistry.ts` and `content/index.ts`, and replaced hardcoded "Outlook"/"Firefox" UI/error strings with build-aware labels.

## v1.3.0 (2026-12-28)

### Added
- **Chrome Extension — MailMate for Gmail & Zoho Mail**: Dual-target build (`npm run build:all`) producing both Firefox (`dist/`) and Chrome MV3 (`dist-chrome/`) extensions with Gmail & Zoho Mail/Workplace automation.

## v1.2.0 (2026-12-27)

### Added
- **GitHub URL Support & Prompt-Driven Repository Scanning (Tailor Mode)**:
  - Accepts recipient GitHub profile or repository URLs across Quick Paste (auto-detected `GitHub URL` column), Excel/CSV column mapper, Manual Add, Resume/Doc extraction, and inline editable `GitHub URL` column in Stage 2 — with zero upfront scanning clutter.
  - Passes each recipient's `GitHub URL` into the AI prompt and lazily fetches public repositories + README highlights via the GitHub REST API **only when your Additional Prompt (or per-recipient note) asks to scan GitHub/repos** (plus a one-click **`+ Scan GitHub Repos`** quick chip, toggle for web-browsing models, and optional GitHub Personal Access Token in Settings for 5,000 req/hr).
- **Expanded N-Account Concurrency (3, 5, 10+ Simultaneous Outlook Accounts)**:
  - Disambiguated multi-tab account discovery per `tabId` so unhydrated background tabs never overwrite each other.
  - Added 1-click **`+ New Container`** button in the top Account Bar to create isolated Firefox Multi-Account Containers with Outlook Mail immediately, plus **`Pause All (N)`** for active multi-account queues.
  - Added **Multi-Account Sender Pools** in Step 1 (assign 1 or N Outlook accounts to a single campaign for concurrent atomic round-robin sending) and a configurable **Max Concurrent Outlook Accounts** slider (1–20, default 10) in Settings.

## v1.1.0 (2026-12-27)

### Added
- **Additional Prompt to AI Model (Tailor Mode)**: Dedicated prompt panel before tailoring with high-priority AI directives, quick-add style chips, reusable **Save / Load Prompt** presets, **Preview Exact Prompt** inspector, and *"Apply AI prompt even without bio/resume"* option.
- **Per-Recipient Extra Prompt**: Add one-off steering instructions for individual recipients inside the Tailor Mode Review/Edit panel (`Tailor with Note`).
- **Multi-Style Quick Paste & XPIKI AI Smart Parse**: Auto-detects TSV (Excel/Google Sheets with empty columns and multi-line cells), CSV, semicolon tables, Markdown/pipe tables, multi-space columns, Outlook/Gmail recipient lists, multi-line contact cards, JSON arrays, and freeform lines, with live column-role overrides and 5-row preview.

### Fixed & Improved
- **Outlook Web Fluent UI Automation**: Automatically switches from the `Message` ribbon tab back to `Home` to locate the **New mail** SplitButton, excludes dropdown/Schedule Send chevrons, and uses a verified 3-layer PeoplePicker insertion pipeline (`paste` → `execCommand` → `beforeinput/input`) to resolve `To`/`Cc`/`Bcc` recipient pills reliably.
- **Performance & Memory**: Throttled `MutationObserver` callbacks, eliminated full-DOM `span, div` scans, added immediate `ABORT_SEND` cancellation on Stop/Pause, stopped background polling while editing or when stopped, debounced IndexedDB writes, and paginated recipient tables (50 rows/page).

## v1.0.0 (2026-12-26)
- Initial Mozilla Firefox MV3 release of **MailMate for Outlook** with multi-account container isolation, background-tab sending, multi-format file/resume parsing, Normal & XPIKI Tailor modes, Individual/Bulk delivery, and Fixed/Random interval scheduling.
