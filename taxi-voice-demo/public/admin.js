{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const state = { days: 7, channel: "phone", cfg: null, selected: null };
  const get = (u) => fetch(u).then((r) => r.json());
  const hhmm = (ms) => new Date(ms).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const OUTCOME = { booked: "Booked", completed: "Handled", transferred: "Passed to a person", abandoned: "Caller hung up", error: "Problem" };
  const TOOL = { find_address: "Looked up address", get_quote: "Got a quote", create_booking: "Created booking", get_booking_status: "Checked booking status", cancel_booking: "Cancelled booking", log_lost_property: "Logged lost property", transfer_to_human: "Put through to a person", end_call: "Ended the call" };

  async function loadConfig() {
    const c = (state.cfg = await get("/api/config"));
    $("operator").textContent = c.operator;
    const sw = $("aiSwitch");
    sw.textContent = c.aiEnabled ? "AI answering: ON" : "AI answering: OFF (calls go to the team)";
    sw.classList.toggle("off", !c.aiEnabled);
    const chip = (label, ok, text) => `<span class="chip ${ok ? "ok" : "bad"}">${esc(label)}: <b>${esc(text)}</b></span>`;
    $("chips").innerHTML =
      chip("Phone line", c.phoneLine, c.phoneLine ? "connected" : "not set up") +
      chip("Human line", c.humanNumberSet, c.humanNumberSet ? "set" : "not set") +
      chip("Texts", c.sms, c.sms ? "on" : "off") +
      chip("Dispatch", c.dispatch !== "mock", c.dispatch === "mock" ? "mock (not real)" : "connected") +
      chip("AI key", c.apiKeyPresent, c.apiKeyPresent ? "set" : "missing");
    $("warnings").innerHTML = c.warnings.map((w) => `<li>${esc(w)}</li>`).join("");
  }

  $("aiSwitch").addEventListener("click", async () => {
    const turnOn = !state.cfg.aiEnabled;
    $("aiSwitch").disabled = true;
    await fetch("/api/admin/ai-enabled", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: turnOn }) });
    $("aiSwitch").disabled = false;
    loadConfig();
  });

  async function loadSummary() {
    const s = await get(`/api/admin/summary?days=${state.days}${state.channel ? "&channel=" + state.channel : ""}`);
    const tile = (v, l, lead) => `<div class="tile${lead ? " lead" : ""}"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
    $("tiles").innerHTML =
      tile(s.calls.toLocaleString("en-GB"), "calls answered") +
      tile(s.handledByAiPct + "%", "handled by the AI", true) +
      tile(s.outcomes.booked, "bookings made") +
      tile(s.outcomes.transferred, "passed to a person") +
      tile(s.outcomes.abandoned + s.outcomes.error, "hung up or failed") +
      tile(mmss(s.avgSeconds), "average call") +
      tile(s.costPerCallPence.toFixed(1) + "p", "est. cost per call") +
      tile(s.liveCalls, "calls in progress");
    const max = Math.max(1, ...s.perDay.map((d) => d.calls));
    const rows = state.days === 1 ? s.perDay : s.perDay.slice(-14);
    $("days").innerHTML = rows
      .map((d) => {
        const label = new Date(d.day + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
        return `<div class="day"><span>${esc(label)}</span><div class="track"><div class="ai" style="width:${(d.ai / max) * 100}%"></div><div class="rest" style="width:${((d.calls - d.ai) / max) * 100}%"></div></div><span class="n">${d.ai} of ${d.calls}</span></div>`;
      })
      .join("");
  }

  async function loadCalls() {
    const { calls } = await get("/api/admin/calls");
    const list = calls.filter((c) => !state.channel || c.channel === state.channel);
    $("noCalls").hidden = list.length > 0;
    const usdToGbp = state.cfg?.usdToGbp ?? 0.78;
    const perMin = state.cfg?.voiceStackUsdPerMin ?? 0.08;
    $("calls").innerHTML = list
      .map((c) => {
        const secs = c.ended_at ? (c.ended_at - c.started_at) / 1000 : (Date.now() - c.started_at) / 1000;
        const cost = ((c.llm_usd || 0) + (secs / 60) * perMin) * usdToGbp * 100;
        const out = c.live ? "live" : c.outcome || "error";
        return `<tr data-id="${esc(c.id)}" class="${c.id === state.selected ? "sel" : ""}"><td>${esc(hhmm(c.started_at))}</td><td>${esc(c.phone)}</td><td>${c.channel === "phone" ? "Phone" : "Test"}</td><td>${mmss(secs)}</td><td><span class="out ${esc(out)}">${esc(c.live ? "In progress" : OUTCOME[out] || out)}</span>${c.booking_ref ? " " + esc(c.booking_ref) : ""}</td><td>${cost.toFixed(1)}p</td></tr>`;
      })
      .join("");
  }

  $("calls").addEventListener("click", async (e) => {
    const tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    state.selected = tr.dataset.id;
    document.querySelectorAll("#calls tr").forEach((r) => r.classList.toggle("sel", r === tr));
    const { call, events } = await get("/api/admin/calls/" + state.selected);
    $("detailTitle").textContent = `Call from ${call.phone}`;
    $("detailMeta").textContent = `${hhmm(call.started_at)} · ${call.channel === "phone" ? "phone line" : "test console"} · ${OUTCOME[call.outcome] || "in progress"}${call.booking_ref ? " · " + call.booking_ref : ""}`;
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

  const refresh = () => Promise.all([loadSummary(), loadCalls()]).catch(() => {});
  loadConfig().then(refresh);
  // Refresh when a call starts or ends, and every 30 seconds as a fallback.
  let timer = null;
  const es = new EventSource("/api/board");
  es.onmessage = (m) => {
    if (JSON.parse(m.data).type !== "call") return;
    clearTimeout(timer);
    timer = setTimeout(refresh, 400);
  };
  setInterval(refresh, 30_000);
}
