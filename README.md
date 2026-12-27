# StockEase Manager (V1.2 — Ledger-Hardened Edition)

A zero-dependency, 100% offline inventory management web application built with HTML5, CSS3, Vanilla JavaScript, and Browser `localStorage`. Designed for data integrity, auditability, and direct `file://` usage without a backend or paid APIs.

## Key Features
- **Ledger-First Architecture:** Stock balances, category totals, and KPIs are derived from an immutable ledger (`OPENING_STOCK`, `STOCK_IN`, `STOCK_OUT`, `REVERSAL`).
- **Non-Destructive Reversals:** Reversing a transaction keeps the original entry intact and appends a linked reversal record with a required reason.
- **Floating-Point Safe Quantities:** Uses integer milliunit (`×1000`) arithmetic and strict 3-decimal validation to prevent rounding drift.
- **Chronological Balance Guard:** Protects against backdated entries causing negative running balances.
- **Offline Storage & Recovery:** Uses `localStorage` (`stockease_state_v1`), JSON backup/restore validation, and non-destructive corruption quarantine (`stockease_corrupt_backup_v1`).
- **Safe CSV Exports:** UTF-8 BOM and formula-injection escaping for Excel compatibility.
- **Display-Only Currency Switcher:** Defaults to `PKR` with symbol-only switching (`USD`, `EUR`, `GBP`, `AED`, `SAR`).
- **Light / Dark UI:** Responsive layout with dashboard KPIs, charts, and inline validation modals.

## Project Structure
- `index.html` — App shell and ordered `<script defer>` tags
- `css/styles.css` — Responsive design system and theme tokens
- `js/storage.js` — Persistence, schema checks, quarantine, and backup/restore
- `js/ledger.js` — Milliunit math, ledger rules, and balance/KPI recomputation
- `js/csv.js` — RFC 4180 + BOM + formula-safe CSV exports
- `js/ui.js` — XSS-safe rendering, modals, banners, and toasts
- `js/app.js` — State orchestration, demo seed data, and event handlers

## How to Run
1. Clone or download the project folder.
2. Open `index.html` directly in any modern browser (no server or build step required).