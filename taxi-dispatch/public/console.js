// The controller's screen: take a booking, watch the live jobs, the drivers and the map.
// The server is asked for the whole picture every 2 seconds; the page is updated in place, so
// whatever the controller is typing or has focused is left alone.
(function () {
  'use strict';
  var $ = NB.$, el = NB.el, svg = NB.svg, setText = NB.setText, money = NB.money;

  var board = null;
  var drivers = new Map(); // id -> driver, from the latest board
  var poller = null;

  var SOURCES = { controller: 'Taken by the controller', web: 'Booked on the website', 'ai-phone': 'Taken by the phone line', partner: 'From a partner system', demo: 'Demo passenger' };
  var sourceWords = function (s) { return SOURCES[s] || ('From ' + s); };
  var STATES = { off: 'Off shift', break: 'On a break', available: 'Available', offered: 'Being offered a job', to_pickup: 'On the way to a pickup', waiting: 'Waiting outside for the passenger', on_trip: 'On a journey' };
  var callsign = function (id) { var d = drivers.get(id); return d ? d.callsign : 'a driver'; };

  function topMessage(text, kind) {
    NB.say($('top-msg'), text, kind);
    clearTimeout(topMessage.t);
    if (text) topMessage.t = setTimeout(function () { NB.say($('top-msg'), ''); }, 9000);
  }

  // ---- Map marks (also used in the legend and the drivers list) -------------------------------
  function shape(kind) {
    var c = 'shape st-' + kind;
    switch (kind) {
      case 'offered': return svg('g', null, svg('circle', { r: 8, fill: 'none', class: 'ring st-ring-offered' }), svg('circle', { r: 5, class: c }));
      case 'to_pickup': return svg('path', { d: 'M0,-7.5 L7,5.5 L-7,5.5 Z', class: c });
      case 'waiting': return svg('rect', { x: -5.5, y: -5.5, width: 11, height: 11, class: c });
      case 'on_trip': return svg('path', { d: 'M0,-7.5 L7.5,0 L0,7.5 L-7.5,0 Z', class: c });
      case 'break': return svg('circle', { r: 5, class: c });
      case 'off': return svg('circle', { r: 4, class: c });
      case 'pickup': return svg('g', null, svg('path', { d: 'M0,8 C-3,3 -6.5,0 -6.5,-3.500 A6.500,6.500 0 1 1 6.500,-3.500 C6.500,0 3,3 0,8 Z', class: c }), svg('circle', { cy: -3.5, r: 2.2, fill: '#fff' }));
      case 'zone': return svg('circle', { r: 3, class: c });
      default: return svg('circle', { r: 6, class: c });
    }
  }
  function markIcon(kind) {
    var s = svg('svg', { class: 'mark', viewBox: '-10 -10 20 20', 'aria-hidden': 'true', focusable: 'false' });
    s.appendChild(shape(kind));
    return s;
  }

  // ---- Header ----------------------------------------------------------------------------------
  var busySel = $('busy');
  function renderHeader() {
    var t = board.today;
    setText($('operator'), board.operator);
    document.title = 'Controller – ' + board.operator;
    setText($('st-booked'), t.booked);
    setText($('st-completed'), t.completed);
    setText($('st-cancelled'), t.cancelled);
    setText($('st-revenue'), money(t.revenue));
    setText($('st-wait'), t.average_wait_min == null ? '–' : t.average_wait_min + ' min');
    setText($('st-waiting'), t.waiting_now);
    $('st-waiting-box').classList.toggle('is-alert', board.bookings.some(function (b) { return b.attention; }));
    setText($('rule'), board.rule);
    setText($('clock'), NB.clock(Date.now()));
    if (document.activeElement !== busySel && busySel.dataset.busy !== '1') {
      var v = String(board.busy_multiplier);
      if (!Array.prototype.some.call(busySel.options, function (o) { return o.value === v; })) {
        busySel.appendChild(el('option', { value: v, text: Math.round((board.busy_multiplier - 1) * 100) + '% extra' }));
      }
      if (busySel.value !== v) busySel.value = v;
    }
  }
  busySel.addEventListener('change', function () {
    var wanted = Number(busySel.value);
    NB.busy(busySel, function () {
      return NB.api('POST', '/api/busy', { multiplier: wanted }).then(function () {
        topMessage(wanted > 1 ? 'Busy uplift is on: new prices are ' + Math.round((wanted - 1) * 100) + '% higher.' : 'Busy uplift is off.', 'ok');
        invalidateQuote();
        poller.now();
      }, function (err) {
        topMessage(err.message);
        if (board) busySel.value = String(board.busy_multiplier);
      });
    });
  });
  $('logout').addEventListener('click', function () {
    NB.busy($('logout'), function () {
      return NB.api('POST', '/api/logout').then(function () { window.location.assign('/login'); }, function (err) { topMessage(err.message); });
    });
  });

  // ---- Live jobs ---------------------------------------------------------------------------------
  function statusWords(b) {
    var cs = callsign(b.driver_id);
    if (b.status === 'booked') return b.prebooked && b.due_at - board.now > 15 * 60000 ? 'Booked ahead, no driver yet' : 'Waiting for a driver';
    if (b.status === 'offered') return 'Offered to ' + cs;
    if (b.status === 'assigned') return cs + ' on the way' + (b.eta_minutes != null ? ', ' + b.eta_minutes + ' min' : '');
    if (b.status === 'arrived') return cs + ' outside';
    if (b.status === 'on_board') return 'On the journey' + (b.driver_id ? ' with ' + cs : '');
    if (b.status === 'completed') return 'Completed';
    if (b.status === 'cancelled') return 'Cancelled';
    if (b.status === 'no_show') return 'Passenger did not show';
    return b.status;
  }
  var PILL = { booked: 'pill pill-warn', offered: 'pill pill-info', assigned: 'pill pill-info', arrived: 'pill pill-good', on_board: 'pill pill-good' };
  var whenWords = function (b) { return b.prebooked ? NB.when(b.due_at) : 'Now'; };
  var routeLine = function (b) { return b.pickup.label + ' → ' + b.dropoff.label; };

  function createJob(b) {
    var li = el('li', { class: 'job' });
    li._p = {
      ref: el('span', { class: 'job-ref' }),
      when: el('span', { class: 'job-when' }),
      status: el('span', { class: 'pill' }),
      attention: el('span', { class: 'pill pill-bad', text: 'Needs attention', hidden: true }),
      fare: el('span', { class: 'job-fare' }),
      pass: el('span', { class: 'job-pass' }),
      pickup: el('span'),
      dropoff: el('span'),
      meta: el('div', { class: 'job-meta' }),
      details: el('button', { class: 'btn btn-small', type: 'button', text: 'Details', on: { click: function () { openDetails(b.ref); } } }),
      assign: el('button', { class: 'btn btn-small', type: 'button', text: 'Assign', on: { click: function () { openAssign(b.ref); } } }),
      takeBack: el('button', { class: 'btn btn-small', type: 'button', text: 'Take back from driver', on: { click: function (e) { takeBack(b.ref, e.currentTarget); } } }),
      cancel: el('button', { class: 'btn btn-small', type: 'button', text: 'Cancel', on: { click: function () { openCancel(b.ref); } } })
    };
    var p = li._p;
    li.appendChild(p.ref);
    li.appendChild(p.when);
    li.appendChild(el('span', { class: 'job-status' }, p.status, p.attention));
    li.appendChild(p.fare);
    li.appendChild(el('div', { class: 'job-route' }, p.pass, ' · ', p.pickup, el('span', { class: 'arrow', 'aria-label': 'to', text: '→' }), p.dropoff));
    li.appendChild(p.meta);
    li.appendChild(el('div', { class: 'job-actions' }, p.details, p.assign, p.takeBack, p.cancel));
    return li;
  }
  function updateJob(li, b) {
    var p = li._p;
    li.classList.toggle('is-attention', !!b.attention);
    setText(p.ref, b.ref);
    setText(p.when, whenWords(b));
    setText(p.status, statusWords(b));
    if (p.status.className !== (PILL[b.status] || 'pill')) p.status.className = PILL[b.status] || 'pill';
    NB.show(p.attention, !!b.attention);
    setText(p.fare, money(b.fare));
    setText(p.pass, b.passenger_name);
    setText(p.pickup, b.pickup.label);
    setText(p.dropoff, b.dropoff.label);
    var waited = Math.max(0, Math.round((board.now - b.created_at) / 60000));
    setText(p.meta, [NB.vehicle(b.vehicle_type), b.passengers + (b.passengers === 1 ? ' passenger' : ' passengers'), NB.payment(b.payment), sourceWords(b.source), 'booked ' + (waited < 1 ? 'just now' : waited + ' min ago')].join(' · '));
    var canMove = b.status === 'booked' || b.status === 'offered' || b.status === 'assigned';
    NB.show(p.assign, canMove);
    setText(p.assign, b.status === 'booked' ? 'Assign to a driver' : 'Give to another driver');
    NB.show(p.takeBack, b.status === 'offered' || b.status === 'assigned');
    NB.show(p.cancel, b.status !== 'on_board');
  }
  function renderJobs() {
    var list = board.bookings.slice().sort(function (a, b) { return (b.attention ? 1 : 0) - (a.attention ? 1 : 0) || a.due_at - b.due_at || (a.ref < b.ref ? -1 : 1); });
    NB.sync($('jobs'), list, function (b) { return b.ref; }, createJob, updateJob);
    var need = list.filter(function (b) { return b.attention; }).length;
    setText($('jobs-count'), list.length + (list.length === 1 ? ' job' : ' jobs') + (need ? ' · ' + need + ' need attention' : ''));
    setText($('jobs-empty'), 'No live jobs at the moment.');
    NB.show($('jobs-empty'), !list.length);
  }
  function takeBack(ref, button) {
    NB.busy(button, function () {
      return NB.api('POST', '/api/bookings/' + encodeURIComponent(ref) + '/unassign').then(function () {
        topMessage(ref + ' has been taken back and is waiting for a driver again.', 'ok');
        poller.now();
      }, function (err) { topMessage(err.message); });
    });
  }
  var findJob = function (ref) { return board && (board.bookings.concat(board.recent)).find(function (b) { return b.ref === ref; }); };
  var summary = function (b) { return b ? b.ref + ' · ' + b.passenger_name + ' · ' + routeLine(b) : ''; };

  // Cancel
  var cancelRef = null;
  function openCancel(ref) {
    cancelRef = ref;
    setText($('cancel-summary'), summary(findJob(ref)));
    $('cancel-reason').value = '';
    $('cancel-reason').removeAttribute('aria-invalid');
    NB.say($('cancel-msg'), '');
    NB.open($('cancel-dialog'));
    $('cancel-reason').focus();
  }
  $('cancel-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var reason = $('cancel-reason').value.trim();
    if (!reason) {
      $('cancel-reason').setAttribute('aria-invalid', 'true');
      NB.say($('cancel-msg'), 'Give a reason, so the record shows why it was cancelled.');
      $('cancel-reason').focus();
      return;
    }
    NB.busy($('cancel-go'), function () {
      return NB.api('POST', '/api/bookings/' + encodeURIComponent(cancelRef) + '/cancel', { reason: reason }).then(function () {
        NB.close($('cancel-dialog'));
        topMessage(cancelRef + ' has been cancelled.', 'ok');
        poller.now();
      }, function (err) { NB.say($('cancel-msg'), err.message); });
    });
  });

  // Assign by hand
  var assignRef = null;
  function openAssign(ref) {
    assignRef = ref;
    var b = findJob(ref);
    setText($('assign-summary'), summary(b) + (b ? ' · ' + NB.vehicle(b.vehicle_type) : ''));
    var sel = NB.clear($('assign-driver'));
    var rank = { available: 0, break: 1, offered: 2, on_trip: 3, to_pickup: 4, waiting: 5 };
    var onShift = board.drivers.filter(function (d) { return d.state !== 'off'; }).sort(function (a, b2) {
      return (rank[a.state] - rank[b2.state]) || ((b2.waiting_min || 0) - (a.waiting_min || 0)) || (a.callsign < b2.callsign ? -1 : 1);
    });
    onShift.forEach(function (d) {
      var words = STATES[d.state] + (d.state === 'available' && d.waiting_min != null ? ', waiting ' + d.waiting_min + ' min' : '');
      sel.appendChild(el('option', { value: d.id, disabled: d.problems.length > 0, text: d.callsign + ' · ' + d.name + ' · ' + words + ' · ' + NB.vehicle(d.type) + (d.problems.length ? ' · cannot be given work' : '') }));
    });
    if (b && b.driver_id) Array.prototype.forEach.call(sel.options, function (o) { if (Number(o.value) === b.driver_id) o.text += ' (has it now)'; });
    $('assign-go').disabled = !onShift.length;
    NB.say($('assign-msg'), onShift.length ? '' : 'No drivers are on shift at the moment.', 'warn');
    NB.open($('assign-dialog'));
    sel.focus();
  }
  $('assign-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var id = Number($('assign-driver').value);
    if (!id) return;
    NB.busy($('assign-go'), function () {
      return NB.api('POST', '/api/bookings/' + encodeURIComponent(assignRef) + '/assign', { driver_id: id }).then(function () {
        NB.close($('assign-dialog'));
        topMessage(assignRef + ' has been given to ' + callsign(id) + '.', 'ok');
        poller.now();
      }, function (err) { NB.say($('assign-msg'), err.message); });
    });
  });

  // Details and history
  var EVENTS = { created: 'Booked', offered: 'Offered to a driver', offer_declined: 'Offer not taken', assigned: 'Driver confirmed', arrived: 'Driver arrived', on_board: 'Passenger on board', completed: 'Journey complete', cancelled: 'Cancelled', no_show: 'Passenger did not show', unassigned: 'Taken back from the driver', needs_attention: 'Flagged as needing attention', invoiced: 'Added to an invoice' };
  function eventDetail(e) {
    if (e.kind === 'created') {
      var parts = String(e.detail || '').split('; ');
      return [sourceWords(parts[0])].concat(parts.slice(1)).join(', ');
    }
    return e.detail || '';
  }
  var detailsSeq = 0;
  function openDetails(ref) {
    var mine = ++detailsSeq;
    var body = NB.clear($('details-body'));
    setText($('details-title'), 'Job ' + ref);
    NB.say($('details-msg'), '');
    body.appendChild(el('p', { class: 'muted', text: 'Loading…' }));
    NB.open($('details-dialog'));
    NB.api('GET', '/api/bookings/' + encodeURIComponent(ref)).then(function (data) {
      if (mine !== detailsSeq) return;
      var b = data.booking;
      NB.clear(body);
      var fact = function (label, value) { return value == null || value === '' ? null : [el('dt', { text: label }), typeof value === 'object' ? el('dd', null, value) : el('dd', { text: value })]; };
      var d = b.driver_id ? drivers.get(b.driver_id) : null;
      var account = b.account_id ? (board.accounts.find(function (a) { return a.id === b.account_id; }) || {}).name : '';
      var lines = (b.fare_lines || []).map(function (l) { return l.label + ' ' + money(l.amount); }).join(', ');
      body.appendChild(el('dl', { class: 'facts' },
        fact('Status', statusWords(b) + (b.attention ? ' (needs attention)' : '')),
        fact('Pickup time', b.prebooked ? NB.when(b.due_at) : 'As soon as possible'),
        fact('Passenger', b.passenger_name),
        fact('Phone', el('a', { href: 'tel:' + b.phone, text: NB.phone(b.phone) })),
        fact('Pickup', b.pickup.label),
        fact('Drop-off', b.dropoff.label),
        fact('Vehicle', NB.vehicle(b.vehicle_type) + ', ' + b.passengers + (b.passengers === 1 ? ' passenger' : ' passengers')),
        fact('Payment', NB.payment(b.payment) + (account ? ': ' + account : '')),
        fact('Fare', money(b.fare) + (lines ? ' (' + lines + ')' : '')),
        fact('Waiting charge', b.waiting_charge ? money(b.waiting_charge) : ''),
        fact('Distance', b.miles + ' miles'),
        fact('Driver', d ? d.callsign + ' · ' + d.name + (d.vehicle ? ' · ' + d.vehicle + ' ' + d.reg : '') : ''),
        fact('Notes', b.notes),
        fact('Cancel reason', b.cancel_reason),
        fact('Booked', NB.when(b.created_at) + ' · ' + sourceWords(b.source))
      ));
      body.appendChild(el('h3', { text: 'What has happened' }));
      body.appendChild(el('ol', { class: 'timeline' }, data.events.map(function (e) {
        var extra = eventDetail(e);
        return el('li', null, el('time', { text: NB.clockSeconds(e.at) }), el('span', null, el('b', { text: EVENTS[e.kind] || e.kind.replace(/_/g, ' ') }), extra ? ' – ' + extra : ''));
      })));
      if (!data.events.length) body.appendChild(el('p', { class: 'muted', text: 'Nothing recorded yet.' }));
    }, function (err) {
      if (mine !== detailsSeq) return;
      NB.clear(body);
      NB.say($('details-msg'), err.message);
    });
  }

  // ---- Recently finished -------------------------------------------------------------------------
  function renderRecent() {
    var finished = function (b) { return b.completed_at || b.cancelled_at || b.created_at; };
    var list = board.recent.slice().sort(function (a, b) { return finished(b) - finished(a); });
    NB.sync($('recent'), list, function (b) { return b.ref; }, function (b) {
      var li = el('li');
      li._p = { time: el('span', { class: 'num muted' }), what: el('span'), fare: el('span', { class: 'num' }), route: el('div', { class: 'route' }) };
      li.appendChild(el('button', { class: 'linklike num', type: 'button', text: b.ref, title: 'Show details', on: { click: function () { openDetails(b.ref); } } }));
      li.appendChild(li._p.time);
      li.appendChild(li._p.what);
      li.appendChild(li._p.fare);
      li.appendChild(li._p.route);
      return li;
    }, function (li, b) {
      setText(li._p.time, NB.clock(finished(b)));
      setText(li._p.what, statusWords(b) + (b.driver_id && b.status !== 'cancelled' ? ' · ' + callsign(b.driver_id) : ''));
      setText(li._p.fare, b.status === 'completed' ? money(b.fare + b.waiting_charge) : '');
      setText(li._p.route, b.passenger_name + ' · ' + routeLine(b));
    });
    NB.show($('recent-empty'), !board.recent.length);
  }

  // ---- Drivers ---------------------------------------------------------------------------------
  function createDriver(d) {
    var li = el('li', { class: 'drv' });
    li._p = { call: el('span', { class: 'drv-call' }), name: el('span'), car: el('small'), icon: el('span'), state: el('span'), extra: el('small'), problems: el('div', { class: 'drv-problems' }) };
    var p = li._p;
    li.appendChild(p.call);
    li.appendChild(el('span', { class: 'drv-name' }, p.name, p.car));
    li.appendChild(el('span', { class: 'drv-state' }, p.icon, el('span', null, p.state, p.extra)));
    li.appendChild(p.problems);
    return li;
  }
  function updateDriver(li, d) {
    var p = li._p;
    li.classList.toggle('is-off', d.state === 'off');
    setText(p.call, d.callsign);
    setText(p.name, d.name);
    var car = d.vehicle ? d.reg + ' · ' + d.vehicle + (d.type && d.type !== 'saloon' ? ' · ' + NB.vehicle(d.type) : '') : 'No vehicle';
    setText(p.car, car);
    if (p.car.title !== car) p.car.title = car;
    if (li._state !== d.state) { li._state = d.state; NB.clear(p.icon).appendChild(markIcon(d.state)); }
    setText(p.state, STATES[d.state] || d.state);
    var extra = [];
    if (d.waiting_min != null) extra.push('waiting ' + d.waiting_min + ' min');
    if (d.jobs.length) extra.push((d.jobs.length === 1 ? 'job ' : 'jobs ') + d.jobs.join(', '));
    setText(p.extra, extra.join(' · '));
    var warn = '';
    if (d.state !== 'off' && !d.problems.length) {
      if (d.position_age_s == null) warn = 'No position received, so no jobs will be offered';
      else if (d.position_age_s > 180) warn = 'No position for ' + Math.round(d.position_age_s / 60) + ' min, so no jobs will be offered';
    }
    var bad = d.problems.length ? 'Cannot be given work: ' + d.problems.map(NB.niceDates).join('; ') : '';
    if (li._flags !== bad + '|' + warn) {
      li._flags = bad + '|' + warn;
      NB.clear(p.problems);
      if (bad) p.problems.appendChild(el('span', { class: 'flag-bad', text: bad }));
      if (warn) p.problems.appendChild(el('span', { class: 'flag-warn', text: warn }));
    }
  }
  function renderDrivers() {
    NB.sync($('drivers'), board.drivers, function (d) { return d.id; }, createDriver, updateDriver);
    var n = { free: 0, busy: 0, brk: 0, off: 0 };
    board.drivers.forEach(function (d) { if (d.state === 'available') n.free++; else if (d.state === 'off') n.off++; else if (d.state === 'break') n.brk++; else n.busy++; });
    setText($('drivers-count'), n.free + ' available · ' + n.busy + ' on jobs · ' + n.brk + ' on a break · ' + n.off + ' off shift');
  }

  // ---- Map -------------------------------------------------------------------------------------
  var map = null, tipFor = null;
  var mapSvg = $('map'), tip = $('map-tip');
  var LNG = 0.59; // at Leeds a degree of longitude is about 0.59 of a degree of latitude
  function buildMap(zones) {
    var lat = zones.map(function (z) { return z.lat; }), lng = zones.map(function (z) { return z.lng; });
    var latMin = Math.min.apply(null, lat), latMax = Math.max.apply(null, lat), lngMin = Math.min.apply(null, lng), lngMax = Math.max.apply(null, lng);
    var padLat = (latMax - latMin) * 0.1 || 0.01, padLng = (lngMax - lngMin) * 0.08 || 0.01;
    latMin -= padLat; latMax += padLat; lngMin -= padLng; lngMax += padLng;
    var W = 460, scale = W / ((lngMax - lngMin) * LNG), H = Math.round((latMax - latMin) * scale);
    map = {
      W: W, H: H, key: JSON.stringify(zones),
      x: function (v) { return Math.min(W - 8, Math.max(8, (v - lngMin) * LNG * scale)); },
      y: function (v) { return Math.min(H - 8, Math.max(14, (latMax - v) * scale)); }
    };
    NB.clear(mapSvg);
    mapSvg._nodes = null;
    mapSvg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var gz = svg('g', { 'aria-hidden': 'true' });
    zones.forEach(function (z) {
      var x = map.x(z.lng), y = map.y(z.lat);
      var anchor = x < 50 ? 'start' : x > W - 50 ? 'end' : 'middle';
      gz.appendChild(svg('g', { class: 'zone' }, svg('circle', { cx: x, cy: y, r: 3 }), svg('text', { x: x, y: y + 12, 'text-anchor': anchor, text: z.name })));
    });
    map.pickups = svg('g');
    map.drivers = svg('g');
    mapSvg.appendChild(gz);
    mapSvg.appendChild(map.pickups);
    mapSvg.appendChild(map.drivers);
    var legend = NB.clear($('legend'));
    [['available', 'Available'], ['offered', 'Being offered a job'], ['to_pickup', 'On the way to a pickup'], ['waiting', 'Waiting outside'], ['on_trip', 'On a journey'], ['break', 'On a break'], ['pickup', 'Passenger waiting for a car'], ['zone', 'Area']].forEach(function (x) {
      legend.appendChild(el('li', null, markIcon(x[0]), x[1]));
    });
  }
  function placeTip() {
    if (!tipFor || !tipFor.isConnected) { tip.hidden = true; tipFor = null; return; }
    setText(tip, tipFor._tip);
    tip.style.left = (tipFor._x / map.W * 100) + '%';
    tip.style.top = (tipFor._y / map.H * 100) + '%';
    tip.classList.toggle('below', tipFor._y < 70);
    tip.hidden = false;
  }
  function markers() { return Array.prototype.slice.call(mapSvg.querySelectorAll('.marker')); }
  function createMarker(kindClass) {
    var g = svg('g', { class: 'marker ' + kindClass, tabindex: '-1', role: 'img' });
    g._shape = svg('g');
    g._label = svg('text', { y: -11, 'text-anchor': 'middle' });
    g.appendChild(svg('circle', { class: 'focus-ring', r: 12 }));
    g.appendChild(g._shape);
    g.appendChild(g._label);
    var showTip = function () { tipFor = g; placeTip(); };
    var hideTip = function () { if (tipFor === g) { tipFor = null; placeTip(); } };
    g.addEventListener('mouseenter', showTip);
    g.addEventListener('mouseleave', function () { if (document.activeElement !== g) hideTip(); });
    g.addEventListener('focus', showTip);
    g.addEventListener('blur', hideTip);
    g.addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      var all = markers(), next = all[(all.indexOf(g) + step + all.length) % all.length];
      all.forEach(function (m) { m.setAttribute('tabindex', m === next ? '0' : '-1'); });
      next.focus();
    });
    return g;
  }
  function moveMarker(g, lat, lng, kind, label, tipText) {
    g._x = map.x(lng);
    g._y = map.y(lat);
    var t = 'translate(' + g._x.toFixed(1) + 'px,' + g._y.toFixed(1) + 'px)';
    if (g.style.transform !== t) g.style.transform = t;
    if (g._kind !== kind) { g._kind = kind; NB.clear(g._shape).appendChild(shape(kind)); }
    setText(g._label, label);
    if (g._tip !== tipText) { g._tip = tipText; g.setAttribute('aria-label', tipText); }
  }
  function renderMap() {
    if (!map || map.key !== JSON.stringify(board.zones)) buildMap(board.zones);
    var waiting = board.bookings.filter(function (b) { return (b.status === 'booked' || b.status === 'offered') && (!b.prebooked || b.due_at - board.now < 20 * 60000); });
    NB.sync(map.pickups, waiting, function (b) { return b.ref; }, function () { return createMarker('pickup'); }, function (g, b) {
      g.classList.toggle('is-attention', !!b.attention);
      var mins = Math.max(0, Math.round((board.now - b.created_at) / 60000));
      moveMarker(g, b.pickup.lat, b.pickup.lng, 'pickup', '', b.ref + ': ' + b.passenger_name + ' waiting at ' + b.pickup.label + ', going to ' + b.dropoff.label + '. ' + statusWords(b) + (b.prebooked ? ', due ' + NB.clock(b.due_at) : ', booked ' + mins + ' min ago') + (b.attention ? '. Needs attention' : '') + '.');
    });
    var shown = board.drivers.filter(function (d) { return d.state !== 'off' && d.lat != null && d.lng != null; });
    NB.sync(map.drivers, shown, function (d) { return d.id; }, function () { return createMarker('driver'); }, function (g, d) {
      moveMarker(g, d.lat, d.lng, d.state, d.callsign, d.callsign + ' ' + d.name + ': ' + (STATES[d.state] || d.state) + (d.waiting_min != null ? ', waiting ' + d.waiting_min + ' min' : '') + (d.jobs.length ? ', ' + d.jobs.join(', ') : '') + '. ' + d.vehicle + '.');
    });
    var all = markers();
    if (all.length && !all.some(function (m) { return m.getAttribute('tabindex') === '0'; })) all[0].setAttribute('tabindex', '0');
    placeTip();
  }

  // ---- New booking form ---------------------------------------------------------------------------
  var f = {
    form: $('booking-form'), phone: $('phone'), name: $('name'), date: $('date'), time: $('time'), vehicle: $('vehicle'), passengers: $('passengers'),
    payment: $('payment'), account: $('account'), notes: $('notes'), msg: $('form-msg'), priceBtn: $('price-btn'), bookBtn: $('book-btn')
  };
  var quote = null; // the price on show, and the journey it was worked out for
  var customer = { phone: '', nameFilled: '' };
  var search = function (q) { return NB.api('GET', '/api/places?q=' + encodeURIComponent(q)).then(function (r) { return r.places; }); };
  var pickup = NB.addressBox($('pickup'), { search: search, onChange: invalidateQuote });
  var dropoff = NB.addressBox($('dropoff'), { search: search, onChange: invalidateQuote });

  function invalidateQuote() {
    if (!quote) return;
    quote = null;
    $('quote').hidden = true;
    f.bookBtn.disabled = true;
    $('book-hint').hidden = false;
  }
  function syncForm() {
    var later = $('when-later').checked;
    $('later-row').hidden = !later;
    if (later && !f.date.value) {
      f.date.value = NB.today();
      f.date.min = NB.today();
    }
    $('account-field').hidden = f.payment.value !== 'account';
    $('vehicle-note').hidden = NB.vehicleFor(f.vehicle.value, f.passengers.value) === f.vehicle.value;
  }
  ['when-now', 'when-later', 'date', 'time', 'vehicle', 'passengers', 'payment', 'account'].forEach(function (id) {
    $(id).addEventListener('change', function () { syncForm(); invalidateQuote(); });
    $(id).addEventListener('input', function () { syncForm(); invalidateQuote(); });
  });
  function renderAccounts() {
    var key = JSON.stringify(board.accounts.map(function (a) { return [a.id, a.name, a.discount_percent]; }));
    if (f.account.dataset.key === key) return;
    f.account.dataset.key = key;
    var keep = f.account.value;
    NB.clear(f.account);
    if (!board.accounts.length) f.account.appendChild(el('option', { value: '', text: 'No accounts set up' }));
    board.accounts.forEach(function (a) {
      f.account.appendChild(el('option', { value: a.id, text: a.name + (a.discount_percent ? ' (' + a.discount_percent + '% off)' : '') }));
    });
    if (keep) f.account.value = keep;
  }

  /** The journey as the server wants it, or null (after saying what is missing). */
  function journey() {
    var okPickup = pickup.check(), okDropoff = dropoff.check();
    if (!okPickup) { NB.say(f.msg, 'Choose the pickup address from the list.'); $('pickup').focus(); return null; }
    if (!okDropoff) { NB.say(f.msg, 'Choose the drop-off address from the list.'); $('dropoff').focus(); return null; }
    var at = null;
    if ($('when-later').checked) {
      at = NB.ukTime(f.date.value, f.time.value);
      if (at == null) { NB.say(f.msg, 'Choose the date and time for the pickup, or pick “Now”.'); (f.date.value ? f.time : f.date).focus(); return null; }
    }
    var account = null;
    if (f.payment.value === 'account') {
      account = Number(f.account.value) || null;
      if (!account) { NB.say(f.msg, 'Choose which account this is for.'); f.account.focus(); return null; }
    }
    return { pickup: pickup.value(), dropoff: dropoff.value(), pickup_at: at, vehicle_type: NB.vehicleFor(f.vehicle.value, f.passengers.value), account_id: account };
  }
  function showQuote(q) {
    setText($('quote-fare'), money(q.fare));
    var lines = NB.clear($('quote-lines'));
    q.lines.forEach(function (l) { lines.appendChild(el('li', null, el('span', { text: l.label }), el('span', { class: 'num', text: money(l.amount) }))); });
    lines.appendChild(el('li', { class: 'muted' }, el('span', { text: 'Distance' }), el('span', { class: 'num', text: q.miles + ' miles' })));
    setText($('quote-eta'), q.prebooked ? 'Booked ahead for ' + NB.when(q.at) + '.' : q.eta_minutes != null ? 'Nearest car is about ' + NB.minutes(q.eta_minutes) + ' away.' : 'No car is free right now, so there may be a wait.');
    $('quote').hidden = false;
    f.bookBtn.disabled = false;
    $('book-hint').hidden = true;
  }
  function getPrice() {
    NB.say(f.msg, '');
    var j = journey();
    if (!j) return;
    return NB.busy([f.priceBtn, f.bookBtn], function () {
      return NB.api('POST', '/api/quote', j).then(function (q) {
        quote = { journey: j, data: q };
        showQuote(q);
        f.bookBtn.disabled = false;
      }, function (err) { invalidateQuote(); NB.say(f.msg, err.message); });
    }).then(function () { f.bookBtn.disabled = !quote; if (quote) f.bookBtn.focus(); });
  }
  function book() {
    NB.say(f.msg, '');
    if (!quote) return getPrice();
    if (!f.phone.value.trim()) { NB.say(f.msg, 'Type the passenger’s phone number.'); f.phone.focus(); return; }
    var body = Object.assign({}, quote.journey, {
      phone: f.phone.value.trim(), passenger_name: f.name.value.trim(), passengers: Number(f.passengers.value) || 1,
      payment: f.payment.value, notes: f.notes.value.trim()
    });
    return NB.busy([f.bookBtn, f.priceBtn], function () {
      return NB.api('POST', '/api/bookings', body).then(function (b) {
        clearForm();
        NB.say(f.msg, 'Booked. ' + b.ref + ' for ' + b.passenger_name + ', ' + money(b.fare) + (b.prebooked ? ', pickup ' + NB.when(b.due_at) : ', as soon as possible') + '.', 'ok');
        poller.now();
        f.phone.focus();
      }, function (err) { NB.say(f.msg, err.message); });
    }).then(function () { f.bookBtn.disabled = !quote; });
  }
  function clearForm() {
    f.form.reset();
    pickup.clear();
    dropoff.clear();
    customer = { phone: '', nameFilled: '' };
    setText($('customer-note'), '');
    NB.clear($('pickup-saved'));
    NB.clear($('dropoff-saved'));
    NB.clear($('customer-account'));
    NB.say(f.msg, '');
    invalidateQuote();
    syncForm();
  }
  f.form.addEventListener('submit', function (e) { e.preventDefault(); if (quote) book(); else getPrice(); });
  f.bookBtn.addEventListener('click', book);
  $('clear-btn').addEventListener('click', function () { clearForm(); f.phone.focus(); });

  // Known customer: fill in the name and offer their saved addresses.
  f.phone.addEventListener('blur', function () {
    var typed = f.phone.value.trim();
    if (typed === customer.phone) return;
    customer.phone = typed;
    setText($('customer-note'), '');
    NB.clear($('pickup-saved'));
    NB.clear($('dropoff-saved'));
    NB.clear($('customer-account'));
    if (typed.replace(/\D/g, '').length < 9) return;
    NB.api('GET', '/api/customers/' + encodeURIComponent(typed)).then(function (c) {
      if (f.phone.value.trim() !== typed) return;
      setText($('customer-note'), 'Has booked before: ' + c.name + (c.notes ? '. Note: ' + c.notes : ''));
      if (!f.name.value.trim() || f.name.value === customer.nameFilled) { f.name.value = c.name; customer.nameFilled = c.name; }
      (c.saved || []).forEach(function (s) {
        $('pickup-saved').appendChild(el('button', { class: 'chip', type: 'button', text: s.label, title: s.address.label, 'aria-label': 'Use ' + s.label + ' (' + s.address.label + ') as the pickup', on: { click: function () { pickup.set(s.address); } } }));
        $('dropoff-saved').appendChild(el('button', { class: 'chip', type: 'button', text: s.label, title: s.address.label, 'aria-label': 'Use ' + s.label + ' (' + s.address.label + ') as the drop-off', on: { click: function () { dropoff.set(s.address); } } }));
      });
      var acc = c.account_id && board ? board.accounts.find(function (a) { return a.id === c.account_id; }) : null;
      if (acc) {
        $('customer-account').appendChild(el('button', { class: 'chip', type: 'button', text: 'Put on account: ' + acc.name, on: { click: function () {
          f.payment.value = 'account';
          f.account.value = String(acc.id);
          syncForm();
          invalidateQuote();
        } } }));
      }
    }, function (err) {
      if (f.phone.value.trim() !== typed) return;
      setText($('customer-note'), err.status === 404 ? 'New customer.' : '');
    });
  });

  // ---- Keeping up to date --------------------------------------------------------------------------
  function render() {
    drivers = new Map(board.drivers.map(function (d) { return [d.id, d]; }));
    renderHeader();
    renderAccounts();
    renderJobs();
    renderRecent();
    renderDrivers();
    renderMap();
  }
  syncForm();
  poller = NB.poll(function () {
    return NB.api('GET', '/api/board').then(function (data) { board = data; render(); });
  }, 2000, function (ok, err) {
    if (!ok && err && err.status === 401) { poller.stop(); window.location.assign('/login'); return; }
    $('conn').hidden = ok;
  });
})();
