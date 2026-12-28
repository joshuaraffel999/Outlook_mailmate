# MailMate (Firefox Outlook & Chrome Gmail / Zoho Mail)

Automated personalized and bulk email campaigns built from a single codebase for two browser targets:
- **Firefox (`dist/`) — MailMate for Outlook**: Multi-account Outlook Web automation with Firefox Multi-Account Containers (`contextualIdentities`).
- **Chrome (`dist-chrome/`) — MailMate for Gmail & Zoho Mail**: Multi-account Gmail (`/mail/u/0`, `/mail/u/1`, ...) and Zoho Mail / Zoho Workplace automation via Chrome MV3 Service Worker.

## Features
- **Multi-Account Isolation & N-Account Concurrency**: Detects and separates multiple mail accounts simultaneously (up to 20 concurrent accounts) with per-account sender profiles, daily limits, Multi-Account Sender Pools, and independent parallel queues.
- **Uninterrupted Background Sending**: Continues sending silently on background mail tabs while you work in other tabs — zero focus stealing, zero system clipboard touching, dual keepalive Port + `alarms` scheduler, and optional Dedicated Background Window mode.
- **Multi-Format Ingestion**: Manual input, multi-style Quick Paste with column-role mapping, Excel (`.xlsx`, `.xls`), `.csv`, `.tsv`, `.txt`, `.md`, `.docx`, `.pdf`, and legacy `.doc`.
- **Normal Mode & AI Tailor Mode**: Template variables (`{{name}}`, `{{my_phone}}`, `{{my_email}}`, custom columns) or AI-tailored emails per person via **XPIKI (`https://api.xpiki.com/v1`)** with live model discovery, Additional Prompt to AI Model, and prompt-driven GitHub repository scanning.
- **Bulk vs. Individual & Interval Control**: Individual 1-to-1 or Bulk (BCC/To/CC with batch size), suggested presets or custom main intervals, fixed or randomized jitter spacing, and Draft-Only / Simulate dry-run modes.

## Build & Test

```bash
npm install
npm run typecheck
npm test
npm run build:all      # builds both Firefox (dist/) and Chrome (dist-chrome/)
# or individually:
npm run build:firefox  # dist/
npm run build:chrome   # dist-chrome/
```

## Load in Mozilla Firefox (Outlook)

1. Run `npm run build:firefox` (or download and extract `mailmate-for-outlook-v1.3.0-firefox.zip` from Releases).
2. Open `about:debugging#/runtime/this-firefox` in Mozilla Firefox.
3. Click **Load Temporary Add-on...** and select `manifest.json` (or the `.xpi` file).
4. Open your Outlook account(s) in Firefox tabs or separate **Firefox Multi-Account Containers**.
5. Click the **MailMate for Outlook** toolbar icon → **Open Manager**.

## Load in Google Chrome (Gmail & Zoho Mail)

1. Run `npm run build:chrome` (or download and extract `mailmate-gmail-zoho-v1.3.0-chrome.zip` from Releases).
2. Open `chrome://extensions` in Google Chrome and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist-chrome` folder (or the extracted release folder).
4. Open your Gmail (`mail.google.com`) and/or Zoho Mail / Zoho Workplace tabs in Chrome, then click **Scan Tabs** in the MailMate dashboard.
5. Configure your XPIKI API key and sender contact info under **Settings & AI**, and run **Test Background Draft** to verify background-tab operation.
