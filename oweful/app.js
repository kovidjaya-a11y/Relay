/* ═══════════════════════════════════════════════════════════
   Oweful OS — app shell
   Views: Today · Pipeline · Money owed · Contacts · Tasks
   Jarvis: chat + voice assistant backed by /api/os (Claude + tools)
   Data: localStorage for this prototype (export/import for backups)
   ═══════════════════════════════════════════════════════════ */
(function () {
  "use strict";
  const O = window.OwefulOps;
  const KEY = "oweful.ws.v1";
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
  const TITLES = { today: "Today", pipeline: "Pipeline", money: "Money owed", contacts: "Contacts", tasks: "Tasks" };
  let view = (location.hash || "#today").slice(1);
  if (!TITLES[view]) view = "today";
  let moneyFilter = "unpaid", contactQuery = "";
  let brief = null; // last AI briefing text

  document.querySelectorAll(".nav").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
  function go(v) { view = v; history.replaceState(null, "", "#" + v); render(); $(".main").scrollTop = 0; }

  function render() {
    document.querySelectorAll(".nav").forEach((b) => b.classList.toggle("on", b.dataset.view === view));
    $("#view-title").textContent = TITLES[view];
    const m = O.metrics(ws);
    const bo = $("#badge-overdue"); bo.hidden = !m.overdueCount; bo.textContent = m.overdueCount;
    const bt = $("#badge-tasks"); bt.hidden = !m.tasksDue; bt.textContent = m.tasksDue;
    $("#view").innerHTML = VIEWS[view](m);
    if (view === "pipeline") wireBoard();
    if (view === "contacts") { const q = $("#q"); q.value = contactQuery; q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  // ── views ────────────────────────────────────────────────
  const VIEWS = {
    today(m) {
      const acts = O.nextActions(ws);
      return `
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
              <b>${esc(d.title)}</b><div class="sub"><span>${esc(O.contactName(ws, d.contactId))}</span><span class="amt">${money(d.value)}</span></div></div>`;
          }).join("") || `<div class="empty">Drop here</div>`}
        </div>`;
      }).join("");
      return `<div class="toolbar"><span class="sub">Drag deals between stages. Amber edge = idle 7+ days.</span>
        <button class="mini" data-ask="Review my pipeline. Which deals are at risk and what should I do about each?">✦ Review pipeline</button></div>
        <div class="board">${lanes}</div>`;
    },
    money() {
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
  function kpi(label, n, sub, alert) { return `<div class="card kpi${alert ? " alert" : ""}"><h3>${label}</h3><div class="n">${n}</div><div class="s">${esc(sub)}</div></div>`; }
  function actionRow(a) {
    let btn = "";
    if (a.kind === "collect") btn = `<button class="mini" data-ask="Draft a payment reminder for ${esc(O.byId(ws.invoices, a.invoiceId).number)}.">✦ Draft reminder</button>`;
    else if (a.kind === "deal") btn = `<button class="mini" data-ask="Draft a short follow-up to move the deal ${esc(O.byId(ws.deals, a.dealId).title)} forward.">✦ Follow up</button>`;
    else if (a.kind === "touch") btn = `<button class="mini" data-ask="Draft a friendly check-in message to ${esc(O.contactName(ws, a.contactId))}.">✦ Check in</button>`;
    else if (a.kind === "task") btn = `<button class="mini" data-op="complete_task" data-arg="${a.taskId}">Done</button>`;
    return `<li><span class="dot k-${a.kind}"></span><span class="grow">${esc(a.text)}</span>${btn}</li>`;
  }

  // ── global click delegation ──────────────────────────────
  document.addEventListener("click", (e) => {
    const ask = e.target.closest("[data-ask]");
    if (ask) { openJarvis(); send(ask.dataset.ask); return; }
    const op = e.target.closest("[data-op]");
    if (op) {
      const map = { mark_paid: { invoice: op.dataset.arg }, complete_task: { task: op.dataset.arg } };
      try { const r = O.apply(ws, op.dataset.op, map[op.dataset.op]); save(); toast(r.result); } catch (err) { toast(err.message); }
      return;
    }
    const f = e.target.closest("[data-filter]");
    if (f) { moneyFilter = f.dataset.filter; render(); }
  });
  document.addEventListener("input", (e) => { if (e.target.id === "q") { contactQuery = e.target.value; render(); } });

  // ── pipeline drag & drop ─────────────────────────────────
  function wireBoard() {
    document.querySelectorAll(".deal").forEach((el) => el.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", el.dataset.id)));
    document.querySelectorAll(".lane").forEach((lane) => {
      lane.addEventListener("dragover", (e) => { e.preventDefault(); lane.classList.add("drop"); });
      lane.addEventListener("dragleave", () => lane.classList.remove("drop"));
      lane.addEventListener("drop", (e) => {
        e.preventDefault(); lane.classList.remove("drop");
        const id = e.dataTransfer.getData("text/plain");
        const d = O.byId(ws.deals, id);
        if (d && d.stage !== lane.dataset.stage) { const r = O.apply(ws, "move_deal", { deal: id, stage: lane.dataset.stage }); save(); toast(r.result); }
      });
    });
  }

  // ── quick-add dialog ─────────────────────────────────────
  const FORMS = {
    contact: { title: "New contact", op: "create_contact", fields: [["name", "Name", "text", true], ["company", "Company"], ["email", "Email", "email"], ["phone", "Phone", "tel"], ["notes", "Notes", "textarea"]] },
    deal: { title: "New deal", op: "create_deal", fields: [["contact", "Contact", "contact", true], ["title", "Deal name", "text", true], ["value", "Value ($)", "number", true], ["stage", "Stage", "stage"]] },
    invoice: { title: "New invoice", op: "create_invoice", fields: [["contact", "Who owes you", "contact", true], ["amount", "Amount ($)", "number", true], ["description", "For"], ["dueDate", "Due", "date"]] },
    task: { title: "New task", op: "create_task", fields: [["title", "Task", "text", true], ["dueDate", "Due", "date"], ["contact", "Contact (optional)", "contact"]] },
  };
  function openForm(kind) {
    const f = FORMS[kind];
    $("#dlg-title").textContent = f.title;
    const opts = ws.contacts.map((c) => `<option>${esc(c.name)}</option>`).join("");
    if (kind !== "contact" && kind !== "task" && !ws.contacts.length) { toast("Add a contact first"); return openForm("contact"); }
    $("#dlg-body").innerHTML = f.fields.map(([k, label, type, req]) => {
        const r = req ? "required" : "";
        let input;
        if (type === "textarea") input = `<textarea name="${k}" rows="3"></textarea>`;
        else if (type === "contact") input = `<select name="${k}" ${r}>${req ? "" : "<option value=''>—</option>"}${opts}</select>`;
        else if (type === "stage") input = `<select name="${k}">${O.STAGES.map((s) => `<option>${s}</option>`).join("")}</select>`;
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
    try { const r = O.apply(ws, f.op, args); save(); toast(r.result); } catch (err) { toast(err.message); }
  });
  $("#btn-new").addEventListener("click", () => {
    const kind = { pipeline: "deal", money: "invoice", contacts: "contact", tasks: "task" }[view];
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
  const SUGGEST = ["Who owes me money?", "Brief me", "Maya paid her invoice", "Add a $5k deal with Leo for a mobile app", "Remind me to call Sam Friday"];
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
  bubble("Hi, I'm Jarvis. I can see your clients, deals and who owes you. Tell me what happened (“Maya paid”, “new $4k deal with Leo”) or ask what to focus on. Press ⌘K anytime.", "bot");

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
