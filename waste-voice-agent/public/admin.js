{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const state = { days: 7, channel: "phone", cfg: { currency: "£", usdToLocal: 0.78, voiceStackUsdPerMin: 0.08, voiceLanguage: "en-GB" }, selected: null, calls: [] };
  const get = (u) => fetch(u).then((r) => r.json());
  const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const lang = () => state.cfg.voiceLanguage;
  const hhmm = (ms) => new Date(ms).toLocaleString(lang(), { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const day = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString(lang(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const longDay = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString(lang(), { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const money = (n) => state.cfg.currency + (Number.isInteger(n) ? n.toLocaleString(lang()) : n.toFixed(2));
  const cost = (v) => (state.cfg.currency === "£" && v < 1 ? `${(v * 100).toFixed(1)}p` : `${state.cfg.currency}${v.toFixed(2)}`);
  const OUTCOME = { booked: "Order taken", completed: "Dealt with", quoted: "Price given", message: "Message taken", transferred: "Passed to a person", abandoned: "Caller hung up", error: "Problem" };
  const TOOL = { get_quote: "Worked out a price", check_date: "Checked the diary", create_order: "Booked the order", find_orders: "Looked up orders", book_collection: "Collection", book_exchange: "Exchange", cancel_order: "Cancellation", take_message: "Took a message", transfer_to_human: "Put through to a person", end_call: "Ended the call" };
  const SLOT = { am: "morning", pm: "afternoon", any: "any time" };

  async function loadConfig() {
    const c = (state.cfg = await get("/api/config"));
    $("operator").textContent = c.business;
    const sw = $("aiSwitch");
    sw.textContent = c.aiEnabled ? "AI answering: ON" : "AI answering: OFF (calls ring through to you)";
    sw.classList.toggle("off", !c.aiEnabled);
    const chip = (label, ok, text) => `<span class="chip ${ok ? "ok" : "bad"}">${esc(label)}: <b>${esc(text)}</b></span>`;
    $("chips").innerHTML =
      chip("Phone line", c.phoneLine, c.phoneLine ? "connected" : "not set up") +
      chip("Your number", c.humanNumberSet, c.humanNumberSet ? "set" : "not set") +
      chip("Texts", c.sms, c.sms ? "on" : "off") +
      chip("Order alerts", c.ownerAlerts, c.ownerAlerts ? "on" : "off") +
      chip("AI key", c.apiKeyPresent, c.apiKeyPresent ? "set" : "missing") +
      `<span class="chip">Office: <b>${c.officeOpen ? "open" : "closed"}</b></span>`;
    $("warnings").innerHTML = c.warnings.map((w) => `<li>${esc(w)}</li>`).join("");
  }

  $("aiSwitch").addEventListener("click", async () => {
    const turnOn = !state.cfg.aiEnabled;
    $("aiSwitch").disabled = true;
    await post("/api/admin/ai-enabled", { enabled: turnOn });
    $("aiSwitch").disabled = false;
    loadConfig();
  });

  async function loadSummary() {
    const s = await get(`/api/admin/summary?days=${state.days}${state.channel ? "&channel=" + state.channel : ""}`);
    const tile = (v, l, lead) => `<div class="tile${lead ? " lead" : ""}"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
    $("tiles").innerHTML =
      tile(s.calls.toLocaleString(lang()), "calls answered") +
      tile(money(s.orderValue), `from ${s.orders} order${s.orders === 1 ? "" : "s"} taken by the AI`, true) +
      tile(s.handledByAiPct + "%", "dealt with by the AI") +
      tile(s.outcomes.quoted, "given a price, no order") +
      tile(s.outcomes.message, "messages taken") +
      tile(s.outcomes.transferred, "passed to a person") +
      tile(s.outcomes.abandoned + s.outcomes.error, "hung up or failed") +
      tile(cost(s.costPerCall), "est. cost per call");
    const max = Math.max(1, ...s.perDay.map((d) => d.calls));
    const rows = state.days === 1 ? s.perDay : s.perDay.slice(-14);
    $("days").innerHTML = rows
      .map((d) => `<div class="day"><span>${esc(day(d.day))}</span><div class="track"><div class="ai" style="width:${(d.ai / max) * 100}%"></div><div class="rest" style="width:${((d.calls - d.ai) / max) * 100}%"></div></div><span class="n">${d.ai} of ${d.calls}</span></div>`)
      .join("");
  }

  // ---------- The order book ----------
  const btn = (label, action, ref, kind = "") => `<button type="button" class="act ${kind}" data-act="${action}" data-ref="${esc(ref)}">${esc(label)}</button>`;

  async function loadOrders() {
    const { orders, messages, today } = await get("/api/admin/orders");
    // Every lorry or van visit still to do, in date order.
    const jobs = [];
    for (const o of orders) {
      if (o.status === "booked" && !o.on_site) jobs.push({ date: o.date, type: o.kind === "clearance" ? "Clearance" : o.exchange_of ? "Exchange (drop empty)" : "Delivery", slot: SLOT[o.slot], o, actions: btn(o.kind === "clearance" ? "Done" : "Delivered", o.kind === "clearance" ? "done" : "delivered", o.ref) + btn("Cancel", "cancel", o.ref, "quiet") });
      if (o.status === "collection_booked") jobs.push({ date: o.collection_date, type: "Collection", slot: "", o, actions: btn("Collected", "collected", o.ref) });
    }
    jobs.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type));
    const byDate = new Map();
    for (const j of jobs) byDate.set(j.date, [...(byDate.get(j.date) || []), j]);
    $("jobs").innerHTML = jobs.length
      ? [...byDate.entries()]
          .map(([date, list]) => `<div class="jobday"><h4>${date === today ? "Today, " : ""}${esc(longDay(date))}${date < today ? ' <span class="late">not marked as done</span>' : ""} <span class="meta">${list.length} job${list.length === 1 ? "" : "s"}</span></h4>
            ${list.map((j) => `<div class="job"><div><b>${esc(j.type)}</b>${j.slot ? ` · ${esc(j.slot)}` : ""} · ${esc(j.o.item_name)}${j.o.source === "ai" ? ' <span class="pill ai">AI</span>' : ""}<div class="meta">${esc(j.o.ref)} · ${esc(j.o.address)}, ${esc(j.o.postcode)} · ${esc(j.o.customer_name)} ${esc(j.o.phone)} · ${esc(money(j.o.total))} ${esc(j.o.payment.replace(/_/g, " "))}${j.o.on_road ? " · ON ROAD" : ""}${j.o.heavy_waste ? " · heavy waste" : ""}</div>${j.o.waste || j.o.notes ? `<div class="meta">${esc([j.o.waste, j.o.notes].filter(Boolean).join(" · "))}</div>` : ""}</div><div class="acts">${j.actions}</div></div>`).join("")}</div>`)
          .join("")
      : '<p class="none">Nothing booked.</p>';

    const out = orders.filter((o) => o.kind === "hire" && (o.on_site || o.status === "collection_booked")).sort((a, b) => a.date.localeCompare(b.date));
    $("noOnsite").hidden = out.length > 0;
    $("onsite").innerHTML = out
      .map((o) => {
        const over = o.hire_ends < today && o.status !== "collection_booked";
        return `<tr><td><b>${esc(o.ref)}</b></td><td>${esc(o.item_name)}</td><td>${esc(o.address)}, ${esc(o.postcode)}</td><td>${esc(o.customer_name)} ${esc(o.phone)}</td><td>${esc(day(o.date))}</td><td>${esc(day(o.hire_ends))}${over ? ' <span class="late">over</span>' : ""}${o.status === "collection_booked" ? ` <span class="meta">collection ${esc(day(o.collection_date))}</span>` : ""}</td><td>${o.status === "booked" ? btn("Delivered", "delivered", o.ref) : btn("Collected", "collected", o.ref)}</td></tr>`;
      })
      .join("");

    const open = messages.filter((m) => m.kind === "callback" && !m.done);
    $("callbacks").innerHTML = open.length
      ? open.map((m) => `<article class="card${m.urgent ? " urgent" : ""}"><div class="row1"><span class="ref">${esc(m.phone)}${m.urgent ? " · URGENT" : ""}</span><span class="meta">${esc(hhmm(m.at))}</span></div><div>${esc(m.summary)}</div><div class="row1"><span class="meta">${esc(m.topic.replace(/_/g, " "))}</span><button type="button" class="act" data-msg="${esc(m.id)}">Done</button></div></article>`).join("")
      : '<p class="none">Nobody waiting for a call back.</p>';
  }

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("button.act");
    if (!b) return;
    if (b.dataset.act === "cancel" && !confirm(`Cancel order ${b.dataset.ref}?`)) return;
    b.disabled = true;
    const r = b.dataset.msg ? await post(`/api/admin/messages/${b.dataset.msg}/done`) : await post(`/api/admin/orders/${b.dataset.ref}/${b.dataset.act}`);
    if (!r.ok) alert((await r.json().catch(() => ({}))).error || "That did not work.");
    loadOrders();
  });

  // ---------- Calls ----------
  async function loadCalls() {
    const { calls } = await get("/api/admin/calls");
    state.calls = calls;
    const list = calls.filter((c) => !state.channel || c.channel === state.channel);
    $("noCalls").hidden = list.length > 0;
    const perMin = state.cfg.voiceStackUsdPerMin;
    $("calls").innerHTML = list
      .map((c) => {
        const secs = c.ended_at ? (c.ended_at - c.started_at) / 1000 : (Date.now() - c.started_at) / 1000;
        const out = c.live ? "live" : c.outcome || "error";
        const extra = c.order_ref ? " " + esc(c.order_ref) : c.outcome === "quoted" && c.quoted ? " " + esc(money(c.quoted)) : "";
        return `<tr data-id="${esc(c.id)}" class="${c.id === state.selected ? "sel" : ""}"><td>${esc(hhmm(c.started_at))}</td><td>${esc(c.phone)}</td><td>${c.channel === "phone" ? "Phone" : "Test"}</td><td>${mmss(secs)}</td><td><span class="out ${esc(out)}">${esc(c.live ? "In progress" : OUTCOME[out] || out)}</span>${extra}</td><td>${cost(((c.llm_usd || 0) + (secs / 60) * perMin) * state.cfg.usdToLocal)}</td></tr>`;
      })
      .join("");
    const chase = list.filter((c) => c.outcome === "quoted" && c.started_at > Date.now() - 7 * 86_400_000).slice(0, 8);
    $("chase").innerHTML = chase.length
      ? chase.map((c) => `<article class="card link" data-id="${esc(c.id)}"><div class="row1"><span class="ref">${esc(c.phone)}</span><span class="meta">${esc(hhmm(c.started_at))}</span></div><div>Quoted ${esc(money(c.quoted || 0))}${c.summary ? ` · ${esc(c.summary)}` : ""}</div><div class="meta">Read the call</div></article>`).join("")
      : '<p class="none">No open quotes in the last 7 days.</p>';
  }

  async function showCall(id) {
    state.selected = id;
    document.querySelectorAll("#calls tr").forEach((r) => r.classList.toggle("sel", r.dataset.id === id));
    const { call, events } = await get("/api/admin/calls/" + id);
    $("detailTitle").textContent = `Call from ${call.phone}`;
    $("detailMeta").textContent = `${hhmm(call.started_at)} · ${call.channel === "phone" ? "phone line" : "test console"} · ${OUTCOME[call.outcome] || "in progress"}${call.order_ref ? " · " + call.order_ref : ""}${call.summary ? " · " + call.summary : ""}`;
    const box = $("detail");
    box.hidden = false;
    box.innerHTML = events.length
      ? events
          .map((ev) => {
            if (ev.kind === "caller") return `<div class="msg caller"><span class="who">Caller</span>${esc(ev.text)}</div>`;
            if (ev.kind === "assistant") return `<div class="msg agent"><span class="who">Assistant${ev.data?.cutOff ? " (cut off)" : ""}</span>${esc(ev.text)}</div>`;
            if (ev.kind === "tool") {
              const r = ev.data?.result;
              return `<div class="msg tool"><b>${esc(TOOL[ev.text] || ev.text)}${ev.data?.isError ? " (refused)" : ""}</b><br>${esc(typeof r === "string" ? r : JSON.stringify(r))}</div>`;
            }
            return `<div class="msg system">${esc(ev.text)}${ev.data?.heard ? `: heard "${esc(ev.data.heard)}"` : ""}</div>`;
          })
          .join("")
      : '<p class="empty">The transcript has been deleted under the retention period.</p>';
    box.closest(".detail").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  $("calls").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (tr) showCall(tr.dataset.id);
  });
  $("chase").addEventListener("click", (e) => {
    const card = e.target.closest("[data-id]");
    if (card) showCall(card.dataset.id);
  });

  document.querySelectorAll("[data-days]").forEach((b) =>
    b.addEventListener("click", () => {
      state.days = Number(b.dataset.days);
      document.querySelectorAll("[data-days]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      loadSummary();
    }),
  );
  document.querySelectorAll("[data-channel]").forEach((b) =>
    b.addEventListener("click", () => {
      state.channel = b.dataset.channel;
      document.querySelectorAll("[data-channel]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      refresh();
    }),
  );

  const refresh = () => Promise.all([loadSummary(), loadCalls(), loadOrders()]).catch(() => {});
  loadConfig().then(refresh);
  // Refresh when anything changes, and every 30 seconds as a fallback.
  let timer = null;
  const es = new EventSource("/api/board");
  es.onmessage = (m) => {
    if (JSON.parse(m.data).type === "snapshot") return;
    clearTimeout(timer);
    timer = setTimeout(refresh, 400);
  };
  setInterval(refresh, 30_000);
}
