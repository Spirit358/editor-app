{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const els = {
    caller: $("caller"), callBtn: $("callBtn"), status: $("status"), timer: $("timer"),
    transcript: $("transcript"), sayForm: $("sayForm"), sayInput: $("sayInput"), sendBtn: $("sendBtn"),
    micBtn: $("micBtn"), voiceOn: $("voiceOn"), handsFree: $("handsFree"), chips: $("chips"),
    orders: $("orders"), messages: $("messages"), toolLog: $("toolLog"),
    live: $("live"), mMin: $("mMin"), mLlm: $("mLlm"), mVoice: $("mVoice"), mTotal: $("mTotal"),
  };

  let config = { voiceStackUsdPerMin: 0.08, usdToLocal: 0.78, currency: "£", voiceLanguage: "en-GB", words: { container: "skip" } };
  const state = { callId: null, startedAt: 0, ended: false, busy: false, llmUsd: 0, pendingText: null, timerId: null };

  // ---------- Config ----------
  let CHIPS = [];
  // Running costs in the business's own money: pence for small UK amounts, otherwise two decimals.
  const cost = (usd) => {
    const v = usd * config.usdToLocal;
    return config.currency === "£" && v < 1 ? `${(v * 100).toFixed(1)}p` : `${config.currency}${v.toFixed(2)}`;
  };
  fetch("/api/config").then((r) => r.json()).then((c) => {
    config = c;
    $("operator").textContent = c.business;
    document.title = `${c.business}: AI order line`;
    $("keyWarning").hidden = c.apiKeyPresent;
    $("modelNote").textContent = `Running on ${c.model}. The office is ${c.officeOpen ? "open" : "closed"} right now, which changes what the assistant offers. Costs are estimates: ${cost(c.voiceStackUsdPerMin)} a minute for the phone line and speech, plus the AI model.`;
    els.caller.innerHTML = c.callers.map((x) => `<option value="${esc(x.phone)}">${esc(x.label)}</option>`).join("");
    $("reset").hidden = !c.demo;
    CHIPS = c.thingsToTry;
    els.chips.innerHTML = CHIPS.map((x, i) => `<button type="button" data-i="${i}">${esc(x.text)}</button>`).join("");
    els.chips.closest(".try").hidden = !CHIPS.length;
    $("prices").innerHTML = c.priceList.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.price)}</td><td>${esc(x.note)}</td></tr>`).join("");
    pickVoice();
    tick();
  });

  els.chips.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-i]");
    if (!b) return;
    const chip = CHIPS[Number(b.dataset.i)];
    if (state.callId && !state.ended) {
      if (!state.busy) sendTurn(chip.text);
      return;
    }
    els.caller.value = chip.caller;
    state.pendingText = chip.text;
    startCall();
  });

  // ---------- Transcript ----------
  function addMsg(kind, text, who) {
    els.transcript.querySelector(".empty")?.remove();
    const div = document.createElement("div");
    div.className = `msg ${kind}`;
    if (who) {
      const w = document.createElement("span");
      w.className = "who";
      w.textContent = who;
      div.append(w);
    }
    const body = document.createElement("span");
    body.className = "body";
    body.textContent = text;
    div.append(body);
    els.transcript.append(div);
    els.transcript.scrollTop = els.transcript.scrollHeight;
    return div;
  }
  let interimEl = null;
  function showInterim(text) {
    if (!interimEl) interimEl = addMsg("caller interim", "", "Caller");
    interimEl.querySelector(".body").textContent = text;
    els.transcript.scrollTop = els.transcript.scrollHeight;
  }
  function clearInterim() { interimEl?.remove(); interimEl = null; }

  function setStatus(s) { els.status.textContent = s; }
  function setControls() {
    const inCall = !!state.callId && !state.ended;
    els.sayInput.disabled = els.sendBtn.disabled = !inCall || state.busy;
    els.micBtn.disabled = !inCall || !Recognition;
    els.callBtn.textContent = inCall ? "Hang up" : "Start call";
    els.callBtn.classList.toggle("hang", inCall);
    els.caller.disabled = inCall;
    els.live.hidden = !inCall;
  }

  // ---------- Cost meter ----------
  function tick() {
    if (!state.startedAt) return;
    const secs = Math.floor((Date.now() - state.startedAt) / 1000);
    const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    els.timer.textContent = els.mMin.textContent = mmss;
    const voiceUsd = (secs / 60) * config.voiceStackUsdPerMin;
    els.mVoice.textContent = cost(voiceUsd);
    els.mLlm.textContent = cost(state.llmUsd);
    els.mTotal.textContent = cost(voiceUsd + state.llmUsd);
  }

  // ---------- Speech out ----------
  const synth = window.speechSynthesis;
  let voice = null;
  function pickVoice() {
    const vs = synth?.getVoices() || [];
    const lang = config.voiceLanguage;
    voice = vs.find((v) => v.lang === lang && /Natural|Google UK English Female|Google US English|Sonia|Libby|Aria|Jenny/i.test(v.name))
      || vs.find((v) => v.lang === lang) || vs.find((v) => v.lang?.startsWith("en")) || null;
  }
  if (synth) { pickVoice(); synth.onvoiceschanged = pickVoice; }

  let speaking = 0;
  let turnStreaming = false;
  let onAllSpoken = null;
  function speak(text) {
    if (!text.trim()) return;
    if (!synth || !els.voiceOn.checked) return;
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = config.voiceLanguage;
    u.rate = 1.05;
    speaking++;
    u.onend = u.onerror = () => { speaking--; maybeFinished(); };
    synth.speak(u);
  }
  function maybeFinished() {
    if (speaking <= 0 && !turnStreaming && onAllSpoken) {
      const f = onAllSpoken;
      onAllSpoken = null;
      f();
    }
  }
  function stopSpeaking() { synth?.cancel(); speaking = 0; }

  // ---------- Speech in ----------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  function startListening() {
    if (!Recognition || !state.callId || state.ended || state.busy) return;
    stopSpeaking();
    rec?.abort();
    rec = new Recognition();
    rec.lang = config.voiceLanguage;
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (const r of e.results) (r.isFinal ? (finalText = r[0].transcript) : (interim += r[0].transcript));
      if (!finalText) showInterim(interim);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setStatus("Microphone blocked: allow it in the browser, or type instead");
      else if (e.error === "no-speech") setStatus("Didn't hear anything: press the mic to talk");
    };
    rec.onend = () => {
      els.micBtn.setAttribute("aria-pressed", "false");
      clearInterim();
      rec = null;
      if (finalText.trim()) sendTurn(finalText.trim());
      else if (els.status.textContent === "Listening…") setStatus("Press the mic to talk, or type");
    };
    rec.start();
    els.micBtn.setAttribute("aria-pressed", "true");
    setStatus("Listening…");
  }
  function stopListening() { rec?.stop(); }
  els.micBtn.addEventListener("click", () => (rec ? stopListening() : startListening()));

  function afterAgentFinished() {
    if (state.ended) return finishCall();
    if (state.pendingText) {
      const t = state.pendingText;
      state.pendingText = null;
      return sendTurn(t);
    }
    if (els.handsFree.checked && Recognition) startListening();
    else setStatus("Your turn: press the mic or type");
  }

  // ---------- Calls ----------
  async function startCall() {
    stopSpeaking();
    els.transcript.innerHTML = "";
    els.toolLog.innerHTML = "";
    state.llmUsd = 0;
    state.ended = false;
    els.callBtn.disabled = true;
    setStatus("Connecting…");
    try {
      const r = await fetch("/api/calls", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: els.caller.value }) });
      const data = await r.json();
      state.callId = data.id;
      state.startedAt = Date.now();
      clearInterval(state.timerId);
      state.timerId = setInterval(tick, 500);
      addMsg("system", `Call connected: ${els.caller.selectedOptions[0]?.textContent || "caller"}`);
      addMsg("agent", data.greeting, "Assistant");
      setControls();
      setStatus("Assistant speaking…");
      onAllSpoken = afterAgentFinished;
      speak(data.greeting);
      maybeFinished();
    } catch (err) {
      setStatus("Could not start the call");
    } finally {
      els.callBtn.disabled = false;
    }
  }

  function finishCall(note) {
    clearInterval(state.timerId);
    tick();
    rec?.abort();
    const outcome = note || (state.ended === "transferred" ? "Put through to a person" : "Call ended");
    addMsg("system", outcome);
    setStatus(outcome);
    state.ended = state.ended || "ended";
    state.callId = null;
    setControls();
  }

  els.callBtn.addEventListener("click", () => {
    if (state.callId && !state.ended) {
      stopSpeaking();
      fetch(`/api/calls/${state.callId}/hangup`, { method: "POST" }).catch(() => {});
      state.ended = "ended";
      finishCall("You hung up");
    } else startCall();
  });

  els.sayForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = els.sayInput.value.trim();
    if (t && !state.busy) { els.sayInput.value = ""; sendTurn(t); }
  });

  function logTool(name, input, result, isError) {
    const li = document.createElement("li");
    const nice = {
      get_quote: "Worked out a price", check_date: "Checked the diary", create_order: "Booked the order",
      find_orders: "Looked up orders", book_collection: "Collection", book_exchange: "Exchange", cancel_order: "Cancellation",
      take_message: "Took a message", transfer_to_human: "Put through to a person", end_call: "Ended the call",
    }[name] || name;
    const t = document.createElement("span");
    t.className = "tool" + (isError ? " err" : "");
    const pending = result && typeof result === "object" && (result.not_booked_yet || result.not_cancelled_yet || result.not_booked);
    t.textContent = nice + (isError ? " (refused)" : pending ? " (checking first)" : "");
    const d = document.createElement("div");
    d.className = "meta";
    d.textContent = `${JSON.stringify(input)} → ${typeof result === "string" ? result : JSON.stringify(result)}`;
    li.append(t, d);
    els.toolLog.append(li);
  }

  async function sendTurn(text) {
    if (!state.callId || state.ended || state.busy) return;
    rec?.abort();
    stopSpeaking();
    state.busy = true;
    setControls();
    addMsg("caller", text, "Caller");
    setStatus("Thinking…");
    let agentEl = null;
    let spoken = "";
    let buffer = "";
    turnStreaming = true;
    onAllSpoken = afterAgentFinished;

    const flushSentences = (final) => {
      // Speak whole sentences as soon as they arrive so replies start quickly.
      let m;
      while ((m = buffer.match(/^([\s\S]*?[.!?])(\s+)/))) {
        speak(m[1]);
        buffer = buffer.slice(m[0].length);
      }
      if (final && buffer.trim()) { speak(buffer); buffer = ""; }
    };

    try {
      const r = await fetch(`/api/calls/${state.callId}/turn`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!r.ok || !r.body) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${r.status}`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let raw = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        raw += dec.decode(value, { stream: true });
        let idx;
        while ((idx = raw.indexOf("\n\n")) >= 0) {
          const chunk = raw.slice(0, idx);
          raw = raw.slice(idx + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.type === "text") {
            if (!agentEl || agentEl.dataset.closed) { agentEl = addMsg("agent", "", "Assistant"); spoken = ""; }
            spoken += ev.delta;
            agentEl.querySelector(".body").textContent = spoken;
            els.transcript.scrollTop = els.transcript.scrollHeight;
            buffer += ev.delta;
            flushSentences(false);
            setStatus("Assistant speaking…");
          } else if (ev.type === "tool") {
            if (agentEl) agentEl.dataset.closed = "1";
            flushSentences(true);
            logTool(ev.name, ev.input, ev.result, ev.isError);
            if (ev.name !== "end_call" && ev.name !== "transfer_to_human") setStatus("Checking the system…");
          } else if (ev.type === "usage") {
            state.llmUsd = ev.llmUsd;
            tick();
          } else if (ev.type === "end") {
            state.ended = ev.reason;
          } else if (ev.type === "error") {
            addMsg("system", `Problem: ${ev.message}`);
          }
        }
      }
    } catch (err) {
      addMsg("system", `Problem: ${err.message}`);
    } finally {
      flushSentences(true);
      state.busy = false;
      turnStreaming = false;
      setControls();
      maybeFinished();
    }
  }

  // ---------- Order book ----------
  let data = { orders: [], messages: [] };
  let newest = null;
  const STATUS = { booked: "Booked", on_hire: "On site", collection_booked: "Collection booked", collected: "Collected", completed: "Done", cancelled: "Cancelled" };
  const SLOT = { am: "morning", pm: "afternoon", any: "any time" };
  const day = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString(config.voiceLanguage, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const time = (ms) => new Date(ms).toLocaleTimeString(config.voiceLanguage, { hour: "2-digit", minute: "2-digit" });
  const money = (n) => config.currency + (Number.isInteger(n) ? n : n.toFixed(2));

  function renderBoard() {
    const shown = data.orders.slice(0, 12);
    els.orders.innerHTML = shown.length ? shown.map((o) => `
      <article class="card${o.ref === newest ? " new" : ""}">
        <div class="row1">
          <span class="ref">${esc(o.ref)}</span>
          <span>${o.source === "ai" ? '<span class="pill ai">Taken by AI</span> ' : ""}<span class="pill ${esc(o.status)}">${esc(STATUS[o.status] || o.status)}</span></span>
        </div>
        <div class="route"><b>${esc(o.item_name)}</b> · ${esc(o.address)}, ${esc(o.postcode)}</div>
        <div class="meta">${esc(o.customer_name)} · ${esc(o.phone)} · ${esc(o.status === "booked" ? (o.kind === "hire" ? "delivery " : "visit ") : "delivered ")}${esc(day(o.date))}${o.status === "booked" ? ", " + esc(SLOT[o.slot]) : ""} · ${esc(money(o.total))} · ${esc(o.payment.replace(/_/g, " "))}</div>
        ${o.collection_date ? `<div class="meta">Collection ${esc(day(o.collection_date))}${o.extra_charge ? ` · extra days ${esc(money(o.extra_charge))}` : ""}</div>` : ""}
        ${o.on_road || o.heavy_waste || o.lines.length > 1 ? `<div class="meta">${[o.on_road ? "On the road" : "", o.heavy_waste ? "Heavy waste" : "", ...o.lines.slice(1).map((l) => `${l.label} ${money(l.amount)}`)].filter(Boolean).map(esc).join(" · ")}</div>` : ""}
        ${o.waste ? `<div class="meta">Waste: ${esc(o.waste)}</div>` : ""}
        ${o.notes ? `<div class="meta">Note: ${esc(o.notes)}</div>` : ""}
      </article>`).join("") : '<p class="none">No orders</p>';
    els.messages.innerHTML = data.messages.length ? data.messages.slice(0, 8).map((m) => `
      <article class="card"><div class="row1"><span class="ref">${m.kind === "transfer" ? "Put through" : m.urgent ? "Urgent call back" : "Call back"}</span><span class="meta">${time(m.at)}</span></div>
      <div>${esc(m.topic.replace(/_/g, " "))}</div><div class="meta">${esc(m.summary)} · ${esc(m.phone)}</div></article>`).join("") : '<p class="none">None yet</p>';
  }

  const es = new EventSource("/api/board");
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "snapshot") { data = { orders: ev.orders, messages: ev.messages }; newest = null; }
    else if (ev.type === "order") {
      const i = data.orders.findIndex((o) => o.ref === ev.order.ref);
      if (i >= 0) data.orders.splice(i, 1);
      data.orders.unshift(ev.order);
      if (ev.event !== "silent") newest = ev.order.ref;
    } else if (ev.type === "message") {
      const i = data.messages.findIndex((x) => x.id === ev.message.id);
      if (i >= 0) data.messages[i] = ev.message; else data.messages.unshift(ev.message);
    } else return;
    renderBoard();
  };

  $("reset").addEventListener("click", async () => {
    if (state.callId && !state.ended) { state.ended = "ended"; stopSpeaking(); finishCall("Reset"); }
    await fetch("/api/reset", { method: "POST" });
    els.toolLog.innerHTML = "";
  });

  setControls();
}
