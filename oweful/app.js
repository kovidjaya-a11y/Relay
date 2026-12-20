/* ═══════════════════════════════════════════════════════════
   Oweful OS — app shell
   Views: Today · Pipeline · Money owed · Contacts · Tasks
   Jarvis: chat + voice assistant backed by /api/os (Claude + tools)
   Data: localStorage for this prototype (export/import for backups)
   ═══════════════════════════════════════════════════════════ */
(function () {
  "use strict";
  const O = window.OwefulOps;
  const KEY = "oweful.ws.v2";
  const PREF = "oweful.prefs.v1";
  const API = "/api/os";

  // ── storage ──────────────────────────────────────────────
  function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
  let ws = (() => { const raw = safeGet(KEY); if (!raw) return O.demo(); try { return O.normalize(JSON.parse(raw)); } catch { return O.demo(); } })();
  let prefs = (() => { try { return Object.assign({ speak: false }, JSON.parse(safeGet(PREF) || "{}")); } catch { return { speak: false }; } })();
  let rev = 0;
  function save() { rev++; safeSet(KEY, JSON.stringify(ws)); render(); }

  // ── helpers ──────────────────────────────────────────────
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  const money = O.money;
  const today = () => O.today();
  function rel(iso) {
    const d = O.daysBetween(today(), iso);
    if (d === 0) return "today"; if (d === 1) return "tomorrow"; if (d === -1) return "yesterday";
    return d > 0 ? `in ${d}d` : `${-d}d ago`;
  }
  function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  function avatar(name) {
    const ini = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
    return `<span class="avatar" style="background:hsl(${hue(name)} 55% 50%)">${esc(ini)}</span>`;
  }
  function healthBar(n) {
    const col = n >= 70 ? "var(--good)" : n >= 45 ? "var(--warn)" : "var(--bad)";
    return `<span class="health" title="Relationship health ${n}/100"><i style="width:${n}%;background:${col}"></i></span>`;
  }
  let toastTimer;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 2600); }

  // ── routing ──────────────────────────────────────────────
  const TITLES = { today: "Today", goals: "Goals", money: "Money", brokering: "Brokering", pipeline: "Pipeline", invoices: "Invoices", contacts: "Contacts", tasks: "Tasks" };
  let view = (location.hash || "#today").slice(1);
  if (!TITLES[view]) view = "today";
  let moneyFilter = "unpaid", contactQuery = "";
  let brief = null; // last AI briefing text

  document.querySelectorAll(".nav").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
  window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (TITLES[v] && v !== view) { view = v; render(); } });
  function go(v) { view = v; history.replaceState(null, "", "#" + v); render(); $(".main").scrollTop = 0; }

  function render() {
    document.querySelectorAll(".nav").forEach((b) => b.classList.toggle("on", b.dataset.view === view));
    $("#view-title").textContent = TITLES[view];
    const m = O.metrics(ws);
    const bo = $("#badge-overdue"); bo.hidden = !m.overdueCount; bo.textContent = m.overdueCount;
    const bt = $("#badge-tasks"); bt.hidden = !m.tasksDue; bt.textContent = m.tasksDue;
    const behind = ws.goals.filter((g) => O.goalProgress(ws, g).status === "behind").length;
    const bg = $("#badge-goals"); bg.hidden = !behind; bg.textContent = behind; bg.title = behind + " behind pace";
    const nm = O.matches(ws).filter((x) => !x.linked).length;
    const bm = $("#badge-matches"); bm.hidden = !nm; bm.textContent = nm; bm.title = nm + " new matches";
    $("#view").innerHTML = VIEWS[view](m);
    if (view === "pipeline" || view === "brokering") wireBoard();
    if (view === "money") wireMoney();
    if (view === "brokering") wireCalc();
    if (view === "contacts") { const q = $("#q"); q.value = contactQuery; q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  // ── views ────────────────────────────────────────────────
  const VIEWS = {
    today(m) {
      const acts = O.nextActions(ws);
      return `${goalStrip()}
      <div class="grid kpis">
        ${kpi("Owed to you", money(m.owed), `${ws.invoices.filter((i) => !i.paidAt).length} unpaid invoices`)}
        ${kpi("Overdue", money(m.overdue), `${m.overdueCount} invoice${m.overdueCount === 1 ? "" : "s"} late`, m.overdue > 0)}
        ${kpi("Open pipeline", money(m.pipeline), `${money(m.weighted)} weighted · ${m.openDeals} deals`)}
        ${kpi("This month", money(m.collectedThisMonth), `collected · ${money(m.wonThisMonth)} won`)}
      </div>
      <div class="grid cols2">
        <div class="grid">
          <div class="card brief">
            <h3>Jarvis briefing</h3>
            ${brief ? `<p>${fmt(brief)}</p>` : `<p class="sub">Get a 20-second rundown of what matters today.</p>`}
            <div style="margin-top:12px"><button class="mini" data-ask="Give me my briefing for today: what should I focus on?">${brief ? "Refresh" : "✦ Brief me"}</button></div>
          </div>
          <div class="card"><h3>Next best actions</h3>
            ${acts.length ? `<ul class="rows">${acts.map(actionRow).join("")}</ul>` : `<div class="empty">You're all caught up. 🎉</div>`}
          </div>
        </div>
        <div class="card"><h3>Recent activity</h3>
          ${ws.activity.length ? `<ul class="rows">${ws.activity.slice(0, 12).map((a) => `<li><span class="grow">${esc(a.text)}<div class="sub">${rel(a.at.slice(0, 10))}</div></span></li>`).join("")}</ul>` : `<div class="empty">Nothing yet.</div>`}
        </div>
      </div>`;
    },
    pipeline() {
      const lanes = O.STAGES.map((s) => {
        const ds = ws.deals.filter((d) => d.stage === s);
        return `<div class="lane" data-stage="${s}">
          <div class="lane-h"><span>${s}</span><span>${money(ds.reduce((a, d) => a + d.value, 0))}</span></div>
          ${ds.map((d) => {
            const idle = O.daysBetween(d.updatedAt || d.createdAt, today());
            const stale = !["won", "lost"].includes(s) && idle >= 7;
            return `<div class="deal${stale ? " stale" : ""}" draggable="true" data-id="${d.id}" title="${stale ? `Idle ${idle} days` : ""}">
              <b>${esc(d.title)}</b><div class="sub"><span>${esc(O.contactName(ws, d.contactId))}</span><span class="amt">${money(d.value)}</span></div>${nextBtn("move_deal", d, O.STAGES.slice(0, 5))}</div>`;
          }).join("") || `<div class="empty">Drop here</div>`}
        </div>`;
      }).join("");
      return `<div class="toolbar"><span class="sub">Drag deals between stages. Amber edge = idle 7+ days.</span>
        <button class="mini" data-ask="Review my pipeline. Which deals are at risk and what should I do about each?">✦ Review pipeline</button></div>
        <div class="board">${lanes}</div>`;
    },
    invoices() {
      const list = ws.invoices
        .filter((i) => { const s = O.invoiceStatus(i); return moneyFilter === "all" || (moneyFilter === "unpaid" ? s !== "paid" : s === moneyFilter); })
        .sort((a, b) => (a.paidAt ? 1 : 0) - (b.paidAt ? 1 : 0) || a.dueDate.localeCompare(b.dueDate));
      const seg = ["unpaid", "overdue", "paid", "all"].map((f) => `<button data-filter="${f}" class="${f === moneyFilter ? "on" : ""}">${f}</button>`).join("");
      return `<div class="toolbar"><div class="seg">${seg}</div>
        <button class="mini" data-ask="Who owes me money, and draft reminders for anything overdue.">✦ Chase everything overdue</button></div>
        <div class="card">${list.length ? `<ul class="rows">${list.map((i) => {
          const s = O.invoiceStatus(i);
          const late = s === "overdue" ? ` · ${O.daysBetween(i.dueDate, today())} days late` : "";
          return `<li>${avatar(O.contactName(ws, i.contactId))}
            <span class="grow"><b>${esc(O.contactName(ws, i.contactId))}</b> <span class="sub">${esc(i.number)}</span>
              <div class="sub">${esc(i.description || "—")} · due ${esc(i.dueDate)}${late}${i.reminders ? ` · ${i.reminders} reminder${i.reminders > 1 ? "s" : ""}` : ""}</div></span>
            <span class="amt">${money(i.amount)}</span><span class="pill ${s}">${s}</span>
            ${s !== "paid" ? `<button class="mini" data-ask="Draft a payment reminder for ${esc(i.number)}.">✦ Remind</button>
            <button class="mini" data-op="mark_paid" data-arg="${i.id}">Mark paid</button>` : ""}</li>`;
        }).join("")}</ul>` : `<div class="empty">No invoices here.</div>`}</div>`;
    },
    contacts() {
      const q = contactQuery.toLowerCase();
      const list = ws.contacts.filter((c) => !q || [c.name, c.company, c.email, (c.tags || []).join(" ")].join(" ").toLowerCase().includes(q))
        .map((c) => ({ c, h: O.healthScore(ws, c) })).sort((a, b) => a.h - b.h);
      return `<div class="toolbar"><input id="q" placeholder="Search people, companies, tags…" />
        <span class="sub">Sorted by relationship health — weakest first.</span></div>
        <div class="card">${list.length ? `<ul class="rows">${list.map(({ c, h }) => {
          const owed = ws.invoices.filter((i) => i.contactId === c.id && !i.paidAt).reduce((s, i) => s + i.amount, 0);
          return `<li>${avatar(c.name)}<span class="grow"><b>${esc(c.name)}</b> <span class="sub">${esc(c.company)}</span>
            <div class="sub">${esc(c.email || "no email")} · last contact ${c.lastContact ? rel(c.lastContact) : "never"}${(c.tags || []).length ? " · " + c.tags.map(esc).join(", ") : ""}</div></span>
            ${owed ? `<span class="pill open">owes ${money(owed)}</span>` : ""}${healthBar(h)}
            <button class="mini" data-ask="Give me a quick rundown on ${esc(c.name)} and the best next step.">✦</button></li>`;
        }).join("")}</ul>` : `<div class="empty">No contacts match.</div>`}</div>`;
    },
    tasks() {
      const open = ws.tasks.filter((t) => !t.done).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      const done = ws.tasks.filter((t) => t.done).slice(-8).reverse();
      const row = (t) => `<li><input type="checkbox" ${t.done ? "checked disabled" : ""} data-op="complete_task" data-arg="${t.id}" aria-label="Complete" />
        <span class="grow" style="${t.done ? "text-decoration:line-through;opacity:.6" : ""}">${esc(t.title)}
        <div class="sub">${t.contactId ? esc(O.contactName(ws, t.contactId)) + " · " : ""}${t.done ? "done" : "due " + rel(t.dueDate)}</div></span>
        ${t.priority === "high" && !t.done ? `<span class="pill overdue">high</span>` : ""}
        ${!t.done && t.dueDate < today() ? `<span class="pill overdue">late</span>` : ""}</li>`;
      return `<div class="card"><h3>Open</h3>${open.length ? `<ul class="rows">${open.map(row).join("")}</ul>` : `<div class="empty">No open tasks. Try “remind me to call Sam on Friday”.</div>`}</div>
        ${done.length ? `<div class="card" style="margin-top:14px"><h3>Recently done</h3><ul class="rows">${done.map(row).join("")}</ul></div>` : ""}`;
    },
  };
  // ═════════════ GOALS · MONEY · BROKERING views ═════════════
  const STATUS_CLS = { done: "paid", ahead: "paid", "on track": "paid", behind: "overdue", missed: "overdue" };
  function ring(pct, size, status) {
    const r = size / 2 - 5, c = 2 * Math.PI * r;
    const col = { done: "var(--good)", ahead: "var(--good)", "on track": "var(--accent)", behind: "var(--warn)", missed: "var(--bad)" }[status] || "var(--accent)";
    return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--panel2)" stroke-width="7"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round"
        stroke-dasharray="${c * pct} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" font-size="${size / 4.4}" font-weight="700" fill="currentColor">${Math.round(pct * 100)}%</text></svg>`;
  }
  const fmtVal = (g, v) => (O.METRICS[g.metric] && O.METRICS[g.metric].money) ? money(v) : (Math.round(v * 10) / 10) + (g.unit ? " " + esc(g.unit) : "");
  function goalStrip() {
    if (!ws.goals.length) return "";
    return `<div class="goal-strip">${ws.goals.slice(0, 4).map((g) => { const p = O.goalProgress(ws, g);
      return `<button class="gchip" data-go="goals">${ring(p.pct, 46, p.status)}<span><b>${esc(g.title)}</b><small class="st-${p.status.replace(" ", "-")}">${p.status} · ${p.daysLeft}d left</small></span></button>`; }).join("")}</div>`;
  }
  VIEWS.goals = () => {
    const cards = ws.goals.map((g) => {
      const p = O.goalProgress(ws, g);
      const ms = (g.milestones || []).map((m) => `<li><label class="chk"><input type="checkbox" ${m.done ? "checked" : ""} data-op="toggle_milestone" data-args='${esc(JSON.stringify({ milestone: m.id }))}' /><span${m.done ? ' class="struck"' : ""}>${esc(m.title)}</span></label></li>`).join("");
      return `<div class="card goal">
        <div class="goal-top">${ring(p.pct, 84, p.status)}
          <div class="grow"><h4>${esc(g.title)}</h4>
            <div class="big">${fmtVal(g, p.value)} <span class="sub">of ${fmtVal(g, g.target)}</span></div>
            <span class="pill ${STATUS_CLS[p.status] || ""}">${p.status}</span> <span class="sub">${p.auto ? "auto-tracked · " + esc(O.METRICS[g.metric].label) : "manual"}</span></div></div>
        <div class="pace" title="Bar = progress, marker = where you should be by now"><i style="width:${p.pct * 100}%"></i><b style="left:${Math.min(100, p.expected * 100)}%"></b></div>
        <div class="sub">${p.status === "done" ? "Goal reached 🎉" : `Need <b>${p.perWeekText}</b>/week · ${p.daysLeft} days left (by ${esc(p.end)})`}${g.why ? ` · <i>${esc(g.why)}</i>` : ""}</div>
        ${ms ? `<ul class="ms">${ms}</ul>` : ""}
        <div class="goal-actions">
          ${!p.auto ? `<button class="mini" data-op="update_goal" data-args='${esc(JSON.stringify({ goal: g.id, add: 1 }))}'>+1</button><button class="mini" data-set-goal="${g.id}">Set…</button>` : ""}
          <button class="mini" data-op="checkin_goal" data-args='${esc(JSON.stringify({ goal: g.id }))}' ${p.checkedToday ? "disabled" : ""}>${p.checkedToday ? "✓ Checked in" : "Check in"}${p.streak ? ` · 🔥${p.streak}` : ""}</button>
          <button class="mini" data-add-ms="${g.id}">+ Milestone</button>
          <button class="mini" data-ask="Make a concrete weekly plan to hit my goal &quot;${esc(g.title)}&quot; using my real data, and create the tasks for it.">✦ Plan it</button>
          <button class="mini" data-ask="Coach me on my goal &quot;${esc(g.title)}&quot;: am I on track, what is the single highest-leverage thing to do this week?">✦ Coach</button>
          <button class="mini danger" data-del='${esc(JSON.stringify({ kind: "goal", id: g.id }))}' title="Delete goal">✕</button>
        </div></div>`;
    }).join("");
    return `<div class="toolbar"><span class="sub">Goals tied to Money, Brokering or Pipeline update themselves as your numbers move.</span>
      <button class="mini" data-ask="Look at my business and suggest 3 ambitious but realistic goals with targets, then create the one you'd prioritise.">✦ Suggest goals</button></div>
      ${cards ? `<div class="grid goals">${cards}</div>` : `<div class="card empty">No goals yet. Hit <b>+ New</b> or ask Jarvis “set a goal to earn $10k this month”.</div>`}`;
  };

  let whatIf = { spend: 0, collect: 80, win: 40 };
  let txFilter = "";
  function cashChart(st) {
    const W = 640, H = 220, P = 30, n = st.series.length;
    const max = Math.max(1, ...st.series.map((m) => Math.max(m.income, m.expense)));
    const bw = (W - P * 2) / n;
    const y = (v) => H - P - (v / max) * (H - P * 2);
    const label = (m) => new Date(m + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    const bars = st.series.map((m, i) => { const x = P + i * bw;
      return `<g><title>${label(m.month)}: in ${money(m.income)}, out ${money(m.expense)}, net ${money(m.income - m.expense)}</title>
        <rect x="${x + bw * 0.14}" y="${y(m.income)}" width="${bw * 0.34}" height="${H - P - y(m.income)}" rx="4" fill="var(--good)"/>
        <rect x="${x + bw * 0.52}" y="${y(m.expense)}" width="${bw * 0.34}" height="${H - P - y(m.expense)}" rx="4" fill="var(--bad)" opacity=".75"/>
        <text x="${x + bw / 2}" y="${H - 10}" text-anchor="middle" font-size="12" fill="var(--muted)">${label(m.month)}</text></g>`; }).join("");
    const pts = st.series.map((m, i) => `${P + i * bw + bw / 2},${y(Math.max(0, m.income - m.expense))}`).join(" ");
    return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Income and spending, last 6 months">
      <line x1="${P}" x2="${W - P}" y1="${H - P}" y2="${H - P}" stroke="var(--line)"/>${bars}
      <polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-dasharray="5 4"/></svg>
      <div class="legend"><span><i style="background:var(--good)"></i>Income</span><span><i style="background:var(--bad)"></i>Spending</span><span><i class="ln"></i>Net</span></div>`;
  }
  function whatIfNumbers() {
    const st = O.moneyStats(ws, null, { spendChange: whatIf.spend / 100, collectRate: whatIf.collect / 100, winRate: whatIf.win / 100 });
    const base = O.moneyStats(ws);
    const d = (a, b) => { const x = a - b; return x === 0 ? "" : ` <small class="${x > 0 ? "up" : "down"}">${x > 0 ? "+" : "−"}${money(Math.abs(x))}</small>`; };
    return `<div class="wi-out"><div><span class="sub">Runway</span><b>${Number.isFinite(st.runway) ? st.runway.toFixed(1) + " mo" : "∞"}</b></div>
      <div><span class="sub">Cash in 90 days</span><b>${money(st.forecast90)}</b>${d(st.forecast90, base.forecast90)}</div>
      <div><span class="sub">Monthly spend</span><b>${money(st.burn)}</b></div></div>`;
  }
  VIEWS.money = () => {
    const st = O.moneyStats(ws);
    const cats = O.txCategories(ws);
    const tx = ws.transactions.filter((t) => !txFilter || t.category === txFilter).slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40);
    const budgets = st.budgets.map((b) => `<li><span class="grow"><b>${esc(b.category)}</b> <span class="sub">${money(b.spent)} of
      <input class="inline-num" type="number" min="0" value="${b.limit}" data-budget="${esc(b.category)}" aria-label="${esc(b.category)} budget" /></span>
      <span class="bar"><i class="${b.status === "over" ? "bad" : b.status === "ok" ? "" : "warn"}" style="width:${Math.min(100, b.spent / b.limit * 100)}%"></i><em style="left:${Math.min(100, b.projected / b.limit * 100)}%" title="Projected by month end: ${money(b.projected)}"></em></span></span>
      <span class="pill ${b.status === "ok" ? "paid" : b.status === "over" ? "overdue" : "open"}">${b.status}</span></li>`).join("");
    return `<div class="grid kpis">
        ${kpi("Cash balance", money(st.balance), "tap Set balance to sync")}
        ${kpi("This month", (st.net >= 0 ? "+" : "−") + money(Math.abs(st.net)), `${money(st.thisMonth.income)} in · ${money(st.thisMonth.expense)} out`, st.net < 0)}
        ${kpi("Runway", Number.isFinite(st.runway) ? st.runway.toFixed(1) + " mo" : "∞", `at ${money(st.avgBurn)}/mo spend`, st.runway < 3)}
        ${kpi("Cash in 90 days", money(st.forecast90), `incl. ${money(st.expectedCollections)} collections, ${money(st.expectedCommission)} commission`)}
      </div>
      <div class="grid cols2">
        <div class="card"><h3>Cashflow · last 6 months</h3>${cashChart(st)}
          <div class="row-btns"><button class="mini" data-ask="Where is my money going? Analyse my spending vs income and tell me what to cut.">✦ Where's my money going?</button>
          <button class="mini" data-ask="How can I extend my runway by 3 months? Use my real numbers.">✦ Extend my runway</button>
          <button class="mini" id="btn-balance">Set balance</button></div></div>
        <div class="card whatif"><h3>What-if simulator</h3>
          <label>Spending change <b id="wi-spend-v">${whatIf.spend > 0 ? "+" : ""}${whatIf.spend}%</b><input type="range" id="wi-spend" min="-50" max="50" step="5" value="${whatIf.spend}"></label>
          <label>Clients pay on time <b id="wi-collect-v">${whatIf.collect}%</b><input type="range" id="wi-collect" min="0" max="100" step="5" value="${whatIf.collect}"></label>
          <label>Deal win rate <b id="wi-win-v">${whatIf.win}%</b><input type="range" id="wi-win" min="0" max="100" step="5" value="${whatIf.win}"></label>
          <div id="wi-out">${whatIfNumbers()}</div></div>
      </div>
      <div class="grid cols2" style="margin-top:14px">
        <div class="card"><h3>Transactions</h3>
          <form class="quick" id="tx-form">
            <select name="type" aria-label="Type"><option value="expense">Spent</option><option value="income">Earned</option></select>
            <input name="amount" type="number" min="0" step="any" placeholder="$" required aria-label="Amount" />
            <input name="category" list="cats" placeholder="Category" aria-label="Category" />
            <input name="note" placeholder="Note" aria-label="Note" /><button class="primary">Add</button>
            <datalist id="cats">${cats.map((c) => `<option>${esc(c)}</option>`).join("")}</datalist></form>
          <div class="chips">${["", ...cats.filter((c) => ws.transactions.some((t) => t.category === c))].map((c) => `<button class="${c === txFilter ? "on" : ""}" data-txf="${esc(c)}">${c ? esc(c) : "All"}</button>`).join("")}</div>
          ${tx.length ? `<ul class="rows">${tx.map((t) => `<li><span class="grow">${esc(t.note || t.category)}<div class="sub">${esc(t.category)} · ${rel(t.date)}</div></span>
            <span class="amt ${t.type === "income" ? "up" : ""}">${t.type === "income" ? "+" : "−"}${money(t.amount)}</span>
            <button class="mini danger" data-del='${esc(JSON.stringify({ kind: "transaction", id: t.id }))}' title="Delete">✕</button></li>`).join("")}</ul>` : `<div class="empty">No transactions yet.</div>`}</div>
        <div class="card"><h3>Budgets · this month</h3>
          ${budgets ? `<ul class="rows">${budgets}</ul>` : `<div class="empty">No budgets yet.</div>`}
          <form class="quick" id="budget-form"><input name="category" list="cats" placeholder="Category" required aria-label="Budget category" />
            <input name="limit" type="number" min="0" placeholder="$/month" required aria-label="Monthly limit" /><button class="primary">Set</button></form>
          <p class="sub">Marker = projected spend by month end at the current rate.</p></div>
      </div>`;
  };

  let calc = { size: 250000, pct: 3, split: 0 };
  function calcOut() { const gross = calc.size * calc.pct / 100, take = gross * (1 - calc.split / 100);
    return `Gross <b>${money(gross)}</b> · your take <b class="up">${money(take)}</b>${calc.split ? ` · co-broker gets ${money(gross - take)}` : ""}`; }
  VIEWS.brokering = () => {
    const bs = O.brokerStats(ws);
    const ms = O.matches(ws);
    const matchRows = ms.map((m) => `<li><div class="score" style="--s:${m.score}"><span>${m.score}</span></div>
      <span class="grow"><b>${esc(m.listing.title)}</b> → ${esc(m.request.title)}
        <div class="sub">${m.reasons.map(esc).join(" · ")} · ${money(m.listing.price)}</div></span>
      ${m.linked ? `<span class="pill paid">in progress</span>` : `<button class="mini" data-op="create_broker_deal" data-args='${esc(JSON.stringify({ listing: m.listing.id, request: m.request.id }))}'>Create deal</button>`}
      <button class="mini" data-ask="Draft a short intro email connecting the buyer for &quot;${esc(m.request.title)}&quot; with the listing &quot;${esc(m.listing.title)}&quot;.">✦ Intro</button></li>`).join("");
    const lanes = O.BSTAGES.map((s) => { const ds = ws.brokerDeals.filter((d) => d.stage === s);
      return `<div class="lane${s === "dead" ? " dead" : ""}" data-stage="${s}" data-board="broker"><div class="lane-h"><span>${s}</span><span>${money(ds.reduce((a, d) => a + O.commissionOf(d), 0))}</span></div>
        ${ds.map((d) => { const idle = O.daysBetween(d.updatedAt || d.createdAt, today()); const stale = !["paid", "dead"].includes(s) && idle >= 7;
          return `<div class="deal${stale ? " stale" : ""}" draggable="true" data-id="${d.id}"><b>${esc(d.title)}</b>
            <div class="sub"><span>${money(d.size)} @ ${d.commissionPct}%</span><span class="amt up">${money(O.commissionOf(d))}</span></div>
            ${d.buyerId || d.sellerId ? `<div class="sub">${esc([d.buyerId && "Buyer: " + O.contactName(ws, d.buyerId), d.sellerId && "Seller: " + O.contactName(ws, d.sellerId)].filter(Boolean).join(" · "))}</div>` : ""}
            ${nextBtn("move_broker_deal", d, O.BSTAGES.slice(0, 6))}</div>`; }).join("") || `<div class="empty">Drop here</div>`}</div>`; }).join("");
    const list = (items, kind) => items.length ? `<ul class="rows">${items.map((x) => `<li><span class="grow"><b>${esc(x.title)}</b>
      <div class="sub">${esc(x.category || "—")} · ${kind === "listing" ? money(x.price) : `${money(x.budgetMin || 0)}–${x.budgetMax ? money(x.budgetMax) : "any"}`}${x.location ? " · " + esc(x.location) : ""}</div></span>
      <span class="pill ${x.status === "active" || x.status === "open" ? "open" : "paid"}">${esc(x.status)}</span>
      <button class="mini danger" data-del='${esc(JSON.stringify({ kind, id: x.id }))}' title="Delete">✕</button></li>`).join("")}</ul>` : `<div class="empty">None yet.</div>`;
    return `<div class="grid kpis">
        ${kpi("Commission pipeline", money(bs.pipeline), `${money(bs.weighted)} weighted · ${bs.openDeals} deals`)}
        ${kpi("Earned this month", money(bs.earnedThisMonth), bs.awaitingPayment ? `${money(bs.awaitingPayment)} closed, awaiting payment` : "paid commissions")}
        ${kpi("Deal volume", money(bs.volume), "open deal value")}
        ${kpi("Market", `${bs.activeListings} / ${bs.activeRequests}`, `listings / buyer requests · ${ms.filter((m) => !m.linked).length} new matches`)}
      </div>
      <div class="grid cols2">
        <div class="card"><h3>Smart matches</h3>${matchRows ? `<ul class="rows">${matchRows}</ul>` : `<div class="empty">Add listings and buyer requests and matches appear here automatically.</div>`}</div>
        <div class="card calc"><h3>Commission calculator</h3>
          <label>Deal size <input type="number" id="c-size" min="0" step="1000" value="${calc.size}"></label>
          <label>Commission % <input type="number" id="c-pct" min="0" max="100" step="0.25" value="${calc.pct}"></label>
          <label>Co-broker split % <input type="number" id="c-split" min="0" max="100" step="5" value="${calc.split}"></label>
          <p id="c-out">${calcOut()}</p>
          <button class="mini" id="c-save">Save as deal</button>
          <button class="mini" data-ask="Which of my broker deals should I push hardest this week to maximise commission, and what exactly should I do?">✦ Where's my best commission?</button></div>
      </div>
      <h2 class="sec">Deal flow <span class="sub">drag to move · paid deals add commission to Money automatically</span></h2>
      <div class="board">${lanes}</div>
      <div class="grid cols2" style="margin-top:14px">
        <div class="card"><h3>Listings (supply) <button class="mini" data-form="listing">+ Listing</button></h3>${list(ws.listings, "listing")}</div>
        <div class="card"><h3>Buyer requests (demand) <button class="mini" data-form="request">+ Request</button></h3>${list(ws.requests, "request")}</div>
      </div>`;
  };

  function nextBtn(op, d, order) {
    const i = order.indexOf(d.stage); if (i < 0 || i === order.length - 1) return "";
    return `<button class="adv" data-op="${op}" data-args='${esc(JSON.stringify({ deal: d.id, stage: order[i + 1] }))}' title="Move to ${order[i + 1]}">→ ${order[i + 1]}</button>`;
  }
  function kpi(label, n, sub, alert) { return `<div class="card kpi${alert ? " alert" : ""}"><h3>${label}</h3><div class="n">${n}</div><div class="s">${esc(sub)}</div></div>`; }
  function actionRow(a) {
    let btn = "";
    if (a.kind === "collect") btn = `<button class="mini" data-ask="Draft a payment reminder for ${esc(O.byId(ws.invoices, a.invoiceId).number)}.">✦ Draft reminder</button>`;
    else if (a.kind === "deal") btn = `<button class="mini" data-ask="Draft a short follow-up to move the deal ${esc(O.byId(ws.deals, a.dealId).title)} forward.">✦ Follow up</button>`;
    else if (a.kind === "touch") btn = `<button class="mini" data-ask="Draft a friendly check-in message to ${esc(O.contactName(ws, a.contactId))}.">✦ Check in</button>`;
    else if (a.kind === "task") btn = `<button class="mini" data-op="complete_task" data-arg="${a.taskId}">Done</button>`;
    else if (a.kind === "goal") btn = `<button class="mini" data-ask="Make a concrete weekly plan to get my goal &quot;${esc(O.byId(ws.goals, a.goalId).title)}&quot; back on track and create the tasks.">✦ Fix it</button>`;
    else if (a.kind === "match") btn = `<button class="mini" data-op="create_broker_deal" data-args='${esc(JSON.stringify({ listing: a.listingId, request: a.requestId }))}'>Create deal</button>`;
    else if (a.kind === "broker") btn = `<button class="mini" data-ask="Draft a follow-up to move the broker deal &quot;${esc(O.byId(ws.brokerDeals, a.brokerDealId).title)}&quot; forward.">✦ Follow up</button>`;
    return `<li><span class="dot k-${a.kind}"></span><span class="grow">${esc(a.text)}</span>${btn}</li>`;
  }

  // ── global click delegation ──────────────────────────────
  document.addEventListener("click", (e) => {
    const ask = e.target.closest("[data-ask]");
    if (ask) { openJarvis(); send(ask.dataset.ask); return; }
    const op = e.target.closest("[data-op]");
    if (op) {
      const map = { mark_paid: { invoice: op.dataset.arg }, complete_task: { task: op.dataset.arg } };
      const args = op.dataset.args ? JSON.parse(op.dataset.args) : map[op.dataset.op];
      run(op.dataset.op, args);
      return;
    }
    const go_ = e.target.closest("[data-go]"); if (go_) return go(go_.dataset.go);
    const del = e.target.closest("[data-del]");
    if (del) { const a = JSON.parse(del.dataset.del); if (confirm(`Delete this ${a.kind.replace("_", " ")}?`)) run("delete_record", a); return; }
    const fm = e.target.closest("[data-form]"); if (fm) return openForm(fm.dataset.form);
    const txf = e.target.closest("[data-txf]"); if (txf) { txFilter = txf.dataset.txf; render(); return; }
    const sg = e.target.closest("[data-set-goal]");
    if (sg) { const v = prompt("Current progress:"); if (v !== null && v.trim() !== "") run("update_goal", { goal: sg.dataset.setGoal, current: v }); return; }
    const am = e.target.closest("[data-add-ms]");
    if (am) { const v = prompt("Milestone:"); if (v && v.trim()) run("add_milestone", { goal: am.dataset.addMs, title: v }); return; }
    if (e.target.id === "btn-balance") { const v = prompt("What's your cash balance right now?", Math.round(O.balance(ws))); if (v !== null && v.trim() !== "") run("set_opening_balance", { balance: v.replace(/[$,]/g, "") }); return; }
    if (e.target.id === "c-save") { run("create_broker_deal", { title: "New broker deal", size: calc.size, commissionPct: calc.pct, splitPct: calc.split }); return; }
    const f = e.target.closest("[data-filter]");
    if (f) { moneyFilter = f.dataset.filter; render(); }
  });
  document.addEventListener("input", (e) => { if (e.target.id === "q") { contactQuery = e.target.value; render(); } });
  function run(name, args) { try { const r = O.apply(ws, name, args); save(); toast(r.result); return r; } catch (err) { toast(err.message); } }

  // money: what-if sliders, quick-add forms, inline budget edits
  function wireMoney() {
    for (const k of ["spend", "collect", "win"]) {
      const el = $("#wi-" + k);
      el.addEventListener("input", () => { whatIf[k] = Number(el.value);
        $("#wi-" + k + "-v").textContent = (k === "spend" && whatIf[k] > 0 ? "+" : "") + whatIf[k] + "%";
        $("#wi-out").innerHTML = whatIfNumbers(); });
    }
    $("#tx-form").addEventListener("submit", (e) => { e.preventDefault(); run("add_transaction", Object.fromEntries(new FormData(e.target))); });
    $("#budget-form").addEventListener("submit", (e) => { e.preventDefault(); run("set_budget", Object.fromEntries(new FormData(e.target))); });
    document.querySelectorAll("[data-budget]").forEach((el) => el.addEventListener("change", () => run("set_budget", { category: el.dataset.budget, limit: el.value })));
  }
  function wireCalc() {
    for (const [id, k] of [["c-size", "size"], ["c-pct", "pct"], ["c-split", "split"]]) {
      const el = $("#" + id); el.addEventListener("input", () => { calc[k] = Number(el.value) || 0; $("#c-out").innerHTML = calcOut(); });
    }
  }

  // ── pipeline drag & drop ─────────────────────────────────
  function wireBoard() {
    document.querySelectorAll(".deal").forEach((el) => el.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", el.dataset.id)));
    document.querySelectorAll(".lane").forEach((lane) => {
      const broker = lane.dataset.board === "broker";
      lane.addEventListener("dragover", (e) => { e.preventDefault(); lane.classList.add("drop"); });
      lane.addEventListener("dragleave", () => lane.classList.remove("drop"));
      lane.addEventListener("drop", (e) => {
        e.preventDefault(); lane.classList.remove("drop");
        const id = e.dataTransfer.getData("text/plain");
        const d = O.byId(broker ? ws.brokerDeals : ws.deals, id);
        if (d && d.stage !== lane.dataset.stage) run(broker ? "move_broker_deal" : "move_deal", { deal: id, stage: lane.dataset.stage });
      });
    });
  }

  // ── quick-add dialog ─────────────────────────────────────
  const FORMS = {
    contact: { title: "New contact", op: "create_contact", fields: [["name", "Name", "text", true], ["company", "Company"], ["email", "Email", "email"], ["phone", "Phone", "tel"], ["notes", "Notes", "textarea"]] },
    deal: { title: "New deal", op: "create_deal", fields: [["contact", "Contact", "contact", true], ["title", "Deal name", "text", true], ["value", "Value ($)", "number", true], ["stage", "Stage", "stage"]] },
    invoice: { title: "New invoice", op: "create_invoice", fields: [["contact", "Who owes you", "contact", true], ["amount", "Amount ($)", "number", true], ["description", "For"], ["dueDate", "Due", "date"]] },
    task: { title: "New task", op: "create_task", fields: [["title", "Task", "text", true], ["dueDate", "Due", "date"], ["contact", "Contact (optional)", "contact"]] },
    goal: { title: "New goal", op: "create_goal", fields: [["title", "Goal", "text", true], ["metric", "Track it by", "metric"], ["target", "Target", "number", true],
      ["deadline", "Deadline (optional for monthly goals)", "date-empty"], ["unit", "Unit (manual goals, e.g. posts)"], ["why", "Why it matters"], ["milestones", "Milestones (one per line)", "textarea"]] },
    transaction: { title: "New transaction", op: "add_transaction", fields: [["type", "Type", "select:expense,income"], ["amount", "Amount ($)", "number", true], ["category", "Category", "category"], ["note", "Note"], ["date", "Date", "date"]] },
    listing: { title: "New listing (something for sale)", op: "create_listing", fields: [["title", "What is it", "text", true], ["category", "Category", "text"], ["price", "Asking price ($)", "number", true],
      ["location", "Location"], ["owner", "Seller (optional)", "contact"], ["notes", "Key features (used for matching)", "textarea"]] },
    request: { title: "New buyer request", op: "create_request", fields: [["title", "What they want", "text", true], ["category", "Category", "text"], ["budgetMin", "Budget from ($)", "number"],
      ["budgetMax", "Budget up to ($)", "number"], ["location", "Location"], ["client", "Buyer (optional)", "contact"], ["notes", "Must-haves (used for matching)", "textarea"]] },
  };
  function openForm(kind) {
    const f = FORMS[kind];
    $("#dlg-title").textContent = f.title;
    const opts = ws.contacts.map((c) => `<option>${esc(c.name)}</option>`).join("");
    if (["deal", "invoice"].includes(kind) && !ws.contacts.length) { toast("Add a contact first"); return openForm("contact"); }
    $("#dlg-body").innerHTML = f.fields.map(([k, label, type, req]) => {
        const r = req ? "required" : "";
        let input;
        if (type === "textarea") input = `<textarea name="${k}" rows="3"></textarea>`;
        else if (type === "contact") input = `<select name="${k}" ${r}>${req ? "" : "<option value=''>—</option>"}${opts}</select>`;
        else if (type === "stage") input = `<select name="${k}">${O.STAGES.map((s) => `<option>${s}</option>`).join("")}</select>`;
        else if (type === "metric") input = `<select name="${k}">${Object.entries(O.METRICS).map(([v, m]) => `<option value="${v}">${esc(m.label)}${m.auto ? " · auto" : ""}</option>`).join("")}</select>`;
        else if (type && type.startsWith("select:")) input = `<select name="${k}">${type.slice(7).split(",").map((v) => `<option>${v}</option>`).join("")}</select>`;
        else if (type === "category") input = `<input name="${k}" list="dlg-cats" /><datalist id="dlg-cats">${O.txCategories(ws).map((c) => `<option>${esc(c)}</option>`).join("")}</datalist>`;
        else if (type === "date-empty") input = `<input name="${k}" type="date" />`;
        else input = `<input name="${k}" type="${type || "text"}" ${r} ${type === "number" ? 'min="0" step="any"' : ""} ${type === "date" ? `value="${today()}"` : ""} />`;
        return `<label>${label}</label>${input}`;
      }).join("");
    const dlg = $("#dlg");
    dlg.dataset.kind = kind;
    dlg.showModal();
    const first = $("#dlg-body input, #dlg-body select"); if (first) first.focus();
  }
  $("#dlg").addEventListener("close", () => {
    const dlg = $("#dlg");
    if (dlg.returnValue !== "ok") return;
    const f = FORMS[dlg.dataset.kind];
    const args = Object.fromEntries(new FormData($("#dlg-form")));
    if (typeof args.milestones === "string") args.milestones = args.milestones.split("\n").map((x) => x.trim()).filter(Boolean);
    run(f.op, args);
  });
  $("#btn-new").addEventListener("click", () => {
    const kind = { pipeline: "deal", invoices: "invoice", contacts: "contact", tasks: "task", goals: "goal", money: "transaction", brokering: "listing" }[view];
    if (kind) return openForm(kind);
    openJarvis(); $("#j-input").value = "Add "; $("#j-input").focus();
  });

  // ── backup ───────────────────────────────────────────────
  $("#btn-export").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(ws, null, 2)], { type: "application/json" }));
    a.download = `oweful-backup-${today()}.json`; a.click(); URL.revokeObjectURL(a.href);
  });
  $("#file-import").addEventListener("change", async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try { ws = O.normalize(JSON.parse(await file.text())); save(); toast("Backup restored"); } catch { toast("That file isn't an Oweful backup"); }
    e.target.value = "";
  });
  $("#btn-reset").addEventListener("click", () => { if (confirm("Replace all data with the demo workspace?")) { ws = O.demo(); brief = null; save(); toast("Demo data loaded"); } });

  // ═════════════════════ Jarvis ═════════════════════════════
  const log = $("#j-log"), input = $("#j-input"), orb = $("#orb"), status = $("#j-status");
  const convo = []; // [{role, content}]
  let busy = false;
  const SUGGEST = ["Brief me", "Am I on track for my goals?", "Where is my money going?", "Find my best broker match", "I spent $120 on software", "Maya paid her invoice"];
  $("#j-suggest").innerHTML = SUGGEST.map((s) => `<button type="button" data-ask="${esc(s)}">${esc(s)}</button>`).join("");

  function openJarvis() { $("#jarvis").classList.add("open"); }
  $("#fab").addEventListener("click", () => { openJarvis(); input.focus(); });
  $("#btn-jclose").addEventListener("click", () => $("#jarvis").classList.remove("open"));
  $("#btn-cmd").addEventListener("click", () => { openJarvis(); input.focus(); });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openJarvis(); input.focus(); input.select(); }
    if (e.key === "Escape" && document.activeElement === input) input.blur();
  });

  function bubble(text, who) {
    const el = document.createElement("div");
    el.className = "msg " + who;
    el.innerHTML = who === "user" ? esc(text) : fmt(text);
    log.appendChild(el); log.scrollTop = log.scrollHeight;
    return el;
  }
  function setMode(mode) {
    orb.className = "orb" + (mode ? " " + mode : "");
    status.textContent = { think: "Thinking…", listen: "Listening…", "": "Ready" }[mode || ""];
  }
  bubble("Hi, I'm Jarvis. I see your goals, cashflow, broker deals, pipeline and who owes you. Tell me what happened (“spent $40 on ads”, “the Northwind sublet closed”) or ask “am I on track?”. Press ⌘K anytime.", "bot");

  $("#j-form").addEventListener("submit", (e) => { e.preventDefault(); const t = input.value.trim(); if (t) send(t); });

  async function send(text) {
    if (busy) return;
    busy = true; input.value = ""; setMode("think");
    bubble(text, "user");
    convo.push({ role: "user", content: text });
    const startRev = rev;
    try {
      const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: convo.slice(-24), workspace: ws, today: today() }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data.reply) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.actions && data.actions.length) {
        const box = document.createElement("div"); box.className = "acts";
        box.innerHTML = data.actions.map((a) => `<span class="${a.ok ? "" : "fail"}">${esc(a.result)}</span>`).join("");
        log.appendChild(box);
      }
      if (data.workspace && data.actions && data.actions.some((a) => a.ok)) {
        if (rev === startRev) { ws = O.normalize(data.workspace); save(); }
        else toast("You edited something while Jarvis was working — your edit was kept; ask again to apply Jarvis's change.");
      }
      const reply = data.reply || "Done.";
      convo.push({ role: "assistant", content: reply });
      bubble(reply, "bot");
      if (/brief|focus|rundown/i.test(text)) { brief = reply; if (view === "today") render(); }
      speak(reply);
    } catch (err) {
      const local = localAnswer(text);
      convo.pop();
      bubble(local ? local + "\n\n(Offline mode — connect the AI backend for full Jarvis.)" : `I couldn't reach the AI backend (${err.message}). Check that ANTHROPIC_API_KEY is set on the server.`, local ? "bot" : "bot err");
      if (local) speak(local);
    } finally {
      busy = false; setMode(""); log.scrollTop = log.scrollHeight;
    }
  }

  // tiny offline fallback so the demo still answers basics without the API
  function localAnswer(text) {
    const t = text.toLowerCase();
    const m = O.metrics(ws);
    if (/owe|overdue|unpaid|money/.test(t)) {
      const unpaid = ws.invoices.filter((i) => !i.paidAt);
      if (!unpaid.length) return "Nobody owes you anything right now.";
      return `You're owed **${money(m.owed)}** across ${unpaid.length} invoices, **${money(m.overdue)}** overdue:\n` +
        unpaid.map((i) => `- ${O.contactName(ws, i.contactId)}: ${money(i.amount)} (${O.invoiceStatus(i)}, due ${i.dueDate})`).join("\n");
    }
    if (/brief|focus|today|next/.test(t)) {
      const a = O.nextActions(ws).slice(0, 4);
      return a.length ? "Top priorities:\n" + a.map((x) => "- " + x.text).join("\n") : "You're all caught up.";
    }
    if (/pipeline|deals?/.test(t)) return `Open pipeline is **${money(m.pipeline)}** (${money(m.weighted)} weighted) across ${m.openDeals} deals.`;
    return null;
  }

  // ── voice: speech in (Web Speech API) + speech out ───────
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $("#btn-mic");
  let rec = null, listening = false;
  if (!SR) { micBtn.title = "Voice input isn't supported in this browser (try Chrome or Safari)"; micBtn.style.opacity = .4; }
  function listen() {
    if (!SR) return toast("Voice input isn't supported in this browser");
    if (listening) { rec.stop(); return; }
    rec = new SR(); rec.lang = navigator.language || "en-US"; rec.interimResults = true; rec.continuous = false;
    let finalText = "";
    rec.onstart = () => { listening = true; micBtn.classList.add("on"); setMode("listen"); if ("speechSynthesis" in window) speechSynthesis.cancel(); };
    rec.onresult = (e) => {
      let interim = ""; finalText = "";
      for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
      input.value = finalText || interim;
    };
    rec.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") toast("Mic error: " + e.error); };
    rec.onend = () => { listening = false; micBtn.classList.remove("on"); setMode(""); const t = (finalText || input.value).trim(); if (t) send(t); };
    rec.start();
  }
  micBtn.addEventListener("click", listen);
  document.addEventListener("keydown", (e) => {
    if (e.code === "Space" && document.activeElement === input && !input.value && !e.repeat) { e.preventDefault(); listen(); }
  });

  const voiceBtn = $("#btn-voice-out");
  function syncVoiceBtn() { voiceBtn.textContent = prefs.speak ? "🔊" : "🔈"; voiceBtn.setAttribute("aria-pressed", String(prefs.speak)); }
  voiceBtn.addEventListener("click", () => { prefs.speak = !prefs.speak; safeSet(PREF, JSON.stringify(prefs)); syncVoiceBtn(); if (!prefs.speak && "speechSynthesis" in window) speechSynthesis.cancel(); toast(prefs.speak ? "Jarvis will read replies aloud" : "Voice replies off"); });
  syncVoiceBtn();
  function speak(text) {
    if (!prefs.speak || !("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, "").replace(/^- /gm, "").slice(0, 600));
    u.rate = 1.05; u.lang = navigator.language || "en-US";
    speechSynthesis.speak(u);
  }

  // ── installable app (PWA) ────────────────────────────────
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});

  if (!safeGet(KEY)) save(); else render();
})();
