/* ═══════════════════════════════════════════════════════════
   Oweful OS — data engine (shared by browser + AI backend)
   One set of pure operations over a plain JSON workspace:
   contacts, deals, invoices (money owed to you), tasks, activity.
   The browser uses it for manual edits; the /api/os function runs the
   same ops when the AI assistant calls tools, so both paths agree.
   ═══════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OwefulOps = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"];
  const DAY = 86400000;

  function uid(prefix) {
    return prefix + "_" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
  }
  function today() { return new Date().toISOString().slice(0, 10); }
  function addDays(iso, n) { return new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / DAY); }
  function money(n) { return "$" + Math.round(Number(n) || 0).toLocaleString("en-US"); }
  function str(v, max) { return String(v == null ? "" : v).trim().slice(0, max || 500); }
  function num(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0; }
  function isoOr(v, fallback) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? v : fallback; }

  function empty() {
    return { version: 2, contacts: [], deals: [], invoices: [], tasks: [], activity: [],
      transactions: [], budgets: [], listings: [], requests: [], brokerDeals: [], goals: [], settings: { openingBalance: 0 } };
  }

  function normalize(ws) {
    const base = empty();
    if (!ws || typeof ws !== "object") return base;
    for (const k of ["contacts", "deals", "invoices", "tasks", "activity", "transactions", "budgets", "listings", "requests", "brokerDeals", "goals"]) {
      base[k] = Array.isArray(ws[k]) ? ws[k].slice(0, 5000) : [];
    }
    base.settings = Object.assign({ openingBalance: 0 }, ws.settings && typeof ws.settings === "object" ? ws.settings : {});
    base.settings.openingBalance = Number(base.settings.openingBalance) || 0;
    return base;
  }

  // ── lookups ──────────────────────────────────────────────
  function findContact(ws, ref) {
    if (!ref) return null;
    const r = String(ref).toLowerCase().trim();
    return ws.contacts.find((c) => c.id === ref) ||
      ws.contacts.find((c) => c.name.toLowerCase() === r) ||
      ws.contacts.find((c) => (c.company || "").toLowerCase() === r) ||
      ws.contacts.find((c) => c.name.toLowerCase().includes(r) || (c.company || "").toLowerCase().includes(r)) ||
      null;
  }
  function byId(list, id) { return list.find((x) => x.id === id) || null; }
  function contactName(ws, id) { const c = byId(ws.contacts, id); return c ? c.name : "Unknown"; }

  function log(ws, text, contactId) {
    ws.activity.unshift({ id: uid("act"), at: new Date().toISOString(), text: str(text, 300), contactId: contactId || null });
    ws.activity = ws.activity.slice(0, 300);
  }

  // ── derived intelligence ─────────────────────────────────
  function invoiceStatus(inv, now) {
    if (inv.paidAt) return "paid";
    const d = daysBetween(inv.dueDate, now || today());
    return d > 0 ? "overdue" : "open";
  }

  // 0–100: recency of touch, overdue money, open pipeline momentum
  function healthScore(ws, contact, now) {
    now = now || today();
    let score = 70;
    const since = contact.lastContact ? daysBetween(contact.lastContact, now) : 60;
    score -= Math.min(40, Math.max(0, since - 7));
    const invs = ws.invoices.filter((i) => i.contactId === contact.id);
    for (const i of invs) {
      if (invoiceStatus(i, now) === "overdue") score -= Math.min(25, 5 + daysBetween(i.dueDate, now) / 2);
      if (i.paidAt) score += 3;
    }
    const deals = ws.deals.filter((d) => d.contactId === contact.id);
    if (deals.some((d) => d.stage === "won")) score += 10;
    if (deals.some((d) => !["won", "lost"].includes(d.stage))) score += 5;
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  function metrics(ws, now) {
    now = now || today();
    const open = ws.deals.filter((d) => !["won", "lost"].includes(d.stage));
    const weights = { lead: 0.1, qualified: 0.25, proposal: 0.5, negotiation: 0.75 };
    const unpaid = ws.invoices.filter((i) => !i.paidAt);
    const overdue = unpaid.filter((i) => invoiceStatus(i, now) === "overdue");
    const monthStart = now.slice(0, 8) + "01";
    return {
      pipeline: open.reduce((s, d) => s + d.value, 0),
      weighted: open.reduce((s, d) => s + d.value * (weights[d.stage] || 0), 0),
      owed: unpaid.reduce((s, i) => s + i.amount, 0),
      overdue: overdue.reduce((s, i) => s + i.amount, 0),
      overdueCount: overdue.length,
      collectedThisMonth: ws.invoices.filter((i) => i.paidAt && i.paidAt >= monthStart).reduce((s, i) => s + i.amount, 0),
      wonThisMonth: ws.deals.filter((d) => d.stage === "won" && (d.closedAt || "") >= monthStart).reduce((s, d) => s + d.value, 0),
      tasksDue: ws.tasks.filter((t) => !t.done && t.dueDate <= now).length,
      openDeals: open.length,
      contacts: ws.contacts.length,
    };
  }

  // rule-based "what should I do next" — instant, free, works offline
  function nextActions(ws, now) {
    now = now || today();
    const out = [];
    for (const i of ws.invoices) {
      if (invoiceStatus(i, now) !== "overdue") continue;
      const late = daysBetween(i.dueDate, now);
      out.push({ kind: "collect", weight: 30000 + i.amount * (1 + late / 30), contactId: i.contactId, invoiceId: i.id,
        text: `Chase ${contactName(ws, i.contactId)} — ${money(i.amount)} is ${late} day${late === 1 ? "" : "s"} overdue` });
    }
    for (const d of ws.deals) {
      if (["won", "lost"].includes(d.stage)) continue;
      const idle = daysBetween(d.updatedAt || d.createdAt, now);
      if (idle >= 7) out.push({ kind: "deal", weight: 10000 + Math.min(d.value, 50000) / 10 + idle, contactId: d.contactId, dealId: d.id,
        text: `“${d.title}” (${money(d.value)}) has been in ${d.stage} for ${idle} days — nudge it forward` });
    }
    for (const c of ws.contacts) {
      const since = c.lastContact ? daysBetween(c.lastContact, now) : null;
      if (since !== null && since >= 21) out.push({ kind: "touch", weight: 1000 + since, contactId: c.id,
        text: `You haven't talked to ${c.name} in ${since} days` });
    }
    for (const t of ws.tasks) {
      if (!t.done && t.dueDate <= now) out.push({ kind: "task", weight: t.priority === "high" ? 25000 : 20000, taskId: t.id, contactId: t.contactId,
        text: `${t.dueDate < now ? "Overdue" : "Due today"}: ${t.title}` });
    }
    for (const g of ws.goals) {
      const p = goalProgress(ws, g, now);
      if (p.status === "behind") out.push({ kind: "goal", weight: 15000 + (1 - p.pct) * 1000, goalId: g.id,
        text: `Goal “${g.title}” is behind pace — ${p.perWeekText} needed per week` });
    }
    const bm = matches(ws).filter((m) => !m.linked)[0];
    if (bm) out.push({ kind: "match", weight: 12000 + bm.score * 10, listingId: bm.listing.id, requestId: bm.request.id,
      text: `New match (${bm.score}%): “${bm.listing.title}” fits ${bm.request.title}` });
    for (const d of ws.brokerDeals) {
      if (["paid", "dead"].includes(d.stage)) continue;
      const idle = daysBetween(d.updatedAt || d.createdAt, now);
      if (idle >= 7) out.push({ kind: "broker", weight: 11000 + commissionOf(d) / 5, brokerDealId: d.id,
        text: `Broker deal “${d.title}” (${money(commissionOf(d))} commission) idle ${idle} days in ${d.stage}` });
    }
    return out.sort((a, b) => b.weight - a.weight).slice(0, 10);
  }

  // ── mutations (each returns a short human-readable result) ──
  const ops = {
    create_contact(ws, a) {
      const name = str(a.name, 120);
      if (!name) throw new Error("name is required");
      const existing = ws.contacts.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (existing) return { ok: true, id: existing.id, result: `${name} already exists (${existing.id})` };
      const c = { id: uid("con"), name, company: str(a.company, 120), email: str(a.email, 160), phone: str(a.phone, 40),
        tags: Array.isArray(a.tags) ? a.tags.map((t) => str(t, 30)).filter(Boolean).slice(0, 8) : [],
        notes: str(a.notes, 2000), createdAt: today(), lastContact: isoOr(a.lastContact, today()) };
      ws.contacts.push(c);
      log(ws, `Added contact ${name}`, c.id);
      return { ok: true, id: c.id, result: `Created contact ${name} (${c.id})` };
    },
    update_contact(ws, a) {
      const c = findContact(ws, a.contact);
      if (!c) throw new Error(`no contact matching "${a.contact}"`);
      for (const k of ["company", "email", "phone"]) if (a[k] != null && a[k] !== "") c[k] = str(a[k], 160);
      if (a.notes) c.notes = (c.notes ? c.notes + "\n" : "") + str(a.notes, 2000);
      if (Array.isArray(a.tags)) c.tags = Array.from(new Set(c.tags.concat(a.tags.map((t) => str(t, 30))))).slice(0, 12);
      if (a.touched) c.lastContact = today();
      log(ws, `Updated ${c.name}`, c.id);
      return { ok: true, id: c.id, result: `Updated ${c.name}` };
    },
    log_interaction(ws, a) {
      const c = findContact(ws, a.contact);
      if (!c) throw new Error(`no contact matching "${a.contact}"`);
      c.lastContact = isoOr(a.date, today());
      log(ws, `${str(a.channel, 20) || "Note"} with ${c.name}: ${str(a.summary, 250)}`, c.id);
      return { ok: true, id: c.id, result: `Logged interaction with ${c.name}` };
    },
    create_deal(ws, a) {
      const c = findContact(ws, a.contact);
      if (!c) throw new Error(`no contact matching "${a.contact}" — create the contact first`);
      const stage = STAGES.includes(a.stage) ? a.stage : "lead";
      const d = { id: uid("deal"), title: str(a.title, 140) || `${c.company || c.name} deal`, contactId: c.id,
        value: num(a.value), stage, createdAt: today(), updatedAt: today(),
        closedAt: stage === "won" ? today() : null, expectedClose: isoOr(a.expectedClose, null) };
      ws.deals.push(d);
      log(ws, `New deal “${d.title}” ${money(d.value)} (${stage})`, c.id);
      return { ok: true, id: d.id, result: `Created deal “${d.title}” for ${money(d.value)} at ${stage} (${d.id})` };
    },
    move_deal(ws, a) {
      const d = byId(ws.deals, a.deal) || ws.deals.find((x) => x.title.toLowerCase().includes(String(a.deal || "").toLowerCase()));
      if (!d) throw new Error(`no deal matching "${a.deal}"`);
      if (!STAGES.includes(a.stage)) throw new Error(`stage must be one of ${STAGES.join(", ")}`);
      d.stage = a.stage; d.updatedAt = today();
      if (a.stage === "won") d.closedAt = today();
      if (a.value != null && a.value !== "") d.value = num(a.value);
      log(ws, `Moved “${d.title}” to ${a.stage}`, d.contactId);
      return { ok: true, id: d.id, result: `“${d.title}” is now ${a.stage}` };
    },
    create_invoice(ws, a) {
      const c = findContact(ws, a.contact);
      if (!c) throw new Error(`no contact matching "${a.contact}" — create the contact first`);
      const amount = num(a.amount);
      if (!amount) throw new Error("amount must be greater than 0");
      const inv = { id: uid("inv"), number: "INV-" + String(1001 + ws.invoices.length), contactId: c.id, amount,
        description: str(a.description, 200), issuedAt: today(), dueDate: isoOr(a.dueDate, addDays(today(), 14)),
        paidAt: null, reminders: 0 };
      ws.invoices.push(inv);
      log(ws, `Invoice ${inv.number} ${money(amount)} to ${c.name}, due ${inv.dueDate}`, c.id);
      return { ok: true, id: inv.id, result: `Created ${inv.number} for ${money(amount)} to ${c.name}, due ${inv.dueDate}` };
    },
    mark_paid(ws, a) {
      const inv = byId(ws.invoices, a.invoice) || ws.invoices.find((i) => i.number.toLowerCase() === String(a.invoice || "").toLowerCase());
      if (!inv) throw new Error(`no invoice matching "${a.invoice}"`);
      inv.paidAt = isoOr(a.date, today());
      const c = byId(ws.contacts, inv.contactId); if (c) c.lastContact = today();
      log(ws, `${inv.number} paid — ${money(inv.amount)} collected`, inv.contactId);
      ws.transactions.push({ id: uid("txn"), date: inv.paidAt, type: "income", amount: inv.amount, category: "Client work",
        note: `${inv.number} — ${contactName(ws, inv.contactId)}`, source: inv.id });
      return { ok: true, id: inv.id, result: `${inv.number} marked paid (${money(inv.amount)})` };
    },
    record_reminder(ws, a) {
      const inv = byId(ws.invoices, a.invoice) || ws.invoices.find((i) => i.number.toLowerCase() === String(a.invoice || "").toLowerCase());
      if (!inv) throw new Error(`no invoice matching "${a.invoice}"`);
      inv.reminders = (inv.reminders || 0) + 1; inv.lastReminder = today();
      log(ws, `Reminder #${inv.reminders} sent for ${inv.number}`, inv.contactId);
      return { ok: true, id: inv.id, result: `Recorded reminder #${inv.reminders} for ${inv.number}` };
    },
    create_task(ws, a) {
      const title = str(a.title, 200);
      if (!title) throw new Error("title is required");
      const c = a.contact ? findContact(ws, a.contact) : null;
      const t = { id: uid("task"), title, dueDate: isoOr(a.dueDate, today()), contactId: c ? c.id : null,
        priority: ["low", "normal", "high"].includes(a.priority) ? a.priority : "normal", done: false, createdAt: today() };
      ws.tasks.push(t);
      log(ws, `Task: ${title} (due ${t.dueDate})`, t.contactId);
      return { ok: true, id: t.id, result: `Task “${title}” due ${t.dueDate}` };
    },
    complete_task(ws, a) {
      const t = byId(ws.tasks, a.task) || ws.tasks.find((x) => !x.done && x.title.toLowerCase().includes(String(a.task || "").toLowerCase()));
      if (!t) throw new Error(`no open task matching "${a.task}"`);
      t.done = true; t.doneAt = today();
      log(ws, `Completed: ${t.title}`, t.contactId);
      return { ok: true, id: t.id, result: `Completed “${t.title}”` };
    },
    delete_record(ws, a) {
      const kinds = { contact: "contacts", deal: "deals", invoice: "invoices", task: "tasks", transaction: "transactions", listing: "listings", request: "requests", broker_deal: "brokerDeals", goal: "goals" };
      const list = kinds[a.kind];
      if (!list) throw new Error("kind must be one of " + Object.keys(kinds).join(", "));
      const i = ws[list].findIndex((x) => x.id === a.id);
      if (i < 0) throw new Error(`no ${a.kind} with id ${a.id}`);
      const [gone] = ws[list].splice(i, 1);
      if (a.kind === "contact") for (const k of ["deals", "invoices", "tasks"]) ws[k] = ws[k].filter((x) => x.contactId !== gone.id);
      log(ws, `Deleted ${a.kind} ${gone.name || gone.title || gone.number || gone.category || ""}`);
      return { ok: true, id: gone.id, result: `Deleted ${a.kind}` };
    },
  };

  // ═════════════ MONEY: cashflow, budgets, runway, forecast ═════════════
  const monthKey = (iso) => iso.slice(0, 7);
  function monthsBack(now, n) {
    const d = new Date(now + "T00:00:00Z"); const out = [];
    for (let i = n - 1; i >= 0; i--) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)); out.push(x.toISOString().slice(0, 7)); }
    return out;
  }
  function balance(ws) {
    return ws.settings.openingBalance + ws.transactions.reduce((s, t) => s + (t.type === "income" ? t.amount : -t.amount), 0);
  }
  // opts: { spendChange: -0.5..0.5, collectRate: 0..1, winRate: 0..1 } for what-if
  function moneyStats(ws, now, opts) {
    now = now || today(); opts = opts || {};
    const months = monthsBack(now, 6);
    const series = months.map((m) => {
      const tx = ws.transactions.filter((t) => monthKey(t.date) === m);
      return { month: m, income: tx.filter((t) => t.type === "income").reduce((s, t) => s + t.amount, 0),
        expense: tx.filter((t) => t.type === "expense").reduce((s, t) => s + t.amount, 0) };
    });
    const cur = series[series.length - 1];
    const prev3 = series.slice(-4, -1);
    const withSpend = prev3.filter((m) => m.expense > 0);
    const avgBurn = withSpend.length ? withSpend.reduce((s, m) => s + m.expense, 0) / withSpend.length : cur.expense;
    const avgIncome = prev3.reduce((s, m) => s + m.income, 0) / 3;
    const bal = balance(ws);
    const burn = avgBurn * (1 + (opts.spendChange || 0));
    const collectRate = opts.collectRate == null ? null : opts.collectRate;
    const unpaid = ws.invoices.filter((i) => !i.paidAt && daysBetween(now, i.dueDate) <= 90);
    const expCollect = unpaid.reduce((s, i) => s + i.amount * (collectRate != null ? collectRate : invoiceStatus(i, now) === "overdue" ? 0.6 : 0.9), 0);
    const stageP = { lead: 0.1, qualified: 0.25, proposal: 0.5, negotiation: 0.75 };
    const winMul = opts.winRate == null ? 1 : opts.winRate / 0.4; // 0.4 = assumed baseline win rate
    const expDeals = ws.deals.filter((d) => stageP[d.stage]).reduce((s, d) => s + d.value * Math.min(1, stageP[d.stage] * winMul), 0) * 0.5; // ~half lands within 90d
    const expComm = brokerStats(ws, now).weighted;
    const forecast90 = bal + expCollect + expDeals + expComm - burn * 3;
    const runway = burn > 0 ? Math.max(0, (bal + expCollect) / burn) : Infinity;
    const byCat = {};
    for (const t of ws.transactions) if (t.type === "expense" && monthKey(t.date) === monthKey(now)) byCat[t.category] = (byCat[t.category] || 0) + t.amount;
    const budgets = ws.budgets.map((b) => ({ ...b, spent: byCat[b.category] || 0 }));
    const dayOfMonth = Number(now.slice(8, 10)); const daysInMonth = new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7), 0)).getUTCDate();
    for (const b of budgets) { b.projected = b.spent / dayOfMonth * daysInMonth; b.status = b.spent > b.limit ? "over" : b.projected > b.limit ? "trending over" : "ok"; }
    const topCats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    return { balance: bal, series, thisMonth: cur, net: cur.income - cur.expense, avgBurn, burn, avgIncome, runway,
      expectedCollections: expCollect, expectedDealIncome: expDeals, expectedCommission: expComm, forecast90, budgets, topCats,
      savingsRate: cur.income ? (cur.income - cur.expense) / cur.income : 0 };
  }
  function txCategories(ws) {
    return Array.from(new Set(["Client work", "Commission", "Software", "Marketing", "Rent", "Travel", "Food", "Contractors", "Other"]
      .concat(ws.transactions.map((t) => t.category)).concat(ws.budgets.map((b) => b.category)))).filter(Boolean);
  }

  // ═════════════ BROKERING: listings × requests → matches → deals ═════════════
  const BSTAGES = ["sourcing", "matched", "negotiating", "contract", "closed", "paid", "dead"];
  const BPROB = { sourcing: 0.1, matched: 0.25, negotiating: 0.5, contract: 0.8, closed: 0.95 };
  const words = (s) => new Set(String(s || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  const STOP = new Set(["the", "and", "for", "with", "looking", "want", "wants", "need", "buyer", "seller", "sale"]);
  function commissionOf(d) { return d.size * (d.commissionPct / 100) * (1 - (d.splitPct || 0) / 100); }
  function matchScore(l, r) {
    let score = 0; const reasons = [];
    if (l.category && r.category && l.category.toLowerCase() === r.category.toLowerCase()) { score += 40; reasons.push("same category"); }
    const lo = r.budgetMin || 0, hi = r.budgetMax || Infinity;
    if (l.price >= lo && l.price <= hi) { score += 35; reasons.push("price fits budget"); }
    else if (hi !== Infinity && l.price <= hi * 1.15 && l.price >= lo * 0.85) { score += 18; reasons.push(`price ${l.price > hi ? Math.round((l.price / hi - 1) * 100) + "% over" : "slightly under"} budget`); }
    const shared = [...words(l.title + " " + l.notes)].filter((w) => !STOP.has(w) && words(r.title + " " + r.notes).has(w));
    if (shared.length) { score += Math.min(20, shared.length * 7); reasons.push("shared: " + shared.slice(0, 3).join(", ")); }
    const sameLoc = l.location && r.location && l.location.toLowerCase() === r.location.toLowerCase();
    if (sameLoc) { score += 5; reasons.push(l.location); }
    if (!shared.length && !sameLoc) score -= 25; // category + price alone is a weak signal
    return { score: Math.min(100, score), reasons };
  }
  function matches(ws) {
    const out = [];
    for (const r of ws.requests.filter((x) => x.status !== "closed"))
      for (const l of ws.listings.filter((x) => x.status !== "sold")) {
        const m = matchScore(l, r);
        if (m.score >= 55) out.push({ listing: l, request: r, score: m.score, reasons: m.reasons,
          linked: ws.brokerDeals.some((d) => d.listingId === l.id && d.requestId === r.id) });
      }
    return out.sort((a, b) => b.score - a.score);
  }
  function brokerStats(ws, now) {
    now = now || today(); const ms = now.slice(0, 8) + "01";
    const open = ws.brokerDeals.filter((d) => BPROB[d.stage]);
    const done = ws.brokerDeals.filter((d) => ["closed", "paid", "dead"].includes(d.stage));
    return {
      pipeline: open.reduce((s, d) => s + commissionOf(d), 0),
      weighted: open.reduce((s, d) => s + commissionOf(d) * BPROB[d.stage], 0),
      volume: open.reduce((s, d) => s + d.size, 0),
      earnedThisMonth: ws.brokerDeals.filter((d) => d.stage === "paid" && (d.paidAt || "") >= ms).reduce((s, d) => s + commissionOf(d), 0),
      awaitingPayment: ws.brokerDeals.filter((d) => d.stage === "closed").reduce((s, d) => s + commissionOf(d), 0),
      winRate: done.length ? done.filter((d) => d.stage !== "dead").length / done.length : null,
      openDeals: open.length, activeListings: ws.listings.filter((l) => l.status !== "sold").length,
      activeRequests: ws.requests.filter((r) => r.status !== "closed").length,
    };
  }

  // ═════════════ GOALS: auto-tracked progress, pace, milestones ═════════════
  const METRICS = {
    revenue_month: { label: "Income this month", auto: true, money: true },
    commission_month: { label: "Commission earned this month", auto: true, money: true },
    collected_month: { label: "Invoices collected this month", auto: true, money: true },
    cash_balance: { label: "Cash balance", auto: true, money: true },
    pipeline_value: { label: "Open sales pipeline", auto: true, money: true },
    deals_won_month: { label: "Deals won this month", auto: true, money: false },
    savings_month: { label: "Saved this month (income − spend)", auto: true, money: true },
    manual: { label: "Custom (update manually)", auto: false, money: false },
  };
  function metricValue(ws, metric, now) {
    const ms = now.slice(0, 8) + "01";
    switch (metric) {
      case "revenue_month": return ws.transactions.filter((t) => t.type === "income" && t.date >= ms).reduce((s, t) => s + t.amount, 0);
      case "commission_month": return brokerStats(ws, now).earnedThisMonth;
      case "collected_month": return metrics(ws, now).collectedThisMonth;
      case "cash_balance": return balance(ws);
      case "pipeline_value": return metrics(ws, now).pipeline;
      case "deals_won_month": return ws.deals.filter((d) => d.stage === "won" && (d.closedAt || "") >= ms).length;
      case "savings_month": { const t = ws.transactions.filter((x) => x.date >= ms); return t.reduce((s, x) => s + (x.type === "income" ? x.amount : -x.amount), 0); }
      default: return null;
    }
  }
  function goalProgress(ws, g, now) {
    now = now || today();
    const auto = METRICS[g.metric] && METRICS[g.metric].auto;
    const value = auto ? metricValue(ws, g.metric, now) : Number(g.current) || 0;
    const pct = g.target > 0 ? Math.max(0, Math.min(1, value / g.target)) : 0;
    // monthly metrics reset each month, so pace runs over the current month
    const monthly = /_month$/.test(g.metric);
    const start = monthly ? now.slice(0, 8) + "01" : (g.createdAt || now);
    const end = monthly ? (g.deadline && g.deadline < addDays(now.slice(0, 8) + "28", 4) ? g.deadline : new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7), 0)).toISOString().slice(0, 10)) : (g.deadline || addDays(now, 30));
    const total = Math.max(1, daysBetween(start, end)), elapsed = Math.max(0, Math.min(total, daysBetween(start, now) + 1));
    const expected = elapsed / total;
    const daysLeft = Math.max(0, daysBetween(now, end));
    const remaining = Math.max(0, g.target - value);
    const perWeek = daysLeft > 0 ? remaining / daysLeft * 7 : remaining;
    const isMoney = METRICS[g.metric] ? METRICS[g.metric].money : false;
    const status = pct >= 1 ? "done" : daysLeft === 0 ? "missed" : pct >= expected - 0.05 ? (pct > expected + 0.15 ? "ahead" : "on track") : "behind";
    const ms = g.milestones || [];
    let streak = 0; const set = new Set(g.checkins || []);
    for (let d = set.has(now) ? now : addDays(now, -1); set.has(d); d = addDays(d, -1)) streak++;
    return { value, pct, expected, status, daysLeft, remaining, perWeek, end, auto, isMoney, streak, checkedToday: set.has(now),
      perWeekText: isMoney ? money(perWeek) : (Math.round(perWeek * 10) / 10) + (g.unit ? " " + g.unit : ""),
      milestonesDone: ms.filter((m) => m.done).length, milestonesTotal: ms.length };
  }

  function findGoal(ws, ref) {
    const r = String(ref || "").toLowerCase();
    return byId(ws.goals, ref) || ws.goals.find((g) => g.title.toLowerCase().includes(r)) || null;
  }
  function findBrokerDeal(ws, ref) {
    const r = String(ref || "").toLowerCase();
    return byId(ws.brokerDeals, ref) || ws.brokerDeals.find((d) => d.title.toLowerCase().includes(r)) || null;
  }

  Object.assign(ops, {
    add_transaction(ws, a) {
      const amount = num(a.amount); if (!amount) throw new Error("amount must be greater than 0");
      const type = a.type === "income" ? "income" : "expense";
      const t = { id: uid("txn"), date: isoOr(a.date, today()), type, amount, category: str(a.category, 40) || (type === "income" ? "Client work" : "Other"), note: str(a.note, 200) };
      ws.transactions.push(t);
      log(ws, `${type === "income" ? "Income" : "Spent"} ${money(amount)} · ${t.category}${t.note ? " — " + t.note : ""}`);
      return { ok: true, id: t.id, result: `Logged ${type} ${money(amount)} (${t.category})` };
    },
    set_budget(ws, a) {
      const category = str(a.category, 40); if (!category) throw new Error("category is required");
      const limit = num(a.limit);
      const b = ws.budgets.find((x) => x.category.toLowerCase() === category.toLowerCase());
      if (!limit) { ws.budgets = ws.budgets.filter((x) => x !== b); return { ok: true, result: `Removed ${category} budget` }; }
      if (b) b.limit = limit; else ws.budgets.push({ id: uid("bud"), category, limit });
      return { ok: true, result: `${category} budget set to ${money(limit)}/month` };
    },
    set_opening_balance(ws, a) {
      // set the balance as of now: adjust opening so the computed balance equals `balance`
      const target = Number(a.balance); if (!Number.isFinite(target)) throw new Error("balance must be a number");
      ws.settings.openingBalance += target - balance(ws);
      return { ok: true, result: `Cash balance set to ${money(target)}` };
    },
    create_listing(ws, a) {
      const title = str(a.title, 140); if (!title) throw new Error("title is required");
      const owner = a.owner ? findContact(ws, a.owner) : null;
      const l = { id: uid("lst"), title, category: str(a.category, 40), price: num(a.price), location: str(a.location, 60),
        notes: str(a.notes, 500), ownerId: owner ? owner.id : null, status: "active", createdAt: today() };
      ws.listings.push(l);
      log(ws, `New listing “${title}” ${money(l.price)}`, l.ownerId);
      const top = matches(ws).find((m) => m.listing.id === l.id);
      return { ok: true, id: l.id, result: `Listed “${title}” at ${money(l.price)}${top ? ` — best match: ${top.request.title} (${top.score}%)` : ""}` };
    },
    create_request(ws, a) {
      const title = str(a.title, 140); if (!title) throw new Error("title is required");
      const who = a.client ? findContact(ws, a.client) : null;
      const r = { id: uid("req"), title, category: str(a.category, 40), budgetMin: num(a.budgetMin), budgetMax: num(a.budgetMax) || 0,
        location: str(a.location, 60), notes: str(a.notes, 500), clientId: who ? who.id : null, status: "open", createdAt: today() };
      ws.requests.push(r);
      log(ws, `New buyer request “${title}”`, r.clientId);
      const top = matches(ws).find((m) => m.request.id === r.id);
      return { ok: true, id: r.id, result: `Added request “${title}”${top ? ` — best match: ${top.listing.title} (${top.score}%)` : ""}` };
    },
    create_broker_deal(ws, a) {
      const l = a.listing ? byId(ws.listings, a.listing) : null, r = a.request ? byId(ws.requests, a.request) : null;
      const buyer = a.buyer ? findContact(ws, a.buyer) : r && r.clientId ? byId(ws.contacts, r.clientId) : null;
      const seller = a.seller ? findContact(ws, a.seller) : l && l.ownerId ? byId(ws.contacts, l.ownerId) : null;
      const size = num(a.size) || (l ? l.price : 0);
      if (!size) throw new Error("size (deal value) is required");
      const stage = BSTAGES.includes(a.stage) ? a.stage : (l && r ? "matched" : "sourcing");
      const d = { id: uid("bd"), title: str(a.title, 140) || (l ? l.title : "Broker deal"), listingId: l ? l.id : null, requestId: r ? r.id : null,
        buyerId: buyer ? buyer.id : null, sellerId: seller ? seller.id : null, size, commissionPct: a.commissionPct != null && a.commissionPct !== "" ? num(a.commissionPct) : 3,
        splitPct: num(a.splitPct), stage, createdAt: today(), updatedAt: today() };
      ws.brokerDeals.push(d);
      log(ws, `Broker deal “${d.title}” ${money(size)} @ ${d.commissionPct}% → ${money(commissionOf(d))}`);
      return { ok: true, id: d.id, result: `Created broker deal “${d.title}” — ${money(commissionOf(d))} commission at ${stage}` };
    },
    move_broker_deal(ws, a) {
      const d = findBrokerDeal(ws, a.deal); if (!d) throw new Error(`no broker deal matching "${a.deal}"`);
      if (!BSTAGES.includes(a.stage)) throw new Error(`stage must be one of ${BSTAGES.join(", ")}`);
      d.stage = a.stage; d.updatedAt = today();
      if (a.size) d.size = num(a.size);
      if (a.commissionPct != null && a.commissionPct !== "") d.commissionPct = num(a.commissionPct);
      let extra = "";
      if (a.stage === "closed" || a.stage === "paid") {
        const l = byId(ws.listings, d.listingId); if (l) l.status = "sold";
        const r = byId(ws.requests, d.requestId); if (r) r.status = "closed";
      }
      if (a.stage === "paid" && !d.paidAt) {
        d.paidAt = today();
        ws.transactions.push({ id: uid("txn"), date: today(), type: "income", amount: Math.round(commissionOf(d) * 100) / 100, category: "Commission", note: d.title, source: d.id });
        extra = ` — ${money(commissionOf(d))} added to income`;
      }
      log(ws, `Broker deal “${d.title}” → ${a.stage}${extra}`);
      return { ok: true, id: d.id, result: `“${d.title}” is now ${a.stage}${extra}` };
    },
    create_goal(ws, a) {
      const title = str(a.title, 140); if (!title) throw new Error("title is required");
      const metric = METRICS[a.metric] ? a.metric : "manual";
      const target = num(a.target); if (!target) throw new Error("target must be greater than 0");
      const g = { id: uid("goal"), title, metric, target, current: num(a.current), unit: str(a.unit, 20), deadline: isoOr(a.deadline, null),
        why: str(a.why, 300), milestones: [], checkins: [], createdAt: today() };
      if (Array.isArray(a.milestones)) for (const m of a.milestones.slice(0, 12)) if (str(m, 140)) g.milestones.push({ id: uid("ms"), title: str(m, 140), done: false });
      ws.goals.push(g);
      log(ws, `New goal: ${title}`);
      const p = goalProgress(ws, g);
      return { ok: true, id: g.id, result: `Goal “${title}” created — ${Math.round(p.pct * 100)}% there, ${p.perWeekText}/week needed` };
    },
    update_goal(ws, a) {
      const g = findGoal(ws, a.goal); if (!g) throw new Error(`no goal matching "${a.goal}"`);
      if (a.add != null && a.add !== "") g.current = num((Number(g.current) || 0) + Number(a.add));
      if (a.current != null && a.current !== "") g.current = num(a.current);
      if (a.target) g.target = num(a.target);
      if (a.deadline) g.deadline = isoOr(a.deadline, g.deadline);
      if (a.title) g.title = str(a.title, 140);
      const p = goalProgress(ws, g);
      return { ok: true, id: g.id, result: `“${g.title}”: ${Math.round(p.pct * 100)}% (${p.status})` };
    },
    add_milestone(ws, a) {
      const g = findGoal(ws, a.goal); if (!g) throw new Error(`no goal matching "${a.goal}"`);
      const t = str(a.title, 140); if (!t) throw new Error("title is required");
      g.milestones = g.milestones || []; g.milestones.push({ id: uid("ms"), title: t, done: false });
      return { ok: true, id: g.id, result: `Milestone added to “${g.title}”: ${t}` };
    },
    toggle_milestone(ws, a) {
      for (const g of ws.goals) for (const m of g.milestones || []) if (m.id === a.milestone || (a.goal && findGoal(ws, a.goal) === g && m.title.toLowerCase().includes(String(a.milestone).toLowerCase()))) {
        m.done = a.done == null ? !m.done : !!a.done;
        if (m.done) log(ws, `Milestone done: ${m.title} (${g.title})`);
        return { ok: true, id: m.id, result: `${m.done ? "Completed" : "Reopened"} “${m.title}”` };
      }
      throw new Error(`no milestone matching "${a.milestone}"`);
    },
    checkin_goal(ws, a) {
      const g = findGoal(ws, a.goal); if (!g) throw new Error(`no goal matching "${a.goal}"`);
      g.checkins = g.checkins || []; if (!g.checkins.includes(today())) g.checkins.push(today());
      if (a.note) log(ws, `Check-in on “${g.title}”: ${str(a.note, 200)}`);
      return { ok: true, id: g.id, result: `Checked in on “${g.title}” — ${goalProgress(ws, g).streak}-day streak` };
    },
  });

  function apply(ws, name, args) {
    const fn = ops[name];
    if (!fn) throw new Error(`unknown operation ${name}`);
    return fn(ws, args || {});
  }

  // compact view of the workspace for the model (keeps tokens low)
  function snapshot(ws, now) {
    now = now || today();
    return {
      today: now,
      metrics: metrics(ws, now),
      contacts: ws.contacts.map((c) => ({ id: c.id, name: c.name, company: c.company, email: c.email, tags: c.tags,
        lastContact: c.lastContact, health: healthScore(ws, c, now), notes: (c.notes || "").slice(0, 200) })),
      deals: ws.deals.map((d) => ({ id: d.id, title: d.title, contact: contactName(ws, d.contactId), value: d.value,
        stage: d.stage, updatedAt: d.updatedAt, expectedClose: d.expectedClose })),
      invoices: ws.invoices.map((i) => ({ id: i.id, number: i.number, contact: contactName(ws, i.contactId), amount: i.amount,
        description: i.description, dueDate: i.dueDate, status: invoiceStatus(i, now), reminders: i.reminders || 0 })),
      tasks: ws.tasks.filter((t) => !t.done).map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate,
        contact: t.contactId ? contactName(ws, t.contactId) : null, priority: t.priority })),
      recentActivity: ws.activity.slice(0, 15).map((x) => x.at.slice(0, 10) + " " + x.text),
      money: (() => { const m = moneyStats(ws, now); return { balance: m.balance, thisMonth: m.thisMonth, avgMonthlyBurn: Math.round(m.avgBurn),
        runwayMonths: Number.isFinite(m.runway) ? Math.round(m.runway * 10) / 10 : null, forecast90: Math.round(m.forecast90),
        last6Months: m.series, budgets: m.budgets.map((b) => ({ category: b.category, limit: b.limit, spent: b.spent, status: b.status })),
        spendByCategoryThisMonth: Object.fromEntries(m.topCats),
        recentTransactions: ws.transactions.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25)
          .map((t) => ({ id: t.id, date: t.date, type: t.type, amount: t.amount, category: t.category, note: t.note })) }; })(),
      brokering: { stats: brokerStats(ws, now),
        listings: ws.listings.map((l) => ({ id: l.id, title: l.title, category: l.category, price: l.price, location: l.location, status: l.status, owner: l.ownerId ? contactName(ws, l.ownerId) : null, notes: (l.notes || "").slice(0, 150) })),
        requests: ws.requests.map((r) => ({ id: r.id, title: r.title, category: r.category, budgetMin: r.budgetMin, budgetMax: r.budgetMax || null, location: r.location, status: r.status, client: r.clientId ? contactName(ws, r.clientId) : null, notes: (r.notes || "").slice(0, 150) })),
        deals: ws.brokerDeals.map((d) => ({ id: d.id, title: d.title, stage: d.stage, size: d.size, commissionPct: d.commissionPct, splitPct: d.splitPct || 0, commission: Math.round(commissionOf(d)),
          buyer: d.buyerId ? contactName(ws, d.buyerId) : null, seller: d.sellerId ? contactName(ws, d.sellerId) : null, updatedAt: d.updatedAt })),
        topMatches: matches(ws).slice(0, 6).map((m) => ({ listingId: m.listing.id, listing: m.listing.title, requestId: m.request.id, request: m.request.title, score: m.score, reasons: m.reasons, alreadyDeal: m.linked })) },
      goals: ws.goals.map((g) => { const p = goalProgress(ws, g, now); return { id: g.id, title: g.title, metric: g.metric, target: g.target, value: p.value,
        pct: Math.round(p.pct * 100), status: p.status, deadline: p.end, daysLeft: p.daysLeft, neededPerWeek: p.perWeekText, why: g.why, streak: p.streak,
        milestones: (g.milestones || []).map((m) => ({ id: m.id, title: m.title, done: m.done })) }; }),
    };
  }

  // realistic demo data so the app is useful on first open
  function demo() {
    const ws = empty();
    const t = today();
    const people = [
      ["Maya Chen", "Northwind Studio", "maya@northwind.example", ["design", "retainer"], -2],
      ["Leo Okafor", "Brightline Logistics", "leo@brightline.example", ["enterprise"], -26],
      ["Priya Raman", "Fernhill Dental", "priya@fernhill.example", ["referral"], -9],
      ["Sam Delgado", "Delgado & Co", "sam@delgado.example", ["consulting"], -40],
      ["Ava Thompson", "Copperleaf Cafe", "ava@copperleaf.example", ["local"], -4],
    ];
    for (const [name, company, email, tags, ago] of people) {
      ops.create_contact(ws, { name, company, email, tags, lastContact: addDays(t, ago) });
    }
    const id = (n) => findContact(ws, n).id;
    const deal = (title, who, value, stage, ago) => {
      const r = ops.create_deal(ws, { title, contact: who, value, stage });
      const d = byId(ws.deals, r.id); d.createdAt = d.updatedAt = addDays(t, ago);
    };
    deal("Brand refresh", "Maya Chen", 6500, "proposal", -3);
    deal("Fleet dashboard", "Leo Okafor", 18000, "negotiation", -12);
    deal("Patient reminder flow", "Priya Raman", 2400, "qualified", -5);
    deal("Ops audit", "Sam Delgado", 4000, "lead", -20);
    deal("Loyalty app", "Ava Thompson", 3200, "won", -1);
    const inv = (who, amount, description, dueAgo) => {
      const r = ops.create_invoice(ws, { contact: who, amount, description, dueDate: addDays(t, dueAgo) });
      byId(ws.invoices, r.id).issuedAt = addDays(t, dueAgo - 14);
    };
    inv("Maya Chen", 2500, "October retainer", -18);
    inv("Sam Delgado", 1200, "Discovery workshop", -35);
    inv("Ava Thompson", 1600, "Loyalty app — 50% deposit", 6);
    inv("Priya Raman", 900, "Setup fee", 10);
    const paid = ops.create_invoice(ws, { contact: "Leo Okafor", amount: 3000, description: "Phase 1", dueDate: addDays(t, -20) });
    byId(ws.invoices, paid.id).paidAt = addDays(t, -22);
    ops.create_task(ws, { title: "Send revised proposal to Maya", contact: "Maya Chen", dueDate: t, priority: "high" });
    ops.create_task(ws, { title: "Book kickoff with Ava", contact: "Ava Thompson", dueDate: addDays(t, 2) });
    ops.create_task(ws, { title: "Follow up on Leo's legal review", contact: "Leo Okafor", dueDate: addDays(t, -1), priority: "high" });
    // money: ~4 months of history
    ws.settings.openingBalance = 4000;
    const tx = (ago, type, amount, category, note) => ws.transactions.push({ id: uid("txn"), date: addDays(t, ago), type, amount, category, note });
    for (const m of [0, 1, 2, 3, 4, 5]) {
      const b = -m * 30;
      if (m) tx(b - 3, "income", 5200 + m * 400, "Client work", "Client payments");
      tx(b - 1, "expense", 1450, "Rent", "Studio rent");
      tx(b - 2, "expense", 310 + m * 15, "Software", "SaaS stack");
      tx(b - 4, "expense", 620 - m * 60, "Marketing", "Ads");
      tx(b - 6, "expense", 380, "Food", "Meals & groceries");
      if (m % 2) tx(b - 9, "expense", 900, "Contractors", "Freelance designer");
    }
    tx(-12, "expense", 540, "Travel", "Client visit");
    tx(-5, "income", 1800, "Client work", "Copperleaf — rush job");
    ws.transactions = ws.transactions.filter((x) => x.date <= t);
    ws.transactions.push({ id: uid("txn"), date: addDays(t, -22), type: "income", amount: 3000, category: "Client work", note: "INV-1005 — Leo Okafor", source: paid.id });
    for (const [category, limit] of [["Marketing", 600], ["Software", 300], ["Food", 450], ["Travel", 400]]) ws.budgets.push({ id: uid("bud"), category, limit });
    // brokering: supply, demand, deals
    ops.create_contact(ws, { name: "Omar Haddad", company: "Haddad Properties", email: "omar@haddad.example", tags: ["seller"], lastContact: addDays(t, -6) });
    ops.create_contact(ws, { name: "Jess Park", company: "", email: "jess@park.example", tags: ["buyer"], lastContact: addDays(t, -3) });
    ops.create_contact(ws, { name: "Tom Becker", company: "Becker Fleet", email: "tom@becker.example", tags: ["buyer"], lastContact: addDays(t, -15) });
    ops.create_listing(ws, { title: "2-bed condo, sea view, renovated", category: "Real estate", price: 420000, location: "Marina", notes: "Balcony, parking, sea view, gym", owner: "Omar Haddad" });
    ops.create_listing(ws, { title: "Retail unit on high street", category: "Real estate", price: 610000, location: "Downtown", notes: "Corner unit, 90 sqm, foot traffic" });
    ops.create_listing(ws, { title: "6 refrigerated delivery vans (2022)", category: "Vehicles", price: 186000, location: "Industrial park", notes: "Fleet sale, refrigerated, low mileage" });
    ops.create_request(ws, { title: "Jess: sea view condo for her family", category: "Real estate", budgetMin: 350000, budgetMax: 450000, location: "Marina", notes: "2 bed, sea view, parking", client: "Jess Park" });
    ops.create_request(ws, { title: "Becker Fleet: refrigerated vans", category: "Vehicles", budgetMin: 120000, budgetMax: 175000, notes: "Needs 5-8 refrigerated vans, low mileage", client: "Tom Becker" });
    ops.create_request(ws, { title: "Café chain: high street retail", category: "Real estate", budgetMin: 400000, budgetMax: 650000, location: "Downtown", notes: "Corner unit preferred, foot traffic" });
    const bdeal = (o, stage, ago, extra) => { const r = ops.create_broker_deal(ws, o); const d = byId(ws.brokerDeals, r.id); d.stage = stage; d.createdAt = d.updatedAt = addDays(t, ago); Object.assign(d, extra || {}); };
    bdeal({ title: "Warehouse lease — Brightline", buyer: "Leo Okafor", size: 240000, commissionPct: 2.5 }, "negotiating", -9);
    bdeal({ title: "Office sublet — Northwind", buyer: "Maya Chen", size: 96000, commissionPct: 4 }, "contract", -2);
    bdeal({ title: "Dental chair resale", buyer: "Priya Raman", size: 38000, commissionPct: 8 }, "paid", -10, { paidAt: addDays(t, -10) });
    ws.transactions.push({ id: uid("txn"), date: addDays(t, -10), type: "income", amount: 3040, category: "Commission", note: "Dental chair resale" });
    // goals: auto-tracked + manual
    const g1 = ops.create_goal(ws, { title: "Hit $12k income this month", metric: "revenue_month", target: 12000, why: "Covers costs + 3 months of savings",
      milestones: ["Collect all overdue invoices", "Close Northwind sublet", "Upsell Copperleaf phase 2"] });
    const g2 = ops.create_goal(ws, { title: "Earn $8k broker commission this month", metric: "commission_month", target: 8000, milestones: ["Introduce Jess to Omar", "Get Becker an offer on the vans"] });
    const g3 = ops.create_goal(ws, { title: "Build a $50k cash cushion", metric: "cash_balance", target: 50000, deadline: addDays(t, 120), why: "6 months of runway" });
    const g4 = ops.create_goal(ws, { title: "Post 3 times a week on LinkedIn", metric: "manual", target: 12, current: 5, unit: "posts", deadline: addDays(t, 14) });
    byId(ws.goals, g1.id).milestones[0].done = false;
    byId(ws.goals, g2.id).milestones[0].done = true;
    byId(ws.goals, g3.id).createdAt = addDays(t, -30);
    byId(ws.goals, g4.id).createdAt = addDays(t, -14);
    byId(ws.goals, g4.id).checkins = [addDays(t, -2), addDays(t, -1)];
    ws.activity = ws.activity.slice(0, 8);
    return ws;
  }

  return { STAGES, BSTAGES, METRICS, uid, monthsBack, balance, moneyStats, txCategories, commissionOf, matchScore, matches, brokerStats, goalProgress, metricValue, today, addDays, daysBetween, money, empty, normalize, findContact, byId, contactName,
    invoiceStatus, healthScore, metrics, nextActions, ops, apply, snapshot, demo };
});
