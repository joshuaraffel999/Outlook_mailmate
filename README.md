# MailMate for Outlook (Mozilla Firefox Extension)

Automated personalized and bulk email campaigns for Outlook Web with:
- **Multi-Account Isolation**: Detects and separates multiple Outlook accounts in one Firefox browser (supports Firefox Multi-Account Containers via `contextualIdentities` and multiple Outlook domains/tabs), with per-account campaigns, sender profiles, daily limits, and independent parallel sending queues.
- **Uninterrupted Background Sending**: Continues sending silently on background Outlook tabs while you work in other tabs — zero focus stealing, zero system clipboard touching, dual keepalive Port + `browser.alarms` scheduler, and optional Dedicated Background Window mode.
- **Multi-Format Ingestion**: Manual input, quick paste, Excel (`.xlsx`, `.xls`), `.csv`, `.tsv`, `.txt`, `.md`, `.docx`, `.pdf`, and legacy `.doc`.
- **Normal Mode & AI Tailor Mode**: Template variables (`{{name}}`, `{{my_phone}}`, `{{my_email}}`, custom columns) or AI-tailored emails per person via **XPIKI (`https://api.xpiki.com/v1`)** with live model discovery.
- **Bulk vs. Individual & Interval Control**: Individual 1-to-1 or Bulk (BCC/To/CC with batch size), suggested presets or custom main intervals, fixed or randomized jitter spacing, and Draft-Only / Simulate dry-run modes.

## Build & Test

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Load in Mozilla Firefox

1. Run `npm run build` to generate the `dist/` folder.
2. Open `about:debugging#/runtime/this-firefox` in Mozilla Firefox.
3. Click **Load Temporary Add-on...** and select `dist/manifest.json`.
4. Open your Outlook account(s) in Firefox tabs (or separate **Firefox Multi-Account Containers**).
5. Click the **MailMate for Outlook** toolbar icon → **Open Manager**.
6. Go to **Settings & AI** to paste your `https://api.xpiki.com/v1` API key, load models, fill in each Outlook account's contact info (`{{my_phone}}`, `{{my_signature}}`), and click **Test Background Draft** to verify background-tab operation!
