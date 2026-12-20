# Oweful OS — AI-first CRM prototype

A modern CRM and "who owes me" tracker with a built-in Jarvis assistant you can type or talk to.
It's an installable app (PWA): open it on a phone and tap **Add to Home Screen**.

Live path once deployed: `/oweful/` · API: `POST /api/os`

## What's in it

| Area | Features |
|---|---|
| **Goals** | Goals **auto-tracked from real data** (income, commission, collections, cash, pipeline, deals won, savings) or manual; progress ring, pace bar (where you are vs. where you should be today), required-per-week, milestones, daily check-in streaks, ✦ Plan it (Jarvis builds a weekly plan and creates the tasks), ✦ Coach |
| **Money** | Cash balance, this month's net, **runway**, **90-day cash forecast** (balance + expected collections + weighted deals + weighted commissions − spend), 6-month cashflow chart, **what-if sliders** (spending, on-time payment, win rate) that recalculate live, budgets with month-end projection, quick-add transactions with category filters. Paid invoices and paid broker deals book themselves as income |
| **Brokering** | Listings (supply) × buyer requests (demand) → **auto-scored matches with reasons**, one-click deal creation, ✦ intro emails, 7-stage deal board (drag or tap → next), commission calculator with co-broker split, commission pipeline and weighted forecast |
| **Today** | KPIs (owed, overdue, open + weighted pipeline, collected this month), one-tap AI briefing, ranked **next best actions** (overdue money → tasks due → stalled deals → contacts going cold), activity feed |
| **Pipeline** | Drag-and-drop kanban, stage totals, stale-deal flags (idle 7+ days), AI pipeline review |
| **Invoices** | Invoices with open / overdue / paid status and days late, reminder count, one-tap AI-drafted reminders (they get firmer each time), mark paid |
| **Contacts** | Search, **relationship health score** (recency, overdue money, deal momentum), weakest relationships first |
| **Tasks** | Due dates, priority, overdue flags |
| **Jarvis** | Natural language that reads *and changes* your data ("Maya paid", "add a $5k deal with Leo", "remind me Friday to call Sam"), drafts emails, voice input (mic or hold Space), read-aloud replies, ⌘K from anywhere, works offline for basic questions |
| **App** | Installable on iOS/Android/desktop, offline app shell, light/dark mode, phone layout, JSON export/import |

## How Jarvis works

```
browser ──(chat + workspace snapshot)──► /api/os ──► Claude (tools)
   ▲                                         │  tool calls run oweful/ops.js
   └──────(reply + updated workspace)────────┘  on a server-side copy
```

`ops.js` is the single source of truth for every change. The UI buttons and Jarvis's
tools call the same operations, so they always agree. Deleting a record requires the user's
confirmation in chat.

## Run / deploy

Same Netlify site as Relay. Set `ANTHROPIC_API_KEY` in Netlify. Optional settings:
`OWEFUL_MODEL` (default `claude-opus-5-5`) and `OWEFUL_EFFORT` (`low` / `medium` / `high`,
default `medium`). Server-side refusal fallback is enabled (`fallbacks: "default"`).

Rough running cost: about $0.01–0.04 per Jarvis request with the demo-sized workspace.
`OWEFUL_EFFORT=low` or `OWEFUL_MODEL=claude-sonnet-5-5` reduces it further.

## Prototype limits (next steps, in priority order)

1. **Accounts + cloud database.** Data currently lives in the browser (localStorage).
   Next: Supabase (Postgres + auth), with workspace JSON → tables.
2. **Real sending.** Email reminders via Resend (already used by `lead.js`), and Stripe payment links on invoices.
3. **Integrations.** Gmail/Calendar sync to auto-log interactions; bank/Stripe webhooks to auto-mark paid.
4. **Native wrap.** Capacitor for App Store / Play Store builds and push notifications.
