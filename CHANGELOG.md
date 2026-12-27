# Changelog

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
