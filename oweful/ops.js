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
    return { version: 1, contacts: [], deals: [], invoices: [], tasks: [], activity: [] };
  }

  function normalize(ws) {
    const base = empty();
    if (!ws || typeof ws !== "object") return base;
    for (const k of ["contacts", "deals", "invoices", "tasks", "activity"]) {
      base[k] = Array.isArray(ws[k]) ? ws[k].slice(0, 2000) : [];
    }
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
    return out.sort((a, b) => b.weight - a.weight).slice(0, 8);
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
      const kinds = { contact: "contacts", deal: "deals", invoice: "invoices", task: "tasks" };
      const list = kinds[a.kind];
      if (!list) throw new Error("kind must be contact, deal, invoice or task");
      const i = ws[list].findIndex((x) => x.id === a.id);
      if (i < 0) throw new Error(`no ${a.kind} with id ${a.id}`);
      const [gone] = ws[list].splice(i, 1);
      if (a.kind === "contact") for (const k of ["deals", "invoices", "tasks"]) ws[k] = ws[k].filter((x) => x.contactId !== gone.id);
      log(ws, `Deleted ${a.kind} ${gone.name || gone.title || gone.number}`);
      return { ok: true, id: gone.id, result: `Deleted ${a.kind}` };
    },
  };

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
    ws.activity = ws.activity.slice(0, 6);
    return ws;
  }

  return { STAGES, uid, today, addDays, daysBetween, money, empty, normalize, findContact, byId, contactName,
    invoiceStatus, healthScore, metrics, nextActions, ops, apply, snapshot, demo };
});
