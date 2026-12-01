{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const els = {
    caller: $("caller"), callBtn: $("callBtn"), status: $("status"), timer: $("timer"),
    transcript: $("transcript"), sayForm: $("sayForm"), sayInput: $("sayInput"), sendBtn: $("sendBtn"),
    micBtn: $("micBtn"), voiceOn: $("voiceOn"), handsFree: $("handsFree"), chips: $("chips"),
    bookings: $("bookings"), handoffs: $("handoffs"), lost: $("lost"), toolLog: $("toolLog"),
    live: $("live"), mMin: $("mMin"), mLlm: $("mLlm"), mVoice: $("mVoice"), mTotal: $("mTotal"),
  };

  let config = { voiceStackUsdPerMin: 0.04, usdToGbp: 0.78 };
  const state = { callId: null, startedAt: 0, ended: false, busy: false, llmUsd: 0, pendingText: null, timerId: null };

  // ---------- Config ----------
  fetch("/api/config").then((r) => r.json()).then((c) => {
    config = c;
    $("operator").textContent = c.operator;
    $("keyWarning").hidden = c.apiKeyPresent;
    $("modelNote").textContent = `Running on ${c.model}, dispatch: ${c.dispatch}. Costs are estimates. Voice cost uses ${(c.voiceStackUsdPerMin * c.usdToGbp * 100).toFixed(1)}p a minute for phone line, speech-to-text and text-to-speech.`;
    els.caller.innerHTML = c.callers.map((x) => `<option value="${esc(x.phone)}">${esc(x.label)}</option>`).join("");
    $("reset").hidden = !c.canReset;
    if (!c.canReset) els.chips.closest(".try").hidden = true;
  });

  // ---------- Things to try ----------
  const CHIPS = [
    { text: "I need a taxi from Jimmy's to the train station please", caller: "07700900999" },
    { text: "Where's my taxi? It should be here by now", caller: "07700900456" },
    { text: "Can I book a car from home to work for half seven tomorrow morning?", caller: "07700900123" },
    { text: "Taxi from 3 Station Road to the airport, there's four of us with big suitcases", caller: "07700900999" },
    { text: "I left my phone in one of your cars last night", caller: "07700900123" },
    { text: "I want to complain, my driver last night was really rude", caller: "07700900123" },
    { text: "Can you cancel my booking please?", caller: "07700900456" },
  ];
  els.chips.innerHTML = CHIPS.map((c, i) => `<button type="button" data-i="${i}">${esc(c.text)}</button>`).join("");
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
  const pence = (usd) => `${(usd * config.usdToGbp * 100).toFixed(1)}p`;
  function tick() {
    if (!state.startedAt) return;
    const secs = Math.floor((Date.now() - state.startedAt) / 1000);
    const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    els.timer.textContent = els.mMin.textContent = mmss;
    const voiceUsd = (secs / 60) * config.voiceStackUsdPerMin;
    els.mVoice.textContent = pence(voiceUsd);
    els.mLlm.textContent = pence(state.llmUsd);
    els.mTotal.textContent = pence(voiceUsd + state.llmUsd);
  }

  // ---------- Speech out ----------
  const synth = window.speechSynthesis;
  let voice = null;
  function pickVoice() {
    const vs = synth?.getVoices() || [];
    voice = vs.find((v) => v.lang === "en-GB" && /Natural|Google UK English Female|Sonia|Libby/i.test(v.name))
      || vs.find((v) => v.lang === "en-GB") || vs.find((v) => v.lang?.startsWith("en")) || null;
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
    u.lang = "en-GB";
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
    rec.lang = "en-GB";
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
      find_address: "Looked up address", get_quote: "Got a quote", create_booking: "Created booking",
      get_booking_status: "Checked booking status", cancel_booking: "Cancelled booking", log_lost_property: "Logged lost property",
      transfer_to_human: "Put through to a person", end_call: "Ended the call",
    }[name] || name;
    const t = document.createElement("span");
    t.className = "tool" + (isError ? " err" : "");
    t.textContent = nice + (isError ? " (refused)" : "");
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

  // ---------- Dispatch board ----------
  let data = { bookings: [], handoffs: [], lostProperty: [] };
  let newest = null;
  const vehicleName = { saloon: "Saloon", estate: "Estate", mpv: "MPV", wav: "Wheelchair accessible" };
  const statusName = { booked: "Booked", driver_assigned: "Driver assigned", cancelled: "Cancelled" };
  const time = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const tel = (p) => (!p ? "withheld" : /^07\d{9}$/.test(p) ? `${p.slice(0, 5)} ${p.slice(5)}` : p);

  function renderBoard() {
    els.bookings.innerHTML = data.bookings.length ? data.bookings.map((b) => `
      <article class="card${b.ref === newest ? " new" : ""}">
        <div class="row1">
          <span class="ref">${esc(b.ref)}</span>
          <span>${b.source === "ai" ? '<span class="pill ai">Booked by AI</span> ' : ""}<span class="pill ${esc(b.status)}">${esc(statusName[b.status] || b.status)}</span></span>
        </div>
        <div class="route">${esc(b.pickup.label)} <span class="arrow">→</span> ${esc(b.dropoff.label)}</div>
        <div class="meta">${esc(b.passenger_name)} · ${esc(b.pickup_time === "ASAP" ? "ASAP" : b.pickup_time)} · ${b.passengers} pax · ${esc(vehicleName[b.vehicle_type] || b.vehicle_type)} · £${Number(b.fare).toFixed(2)} · ${esc(b.payment.replace(/_/g, " "))}</div>
        ${b.driver && b.status !== "cancelled" ? `<div class="meta">Driver ${esc(b.driver.name)}, ${esc(b.driver.car)}, ${esc(b.driver.reg)}</div>` : ""}
        ${b.notes ? `<div class="meta">Note: ${esc(b.notes)}</div>` : ""}
      </article>`).join("") : '<p class="none">No bookings</p>';
    els.handoffs.innerHTML = data.handoffs.length ? data.handoffs.map((h) => `
      <article class="card"><div class="row1"><span class="ref">${esc(h.id)}</span><span class="meta">${time(h.at)}</span></div>
      <div>${esc(h.reason.replace(/_/g, " "))}</div><div class="meta">${esc(h.summary)} · ${esc(tel(h.phone))}</div></article>`).join("") : '<p class="none">None yet</p>';
    els.lost.innerHTML = data.lostProperty.length ? data.lostProperty.map((t) => `
      <article class="card"><div class="row1"><span class="ref">${esc(t.id)}</span><span class="meta">${time(t.at)}</span></div>
      <div>${esc(t.description)}</div><div class="meta">${esc(t.journey)} · ${esc(tel(t.phone))}</div></article>`).join("") : '<p class="none">None yet</p>';
  }

  const es = new EventSource("/api/board");
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "snapshot") { data = { bookings: ev.bookings, handoffs: ev.handoffs, lostProperty: ev.lostProperty }; newest = null; }
    else if (ev.type === "booking") {
      const i = data.bookings.findIndex((b) => b.ref === ev.booking.ref);
      if (i >= 0) data.bookings[i] = ev.booking; else data.bookings.unshift(ev.booking);
      newest = ev.booking.ref;
    } else if (ev.type === "handoff") data.handoffs.unshift(ev.handoff);
    else if (ev.type === "lost_property") data.lostProperty.unshift(ev.ticket);
    renderBoard();
  };

  $("reset").addEventListener("click", async () => {
    if (state.callId && !state.ended) { state.ended = "ended"; stopSpeaking(); finishCall("Reset"); }
    await fetch("/api/reset", { method: "POST" });
    els.toolLog.innerHTML = "";
  });

  setControls();
}
