// Shared helpers for every screen: building page elements safely, talking to the server,
// money and UK time, and the address type-ahead box. Loaded before each page's own script.
(function () {
  'use strict';

  var NB = {};
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // ---- Building elements (text always goes in as text, never as HTML) -------------------------
  function fill(node, attrs, kids) {
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.setAttribute('class', v);
        else if (k === 'on') Object.keys(v).forEach(function (ev) { node.addEventListener(ev, v[ev]); });
        else if (k === 'data') Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
        else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, String(v));
      });
    }
    (function add(list) {
      list.forEach(function (kid) {
        if (kid == null || kid === false) return;
        if (Array.isArray(kid)) add(kid);
        else node.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
      });
    })(kids);
    return node;
  }
  NB.el = function (tag, attrs) { return fill(document.createElement(tag), attrs, Array.prototype.slice.call(arguments, 2)); };
  NB.svg = function (tag, attrs) { return fill(document.createElementNS(SVG_NS, tag), attrs, Array.prototype.slice.call(arguments, 2)); };
  NB.$ = function (id) { return document.getElementById(id); };
  NB.clear = function (node) { while (node.firstChild) node.removeChild(node.firstChild); return node; };
  NB.setText = function (node, text) { text = text == null ? '' : String(text); if (node.textContent !== text) node.textContent = text; };
  NB.show = function (node, on) { if (node.hidden === !!on) node.hidden = !on; };

  /**
   * Keeps a list on the page in step with a list of records without rebuilding it, so focus,
   * hover and text selection survive each refresh.
   */
  NB.sync = function (container, items, keyOf, create, update) {
    var nodes = container._nodes || (container._nodes = new Map());
    var focused = document.activeElement;
    var seen = new Set();
    items.forEach(function (item, i) {
      var key = String(keyOf(item));
      seen.add(key);
      var node = nodes.get(key);
      if (!node) { node = create(item); nodes.set(key, node); }
      update(node, item);
      if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
    });
    nodes.forEach(function (node, key) { if (!seen.has(key)) { node.remove(); nodes.delete(key); } });
    if (focused && focused !== document.activeElement && focused.isConnected && container.contains(focused)) focused.focus();
  };

  // ---- Talking to the server ----------------------------------------------------------------
  function plainFailure(status) {
    if (status === 401) return 'Please log in again.';
    if (status === 403) return 'That is not allowed from here.';
    if (status === 404) return 'That could not be found.';
    if (status === 429) return 'Too many tries. Please wait a few minutes and try again.';
    if (status >= 500) return 'Something went wrong at our end. Please try again.';
    return 'That did not work. Please try again.';
  }
  /** Sends a request and gives back the answer. On any failure it throws an Error whose message is fit to show a person. */
  NB.api = function (method, url, body, token) {
    var headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = 'Bearer ' + token;
    return fetch(url, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' }).then(
      function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          if (res.ok) return data;
          var err = new Error((data && typeof data.message === 'string' && data.message) || plainFailure(res.status));
          err.status = res.status;
          throw err;
        });
      },
      function () {
        var err = new Error('Could not connect. Check your connection and try again.');
        err.status = 0;
        throw err;
      }
    );
  };

  /** Runs a task with the given buttons switched off, so a second tap cannot send it twice. */
  NB.busy = function (buttons, task) {
    var list = (Array.isArray(buttons) ? buttons : [buttons]).filter(Boolean);
    if (list.some(function (b) { return b.dataset.busy === '1'; })) return Promise.resolve();
    var was = list.map(function (b) { return b.disabled; });
    list.forEach(function (b) { b.dataset.busy = '1'; b.disabled = true; b.setAttribute('aria-busy', 'true'); });
    var done = function () { list.forEach(function (b, i) { delete b.dataset.busy; b.disabled = was[i]; b.removeAttribute('aria-busy'); }); };
    return Promise.resolve().then(task).then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  };

  /**
   * Asks the server again and again. One request at a time; if one fails, onState(false) is called
   * and it keeps trying. Returns { now(), stop() }.
   */
  NB.poll = function (task, everyMs, onState) {
    var timer = null, running = false, stopped = false, again = false;
    function run() {
      if (stopped) return;
      if (running) { again = true; return; }
      running = true;
      clearTimeout(timer);
      Promise.resolve().then(task).then(
        function () { if (onState) onState(true); },
        function (err) { if (onState) onState(false, err); }
      ).then(function () {
        running = false;
        if (stopped) return;
        if (again) { again = false; run(); } else timer = setTimeout(run, everyMs);
      });
    }
    run();
    return { now: run, stop: function () { stopped = true; clearTimeout(timer); } };
  };

  /** Shows or clears a message box. kind: error | ok | warn | info. */
  NB.say = function (node, text, kind) {
    if (!node) return;
    node.textContent = text || '';
    node.className = 'msg msg-' + (kind || 'error');
    node.hidden = !text;
  };

  // ---- Money, time and plain words -----------------------------------------------------------
  NB.money = function (n) {
    n = Number(n);
    if (!isFinite(n)) return '';
    return (n < 0 ? '-£' : '£') + Math.abs(n).toFixed(2);
  };
  var TZ = 'Europe/London';
  var fClock = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fClockS = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  var fDay = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
  var fIso = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  /** 14:05, in UK time. */
  NB.clock = function (ms) { return fClock.format(new Date(ms)); };
  NB.clockSeconds = function (ms) { return fClockS.format(new Date(ms)); };
  /** Today's date in the UK, YYYY-MM-DD. */
  NB.today = function (ms) { return fIso.format(new Date(ms == null ? Date.now() : ms)); };
  /** 14:05 for today, otherwise Sat 6 Dec, 14:05. */
  NB.when = function (ms) {
    return NB.today(ms) === NB.today() ? NB.clock(ms) : fDay.format(new Date(ms)) + ', ' + NB.clock(ms);
  };
  /** 2026-12-25 becomes 25 Dec 2026. */
  NB.niceDate = function (iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    return Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + m[1];
  };
  /** Rewrites any 2026-12-25 style dates inside a sentence. */
  NB.niceDates = function (text) { return String(text || '').replace(/\b\d{4}-\d{2}-\d{2}\b/g, NB.niceDate); };
  /** A UK date (YYYY-MM-DD) and time (HH:MM) as a moment in time, whatever time zone this device is set to. */
  NB.ukTime = function (date, time) {
    var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''), t = /^(\d{2}):(\d{2})/.exec(time || '');
    if (!d || !t) return null;
    var wanted = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
    var guess = wanted;
    for (var i = 0; i < 2; i++) {
      var parts = {};
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess)).forEach(function (p) { parts[p.type] = Number(p.value); });
      guess += wanted - Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    }
    return guess;
  };
  /** +447700900123 becomes 07700 900123. */
  NB.phone = function (p) {
    p = String(p || '');
    return p.indexOf('+44') === 0 ? '0' + p.slice(3).replace(/^(\d{4})(\d+)$/, '$1 $2') : p;
  };
  NB.minutes = function (n) { return n + (n === 1 ? ' minute' : ' minutes'); };

  NB.VEHICLES = { saloon: 'Standard car', estate: 'Estate', mpv: '6-seater', wav: 'Wheelchair accessible' };
  NB.PAYMENTS = { cash: 'Cash', card_in_car: 'Card in car', account: 'On account' };
  NB.vehicle = function (v) { return NB.VEHICLES[v] || v || ''; };
  NB.payment = function (p) { return NB.PAYMENTS[p] || p || ''; };
  /** More than four people need the larger vehicle, whatever was asked for (the office applies the same rule). */
  NB.vehicleFor = function (type, passengers) { return Number(passengers) > 4 && (type === 'saloon' || type === 'estate') ? 'mpv' : type; };

  NB.store = {
    get: function (key) { try { return JSON.parse(window.localStorage.getItem(key)); } catch (e) { return null; } },
    set: function (key, value) { try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private window: carry on without it */ } },
    drop: function (key) { try { window.localStorage.removeItem(key); } catch (e) { /* nothing to do */ } }
  };

  // ---- Pop-up boxes ----------------------------------------------------------------------------
  NB.open = function (dialog) { if (!dialog.open) dialog.showModal(); };
  NB.close = function (dialog) { if (dialog.open) dialog.close(); };
  /** Any button marked data-close shuts the box it is in. */
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-close]');
    if (b) { var d = b.closest('dialog'); if (d) d.close(); }
  });

  // ---- Address type-ahead ----------------------------------------------------------------------
  /**
   * Turns a text box into an address finder. The person types, picks a result with the mouse,
   * a finger, or the arrow keys and Enter. Only a picked result counts, because only that has a
   * position on the map.
   *   search(text) -> Promise of [{label, lat, lng, ...}]
   * Returns { value(), set(address), clear(), check() }.
   */
  var comboCount = 0;
  NB.addressBox = function (input, opts) {
    var id = 'combo' + ++comboCount;
    var picked = null, results = [], active = -1, seq = 0, timer = null, resultsFor = '';
    var list = NB.el('ul', { class: 'combo-list', role: 'listbox', id: id + '-list', hidden: true });
    var status = NB.el('p', { class: 'combo-status', id: id + '-status', 'aria-live': 'polite' });
    var wrap = NB.el('div', { class: 'combo' });
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    wrap.appendChild(list);
    wrap.parentNode.insertBefore(status, wrap.nextSibling);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-describedby', ((input.getAttribute('aria-describedby') || '') + ' ' + status.id).trim());

    function changed() { if (opts.onChange) opts.onChange(picked); }
    function tell(text, kind) {
      status.textContent = text || '';
      status.className = 'combo-status' + (kind ? ' is-' + kind : '');
    }
    function close() {
      list.hidden = true;
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function mark(i) {
      active = i;
      Array.prototype.forEach.call(list.children, function (li, n) {
        if (li.getAttribute('role') === 'option') li.setAttribute('aria-selected', n === i ? 'true' : 'false');
      });
      if (i >= 0 && list.children[i]) {
        input.setAttribute('aria-activedescendant', list.children[i].id);
        if (list.children[i].scrollIntoView) list.children[i].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function render(note) {
      NB.clear(list);
      results.forEach(function (p, i) {
        list.appendChild(NB.el('li', { role: 'option', id: id + '-o' + i, 'aria-selected': 'false', data: { i: i } },
          NB.el('span', { class: 'combo-label', text: p.label }),
          p.postcode && p.label.toUpperCase().indexOf(p.postcode) < 0 ? NB.el('span', { class: 'combo-extra', text: p.postcode }) : null));
      });
      if (note) list.appendChild(NB.el('li', { class: 'combo-note', role: 'presentation', text: note }));
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark(results.length ? 0 : -1);
    }
    function pick(p) {
      picked = p;
      input.value = p.label;
      input.setAttribute('aria-invalid', 'false');
      wrap.classList.add('is-picked');
      close();
      tell('Address found', 'ok');
      changed();
    }
    function look() {
      var q = input.value.trim();
      var mine = ++seq;
      if (q.length < 2) { results = []; resultsFor = ''; close(); return; }
      opts.search(q).then(function (places) {
        if (mine !== seq) return;
        results = Array.isArray(places) ? places : [];
        resultsFor = q;
        if (document.activeElement === input) render(results.length ? '' : (opts.empty || 'Nothing found. Try a well-known place, or a house number and full postcode.'));
        else settle();
      }, function (err) {
        if (mine !== seq) return;
        results = [];
        resultsFor = '';
        if (document.activeElement === input) render(err.message);
      });
    }
    /** When the person leaves the box: one clear match is taken for them; otherwise ask them to choose. */
    function settle() {
      if (picked || !input.value.trim()) return;
      if (results.length === 1 && resultsFor === input.value.trim()) { pick(results[0]); return; }
      tell('Choose an address from the list.', 'bad');
    }
    input.addEventListener('input', function () {
      if (picked && input.value !== picked.label) { picked = null; wrap.classList.remove('is-picked'); changed(); }
      if (!picked) tell('');
      input.removeAttribute('aria-invalid');
      clearTimeout(timer);
      timer = setTimeout(look, 220);
    });
    input.addEventListener('keydown', function (e) {
      var open = !list.hidden;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!open) { if (!picked && input.value.trim().length >= 2) { clearTimeout(timer); look(); } e.preventDefault(); return; }
        if (!results.length) return;
        e.preventDefault();
        mark((active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
      } else if (e.key === 'Enter') {
        if (open && active >= 0 && results[active]) { e.preventDefault(); pick(results[active]); }
        else if (!picked && input.value.trim()) { e.preventDefault(); clearTimeout(timer); look(); }
      } else if (e.key === 'Escape') {
        if (open) { e.preventDefault(); e.stopPropagation(); close(); }
      }
    });
    input.addEventListener('focus', function () { if (!picked && results.length && resultsFor === input.value.trim()) render(''); });
    input.addEventListener('blur', function () { close(); settle(); });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep the typing box in focus
    list.addEventListener('click', function (e) {
      var li = e.target.closest('li[role="option"]');
      if (li) pick(results[Number(li.dataset.i)]);
    });

    return {
      value: function () { return picked; },
      set: function (address) { seq++; clearTimeout(timer); results = []; pick(address); },
      clear: function () {
        seq++; clearTimeout(timer); picked = null; results = []; resultsFor = '';
        input.value = ''; input.removeAttribute('aria-invalid'); wrap.classList.remove('is-picked'); close(); tell(''); changed();
      },
      /** True if an address has been picked; otherwise marks the box and says what to do. */
      check: function () {
        if (picked) return true;
        input.setAttribute('aria-invalid', 'true');
        tell(input.value.trim() ? 'Choose an address from the list.' : 'Type an address and choose it from the list.', 'bad');
        return false;
      }
    };
  };

  window.NB = NB;
})();
