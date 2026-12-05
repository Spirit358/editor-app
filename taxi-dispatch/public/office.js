// The back office: drivers, vehicles, accounts and invoices, fares, reports.
(function () {
  'use strict';
  var $ = NB.$, el = NB.el, svg = NB.svg, money = NB.money;

  var data = { drivers: [], vehicles: [], accounts: [], invoices: [], zones: [], tariff: null };
  var STATES = { off: 'Off shift', break: 'On a break', available: 'Available', offered: 'Being offered a job', to_pickup: 'On the way to a pickup', waiting: 'Waiting outside', on_trip: 'On a journey' };

  /** Every request goes through here: if the login has run out, go back to the login page. */
  function call(method, url, body) {
    return NB.api(method, url, body).catch(function (err) {
      if (err.status === 401) window.location.assign('/login');
      throw err;
    });
  }
  function pageMessage(text, kind) {
    NB.say($('page-msg'), text, kind);
    clearTimeout(pageMessage.t);
    if (text && kind === 'ok') pageMessage.t = setTimeout(function () { NB.say($('page-msg'), ''); }, 7000);
  }
  var cell = function (label, content, cls) {
    var box = el('div', { class: 'cell' }, content);
    return el('td', { 'data-label': label, class: cls || null }, box);
  };
  var emptyRow = function (cols, text) { return el('tr', null, el('td', { colspan: cols, class: 'muted', text: text })); };
  var daysUntil = function (iso) { return Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(NB.today() + 'T00:00:00Z')) / 86400000); };
  var validPhone = function (s) { return /^(\+44|0044|44|0)\d{9,10}$/.test(String(s).replace(/[^\d+]/g, '')); };

  // ---- Tabs --------------------------------------------------------------------------------------
  var TABS = ['drivers', 'vehicles', 'accounts', 'fares', 'reports'];
  var loaded = {};
  function showTab(name, focus) {
    if (TABS.indexOf(name) < 0) name = 'drivers';
    TABS.forEach(function (t) {
      var on = t === name;
      $('tab-' + t).setAttribute('aria-selected', on ? 'true' : 'false');
      $('tab-' + t).tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
    });
    if (focus) $('tab-' + name).focus();
    pageMessage('');
    try { window.history.replaceState(null, '', '#' + name); } catch (e) { /* not important */ }
    if (name === 'drivers' || name === 'vehicles') loadFleet();
    if (name === 'accounts') loadAccounts();
    if (name === 'fares' && !loaded.fares) loadTariff();
    if (name === 'reports' && !loaded.reports) { loaded.reports = true; runReport(); }
  }
  TABS.forEach(function (t, i) {
    $('tab-' + t).addEventListener('click', function () { showTab(t); });
    $('tab-' + t).addEventListener('keydown', function (e) {
      var to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
      if (to == null) return;
      e.preventDefault();
      showTab(TABS[(to + TABS.length) % TABS.length], true);
    });
  });
  $('logout').addEventListener('click', function () {
    NB.busy($('logout'), function () {
      return NB.api('POST', '/api/logout').then(function () { window.location.assign('/login'); }, function (err) { pageMessage(err.message); });
    });
  });

  // ---- Documents (shared by drivers and vehicles) ----------------------------------------------------
  function docFlags(docs, prefix) {
    return (docs || []).map(function (d) {
      var n = daysUntil(d.expires);
      var words = (prefix || '') + d.kind + ': ';
      if (n < 0) return el('li', { class: 'flag-bad', text: words + 'expired ' + NB.niceDate(d.expires) });
      if (n <= 30) return el('li', { class: 'flag-warn', text: words + 'expires ' + NB.niceDate(d.expires) + (n === 0 ? ' (today)' : ' (in ' + n + (n === 1 ? ' day)' : ' days)')) });
      return el('li', { text: words + NB.niceDate(d.expires) });
    });
  }
  /** A small editor for a list of documents: what it is, and when it runs out. */
  function docEditor(box, addButton, listId, what) {
    function addRow(doc) {
      var n = box.children.length + 1;
      var kind = el('input', { type: 'text', maxlength: 40, list: listId, value: doc ? doc.kind : '', 'aria-label': what + ' document ' + n + ': what it is', placeholder: 'What it is' });
      var date = el('input', { type: 'date', value: doc ? doc.expires : '', 'aria-label': what + ' document ' + n + ': expiry date' });
      var row = el('div', { class: 'doc-row' }, kind, date);
      row.appendChild(el('button', { class: 'btn btn-small', type: 'button', text: 'Remove', 'aria-label': 'Remove document ' + n, on: { click: function () { row.remove(); } } }));
      box.appendChild(row);
      return kind;
    }
    addButton.addEventListener('click', function () { addRow(null).focus(); });
    return {
      set: function (docs) { NB.clear(box); (docs || []).forEach(addRow); },
      /** The documents typed in, or throws a message if one is half filled in. */
      get: function () {
        var out = [];
        Array.prototype.forEach.call(box.children, function (row) {
          var kind = row.children[0].value.trim(), date = row.children[1].value;
          if (!kind && !date) return;
          if (!kind || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { (kind ? row.children[1] : row.children[0]).focus(); throw new Error('Each document needs a name and an expiry date.'); }
          out.push({ kind: kind, expires: date });
        });
        return out;
      }
    };
  }

  // ---- Drivers and vehicles ---------------------------------------------------------------------------
  var vehicleById = function (id) { return data.vehicles.find(function (v) { return v.id === id; }) || null; };
  var vehicleWords = function (v) { return v ? v.reg + ' · ' + [v.colour, v.make_model].filter(Boolean).join(' ') : ''; };
  function loadFleet() {
    return call('GET', '/api/drivers').then(function (r) {
      data.drivers = r.drivers;
      data.vehicles = r.vehicles;
      renderDrivers();
      renderVehicles();
    }, function (err) { pageMessage(err.message); });
  }
  function renderDrivers() {
    var body = NB.clear($('drivers-body'));
    if (!data.drivers.length) body.appendChild(emptyRow(7, 'No drivers yet. Add the first one.'));
    var blocked = [], expiring = [];
    data.drivers.forEach(function (d) {
      var v = vehicleById(d.vehicle_id);
      var status = !d.active ? el('span', { class: 'pill pill-bad', text: 'Suspended' })
        : d.problems.length ? el('span', { class: 'pill pill-bad', text: 'Cannot work' })
        : el('span', { class: 'pill' + (d.state === 'off' ? '' : ' pill-good'), text: STATES[d.state] || d.state });
      var problems = d.problems.map(function (p) { return el('span', { class: 'flag-bad', text: NB.niceDates(p) }); });
      if (d.problems.length) blocked.push(d);
      (d.documents || []).forEach(function (doc) { var n = daysUntil(doc.expires); if (n >= 0 && n <= 30) expiring.push(d.callsign + ' ' + d.name + ': ' + doc.kind + ' expires ' + NB.niceDate(doc.expires)); });
      var toggle = el('button', { class: 'btn btn-small', type: 'button', text: d.active ? 'Suspend' : 'Reinstate', 'aria-label': (d.active ? 'Suspend ' : 'Reinstate ') + d.callsign });
      toggle.addEventListener('click', function () {
        NB.busy(toggle, function () {
          return call('PUT', '/api/drivers/' + d.id, { active: !d.active }).then(function () {
            pageMessage(d.callsign + ' ' + d.name + (d.active ? ' has been suspended and cannot be given work.' : ' has been reinstated.'), 'ok');
            return loadFleet();
          }, function (err) { pageMessage(err.message); });
        });
      });
      body.appendChild(el('tr', { class: d.active ? null : 'is-off' },
        cell('Call sign', el('b', { text: d.callsign })),
        cell('Name', [d.name, d.phone ? el('div', { class: 'small muted nowrap', text: NB.phone(d.phone) }) : null]),
        cell('Vehicle', v ? [v.reg, el('div', { class: 'small muted', text: [v.colour, v.make_model].filter(Boolean).join(' ') + ' · ' + NB.vehicle(v.type) })] : el('span', { class: 'flag-bad', text: 'No vehicle' })),
        cell('Commission', d.commission_percent + '%', 'r'),
        cell('Status', [status].concat(problems)),
        cell('Documents', el('ul', { class: 'doc-list small' }, docFlags(d.documents), v ? docFlags(v.documents, 'Vehicle ') : null)),
        cell('', el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-small', type: 'button', text: 'Edit', 'aria-label': 'Edit ' + d.callsign, on: { click: function () { openDriver(d); } } }), toggle))
      ));
    });
    data.vehicles.forEach(function (v) {
      var who = data.drivers.filter(function (d) { return d.vehicle_id === v.id; }).map(function (d) { return d.callsign; }).join(', ');
      (v.documents || []).forEach(function (doc) { var n = daysUntil(doc.expires); if (n >= 0 && n <= 30) expiring.push('Vehicle ' + v.reg + (who ? ' (' + who + ')' : '') + ': ' + doc.kind + ' expires ' + NB.niceDate(doc.expires)); });
    });
    var alerts = NB.clear($('driver-alerts'));
    if (blocked.length) {
      alerts.appendChild(el('div', { class: 'msg msg-error' },
        el('b', { text: blocked.length === 1 ? '1 driver cannot be given work' : blocked.length + ' drivers cannot be given work' }),
        el('ul', null, blocked.map(function (d) { return el('li', { text: d.callsign + ' ' + d.name + ': ' + d.problems.map(NB.niceDates).join('; ') }); }))));
    }
    if (expiring.length) {
      alerts.appendChild(el('div', { class: 'msg msg-warn' },
        el('b', { text: 'Running out in the next 30 days' }),
        el('ul', null, expiring.map(function (t) { return el('li', { text: t }); }))));
    }
  }
  function renderVehicles() {
    var body = NB.clear($('vehicles-body'));
    if (!data.vehicles.length) body.appendChild(emptyRow(7, 'No vehicles yet. Add the first one.'));
    data.vehicles.forEach(function (v) {
      var who = data.drivers.filter(function (d) { return d.vehicle_id === v.id; }).map(function (d) { return d.callsign + ' ' + d.name; }).join(', ');
      body.appendChild(el('tr', null,
        cell('Registration', el('b', { text: v.reg })),
        cell('Car', [v.colour, v.make_model].filter(Boolean).join(' ')),
        cell('Type', NB.vehicle(v.type)),
        cell('Seats', v.seats, 'r'),
        cell('Documents', el('ul', { class: 'doc-list small' }, docFlags(v.documents))),
        cell('Driven by', who || el('span', { class: 'muted', text: 'Nobody' })),
        cell('', el('button', { class: 'btn btn-small', type: 'button', text: 'Edit', 'aria-label': 'Edit ' + v.reg, on: { click: function () { openVehicle(v); } } }))
      ));
    });
  }

  // Driver box
  var driverDocs = docEditor($('d-docs'), $('d-add-doc'), 'driver-doc-kinds', 'Driver');
  var editingDriver = null;
  function openDriver(d) {
    editingDriver = d;
    $('driver-title').textContent = d ? 'Edit ' + d.callsign + ' ' + d.name : 'Add a driver';
    $('d-callsign').value = d ? d.callsign : '';
    $('d-callsign').disabled = !!d;
    $('d-callsign-hint').hidden = !!d;
    $('d-name').value = d ? d.name : '';
    $('d-phone').value = d ? NB.phone(d.phone) : '';
    $('d-pin').value = '';
    $('d-pin-label').textContent = d ? 'New PIN for the driver app' : 'PIN for the driver app';
    $('d-pin-hint').textContent = d ? 'Leave empty to keep the PIN they have. A new PIN logs the driver out.' : '4 to 8 digits.';
    var sel = NB.clear($('d-vehicle'));
    sel.appendChild(el('option', { value: '', text: 'No vehicle' }));
    data.vehicles.forEach(function (v) { sel.appendChild(el('option', { value: v.id, text: vehicleWords(v) + ' · ' + NB.vehicle(v.type) })); });
    sel.value = d && d.vehicle_id ? String(d.vehicle_id) : '';
    $('d-commission').value = d ? d.commission_percent : '';
    $('d-commission-hint').hidden = !!d;
    $('d-active-row').hidden = !d;
    $('d-active').checked = d ? d.active : true;
    driverDocs.set(d ? d.documents : []);
    NB.say($('driver-msg'), '');
    NB.open($('driver-dialog'));
    (d ? $('d-name') : $('d-callsign')).focus();
  }
  $('add-driver').addEventListener('click', function () { openDriver(null); });
  $('driver-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var say = function (text, box) { NB.say($('driver-msg'), text); if (box) box.focus(); };
    var d = editingDriver, body, pin = $('d-pin').value.trim(), typedCommission = $('d-commission').value.trim(), commission = Number(typedCommission);
    try { body = { name: $('d-name').value.trim(), phone: $('d-phone').value.trim(), vehicle_id: $('d-vehicle').value ? Number($('d-vehicle').value) : null, documents: driverDocs.get() }; }
    catch (err) { return say(err.message); }
    if (!d && !/^[A-Za-z0-9]{1,8}$/.test($('d-callsign').value.trim())) return say('A call sign is 1 to 8 letters or numbers.', $('d-callsign'));
    if (!body.name) return say('The driver needs a name.', $('d-name'));
    if (body.phone && !validPhone(body.phone)) return say('Type a UK phone number, or leave it empty.', $('d-phone'));
    if ((!d || pin) && !/^\d{4,8}$/.test(pin)) return say('The PIN must be 4 to 8 digits.', $('d-pin'));
    if ((d && typedCommission === '') || !(commission >= 0 && commission <= 50)) return say('Commission must be between 0 and 50 percent.', $('d-commission'));
    if (typedCommission !== '') body.commission_percent = commission; // left empty for a new driver, the firm's usual rate is used
    if (pin) body.pin = pin;
    if (d) body.active = $('d-active').checked; else body.callsign = $('d-callsign').value.trim().toUpperCase();
    NB.busy($('driver-save'), function () {
      return call(d ? 'PUT' : 'POST', d ? '/api/drivers/' + d.id : '/api/drivers', body).then(function (saved) {
        NB.close($('driver-dialog'));
        pageMessage(saved.callsign + ' ' + saved.name + (d ? ' has been saved.' : ' has been added.'), 'ok');
        return loadFleet();
      }, function (err) { say(err.message); });
    });
  });

  // Vehicle box
  var vehicleDocs = docEditor($('v-docs'), $('v-add-doc'), 'vehicle-doc-kinds', 'Vehicle');
  var editingVehicle = null;
  function openVehicle(v) {
    editingVehicle = v;
    $('vehicle-title').textContent = v ? 'Edit ' + v.reg : 'Add a vehicle';
    $('v-reg').value = v ? v.reg : '';
    $('v-reg').disabled = !!v;
    $('v-reg-hint').hidden = !!v;
    $('v-make').value = v ? v.make_model : '';
    $('v-colour').value = v ? v.colour : '';
    $('v-type').value = v ? v.type : 'saloon';
    $('v-seats').value = v ? v.seats : 4;
    vehicleDocs.set(v ? v.documents : []);
    NB.say($('vehicle-msg'), '');
    NB.open($('vehicle-dialog'));
    (v ? $('v-make') : $('v-reg')).focus();
  }
  $('add-vehicle').addEventListener('click', function () { openVehicle(null); });
  $('vehicle-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var say = function (text, box) { NB.say($('vehicle-msg'), text); if (box) box.focus(); };
    var v = editingVehicle, body, seats = Number($('v-seats').value);
    try { body = { make_model: $('v-make').value.trim(), colour: $('v-colour').value.trim(), type: $('v-type').value, seats: seats, documents: vehicleDocs.get() }; }
    catch (err) { return say(err.message); }
    if (!v && !$('v-reg').value.trim()) return say('The vehicle needs a registration.', $('v-reg'));
    if (!(seats >= 1 && seats <= 8) || seats !== Math.round(seats)) return say('Passenger seats must be a whole number from 1 to 8.', $('v-seats'));
    if (!v) body.reg = $('v-reg').value.trim().toUpperCase();
    NB.busy($('vehicle-save'), function () {
      return call(v ? 'PUT' : 'POST', v ? '/api/vehicles/' + v.id : '/api/vehicles', body).then(function (saved) {
        NB.close($('vehicle-dialog'));
        pageMessage(saved.reg + (v ? ' has been saved.' : ' has been added.'), 'ok');
        return loadFleet();
      }, function (err) { say(err.message); });
    });
  });

  // ---- Accounts and invoices ----------------------------------------------------------------------------
  function loadAccounts() {
    return call('GET', '/api/accounts').then(function (r) {
      data.accounts = r.accounts;
      data.invoices = r.invoices;
      renderAccounts();
    }, function (err) { pageMessage(err.message); });
  }
  function invoiceTable(inv) {
    return el('div', { class: 'table-wrap' }, el('table', { class: 'table stack' },
      el('thead', null, el('tr', null, el('th', { text: 'Date' }), el('th', { text: 'Booking' }), el('th', { text: 'Passenger' }), el('th', { text: 'Journey' }), el('th', { class: 'r', text: 'Amount' }))),
      el('tbody', null, inv.lines.map(function (l) {
        return el('tr', null, cell('Date', NB.niceDate(l.date)), cell('Booking', l.ref), cell('Passenger', l.passenger), cell('Journey', l.journey), cell('Amount', money(l.amount), 'r'));
      })),
      el('tfoot', null, el('tr', null, el('td', { colspan: 4, class: 'only-wide', text: 'Total' }), el('td', { class: 'r', 'data-label': 'Total', text: money(inv.total) })))
    ));
  }
  var invoiceHead = function (inv) { return 'Invoice ' + inv.id + ' · ' + inv.account_name + ' · ' + NB.niceDate(inv.from) + ' to ' + NB.niceDate(inv.to); };
  function renderAccounts() {
    var body = NB.clear($('accounts-body'));
    if (!data.accounts.length) body.appendChild(emptyRow(5, 'No accounts yet.'));
    data.accounts.forEach(function (a) {
      var toggle = el('button', { class: 'btn btn-small', type: 'button', text: a.active ? 'Close account' : 'Reopen account' });
      toggle.addEventListener('click', function () {
        NB.busy(toggle, function () {
          return call('PUT', '/api/accounts/' + a.id, { active: !a.active }).then(function () {
            pageMessage(a.name + (a.active ? ' is closed to new bookings.' : ' is open again.'), 'ok');
            return loadAccounts();
          }, function (err) { pageMessage(err.message); });
        });
      });
      body.appendChild(el('tr', { class: a.active ? null : 'is-off' },
        cell('Account', el('b', { text: a.name })),
        cell('Contact email', a.contact_email),
        cell('Discount', a.discount_percent + '%', 'r'),
        cell('Status', el('span', { class: 'pill ' + (a.active ? 'pill-good' : 'pill-bad'), text: a.active ? 'Open' : 'Closed' })),
        cell('', el('div', { class: 'btn-row' }, el('button', { class: 'btn btn-small', type: 'button', text: 'Edit', 'aria-label': 'Edit ' + a.name, on: { click: function () { openAccount(a); } } }), toggle))
      ));
    });
    var sel = $('inv-account'), keep = sel.value;
    NB.clear(sel);
    data.accounts.forEach(function (a) { sel.appendChild(el('option', { value: a.id, text: a.name + (a.active ? '' : ' (closed)') })); });
    if (keep) sel.value = keep;
    $('invoice-go').disabled = !data.accounts.length;
    var list = NB.clear($('invoices'));
    if (!data.invoices.length) list.appendChild(el('p', { class: 'empty', text: 'No invoices have been made yet.' }));
    data.invoices.forEach(function (inv) {
      list.appendChild(el('details', { class: 'invoice' },
        el('summary', null, invoiceHead(inv) + ' · ', el('span', { class: 'num', text: money(inv.total) }), el('span', { class: 'muted small', text: ' · made ' + NB.when(inv.created_at) })),
        invoiceTable(inv)));
    });
  }
  var editingAccount = null;
  function openAccount(a) {
    editingAccount = a;
    $('account-title').textContent = a ? 'Edit ' + a.name : 'Add an account';
    $('a-name').value = a ? a.name : '';
    $('a-email').value = a ? a.contact_email : '';
    $('a-discount').value = a ? a.discount_percent : 0;
    $('a-active-row').hidden = !a;
    $('a-active').checked = a ? a.active : true;
    NB.say($('account-msg'), '');
    NB.open($('account-dialog'));
    $('a-name').focus();
  }
  $('add-account').addEventListener('click', function () { openAccount(null); });
  $('account-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var say = function (text, box) { NB.say($('account-msg'), text); if (box) box.focus(); };
    var a = editingAccount, discount = Number($('a-discount').value);
    var body = { name: $('a-name').value.trim(), contact_email: $('a-email').value.trim(), discount_percent: discount };
    if (!body.name) return say('The account needs a name.', $('a-name'));
    if (body.contact_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.contact_email)) return say('That email address does not look right.', $('a-email'));
    if ($('a-discount').value === '' || !(discount >= 0 && discount <= 50)) return say('The discount must be between 0 and 50 percent.', $('a-discount'));
    if (a) body.active = $('a-active').checked;
    NB.busy($('account-save'), function () {
      return call(a ? 'PUT' : 'POST', a ? '/api/accounts/' + a.id : '/api/accounts', body).then(function (saved) {
        NB.close($('account-dialog'));
        pageMessage(saved.name + (a ? ' has been saved.' : ' has been added.'), 'ok');
        return loadAccounts();
      }, function (err) { say(err.message); });
    });
  });
  $('invoice-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var from = $('inv-from').value, to = $('inv-to').value;
    NB.clear($('invoice-result'));
    if (!$('inv-account').value) return NB.say($('invoice-msg'), 'Choose an account.');
    if (!from || !to) return NB.say($('invoice-msg'), 'Choose both dates.');
    if (from > to) return NB.say($('invoice-msg'), 'The first date must be on or before the second.');
    NB.say($('invoice-msg'), '');
    NB.busy($('invoice-go'), function () {
      return call('POST', '/api/invoices', { account_id: Number($('inv-account').value), from: from, to: to }).then(function (inv) {
        $('invoice-result').appendChild(el('div', { class: 'section' },
          el('p', { class: 'msg msg-ok', role: 'status', text: 'Invoice made: ' + inv.lines.length + (inv.lines.length === 1 ? ' journey, ' : ' journeys, ') + money(inv.total) + '.' }),
          el('h3', { text: invoiceHead(inv) }),
          invoiceTable(inv)));
        return loadAccounts();
      }, function (err) { NB.say($('invoice-msg'), err.message); });
    });
  });

  // ---- Fares -----------------------------------------------------------------------------------------------
  var FIELDS = [
    ['t-flag_fall', ['flag_fall']], ['t-per_mile', ['per_mile']], ['t-minimum_fare', ['minimum_fare']], ['t-airport_pickup_fee', ['airport_pickup_fee']], ['t-cancellation_fee', ['cancellation_fee']],
    ['t-vm-saloon', ['vehicle_multiplier', 'saloon']], ['t-vm-estate', ['vehicle_multiplier', 'estate']], ['t-vm-mpv', ['vehicle_multiplier', 'mpv']], ['t-vm-wav', ['vehicle_multiplier', 'wav']],
    ['t-night-from', ['night', 'from']], ['t-night-to', ['night', 'to']], ['t-night-multiplier', ['night', 'multiplier']], ['t-busy_cap', ['busy_cap']],
    ['t-waiting-free', ['waiting', 'free_minutes']], ['t-waiting-per', ['waiting', 'per_minute']]
  ];
  // The server names the setting it did not like; these are the names the office sees on the form.
  var SETTING_NAMES = [
    ['vehicle_multiplier.saloon', 'The standard car rate'], ['vehicle_multiplier.estate', 'The estate rate'], ['vehicle_multiplier.mpv', 'The 6-seater rate'], ['vehicle_multiplier.wav', 'The wheelchair accessible rate'],
    ['night.multiplier', 'The night rate'], ['night.from', 'The hour the night rate starts'], ['night.to', 'The hour the night rate ends'],
    ['waiting.free_minutes', 'Free waiting minutes'], ['waiting.per_minute', 'The waiting charge per minute'],
    ['airport_pickup_fee', 'The airport pickup fee'], ['cancellation_fee', 'The cancellation fee'], ['minimum_fare', 'The minimum fare'], ['flag_fall', 'The starting charge'], ['per_mile', 'The price per mile'],
    ['busy_multiplier', 'The busy uplift'], ['busy_cap', 'The highest busy uplift'], ['special_dates needs', 'Each special date needs'], ['fixed_fares needs from, to and', 'Each fixed fare needs a “from” area, a “to” area and'], ['special_dates', 'Special dates'], ['fixed_fares', 'Fixed fares'], [' (YYYY-MM-DD)', ''], [' multiplier', ' rate']
  ];
  var plainSettings = function (text) { SETTING_NAMES.forEach(function (p) { text = text.split(p[0]).join(p[1]); }); return text; };

  function specialRow(d) {
    var n = ++specialRow.n;
    var row = el('div', { class: 'row dates' },
      el('div', null, el('label', { for: 'sd-date-' + n, text: 'Date' }), el('input', { id: 'sd-date-' + n, type: 'date', required: true, value: d ? d.date : '' })),
      el('div', null, el('label', { for: 'sd-name-' + n, text: 'Name shown on the price' }), el('input', { id: 'sd-name-' + n, type: 'text', maxlength: 40, required: true, value: d ? d.name || '' : '' })),
      el('div', null, el('label', { for: 'sd-mult-' + n, text: 'Rate' }), el('input', { id: 'sd-mult-' + n, type: 'number', min: 1, max: 5, step: 0.01, required: true, inputmode: 'decimal', value: d ? d.multiplier : 1.5 })));
    row.appendChild(el('button', { class: 'btn btn-small', type: 'button', text: 'Remove', 'aria-label': 'Remove this date', on: { click: function () { row.remove(); } } }));
    $('special-dates').appendChild(row);
    return row;
  }
  specialRow.n = 0;
  function zoneSelect(id, value) {
    var sel = el('select', { id: id });
    data.zones.forEach(function (z) { sel.appendChild(el('option', { value: z.id, text: z.name })); });
    if (value && !data.zones.some(function (z) { return z.id === value; })) sel.appendChild(el('option', { value: value, text: value }));
    if (value) sel.value = value;
    return sel;
  }
  function fixedRow(f) {
    var n = ++fixedRow.n;
    var row = el('div', { class: 'row fixed' },
      el('div', null, el('label', { for: 'ff-from-' + n, text: 'From' }), zoneSelect('ff-from-' + n, f && f.from)),
      el('div', null, el('label', { for: 'ff-to-' + n, text: 'To' }), zoneSelect('ff-to-' + n, f && f.to)),
      el('div', null, el('label', { for: 'ff-fare-' + n, text: 'Fare (£)' }), el('input', { id: 'ff-fare-' + n, type: 'number', min: 0.01, max: 1000, step: 0.01, required: true, inputmode: 'decimal', value: f ? f.fare : '' })),
      el('label', { class: 'choice' }, el('input', { type: 'checkbox', checked: f ? !!f.both_ways : true }), ' Both ways'));
    row.appendChild(el('button', { class: 'btn btn-small', type: 'button', text: 'Remove', 'aria-label': 'Remove this fixed fare', on: { click: function () { row.remove(); } } }));
    $('fixed-fares').appendChild(row);
    return row;
  }
  fixedRow.n = 0;
  $('add-special').addEventListener('click', function () { specialRow(null).querySelector('input').focus(); });
  $('add-fixed').addEventListener('click', function () { fixedRow(null).querySelector('select').focus(); });

  function fillTariff() {
    var t = data.tariff;
    FIELDS.forEach(function (f) {
      var v = t;
      f[1].forEach(function (k) { v = v == null ? v : v[k]; });
      $(f[0]).value = v == null ? '' : v;
    });
    NB.clear($('special-dates'));
    (t.special_dates || []).forEach(specialRow);
    NB.clear($('fixed-fares'));
    (t.fixed_fares || []).forEach(fixedRow);
  }
  function loadTariff() {
    var zones = data.zones.length ? Promise.resolve() : call('GET', '/api/board').then(function (b) { data.zones = b.zones; });
    return zones.then(function () { return call('GET', '/api/tariff'); }).then(function (t) {
      data.tariff = t;
      loaded.fares = true;
      fillTariff();
      NB.say($('fares-msg'), '');
    }, function (err) { NB.say($('fares-msg'), err.message); });
  }
  $('fares-reset').addEventListener('click', function () { NB.busy($('fares-reset'), loadTariff); });
  $('fares-form').addEventListener('submit', function (e) {
    e.preventDefault(); // the browser has already checked every box is filled in and in range
    if (!data.tariff) return;
    NB.say($('fares-msg'), '');
    NB.busy($('fares-save'), function () {
      // Start from what the server has now, so the controller's busy uplift is not undone by an old copy.
      return call('GET', '/api/tariff').then(function (now) {
        var t = JSON.parse(JSON.stringify(now));
        FIELDS.forEach(function (f) {
          var o = t;
          f[1].slice(0, -1).forEach(function (k) { o = o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}; });
          o[f[1][f[1].length - 1]] = Number($(f[0]).value);
        });
        t.special_dates = Array.prototype.map.call($('special-dates').children, function (row) {
          var i = row.querySelectorAll('input');
          return { date: i[0].value, name: i[1].value.trim(), multiplier: Number(i[2].value) };
        });
        t.fixed_fares = Array.prototype.map.call($('fixed-fares').children, function (row) {
          var s = row.querySelectorAll('select'), i = row.querySelectorAll('input');
          return { from: s[0].value, to: s[1].value, fare: Number(i[0].value), both_ways: i[1].checked };
        });
        var same = t.fixed_fares.find(function (f) { return f.from === f.to; });
        if (same) throw new Error('A fixed fare needs two different areas.');
        if (t.busy_multiplier > t.busy_cap) t.busy_multiplier = t.busy_cap;
        return call('PUT', '/api/tariff', t);
      }).then(function (saved) {
        data.tariff = saved;
        fillTariff();
        NB.say($('fares-msg'), 'Fares saved. New prices use them from now.', 'ok');
      }, function (err) { NB.say($('fares-msg'), plainSettings(err.message)); });
    });
  });

  // ---- Reports -----------------------------------------------------------------------------------------------
  function barChart(byHour, period, width) {
    var W = Math.max(300, Math.min(760, Math.round(width))), narrow = W < 520;
    var H = narrow ? 290 : 310, L = 38, R = 8, T = 78, B = 48;
    var pw = W - L - R, ph = H - T - B, band = pw / 24, bw = Math.max(4, Math.min(20, band - (narrow ? 3 : 6)));
    var max = Math.max.apply(null, byHour.concat([0]));
    var step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : max <= 100 ? 20 : Math.pow(10, Math.floor(Math.log10(max))) / 2;
    var top = Math.max(step * 2, Math.ceil(max / step) * step);
    var y = function (v) { return T + ph - (v / top) * ph; };
    var chart = svg('svg', { class: 'chart', width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'group', 'aria-label': 'Bar chart: bookings by hour of the day, ' + period + '. ' + (max ? 'The busiest hour had ' + max + (max === 1 ? ' booking.' : ' bookings.') : 'There were no bookings.') + ' Use the left and right arrow keys to move between hours.' });
    chart.appendChild(svg('text', { class: 'title', x: 0, y: 16, text: 'Bookings by hour of the day' }));
    chart.appendChild(svg('text', { x: 0, y: 35, text: period }));
    chart.appendChild(svg('text', { x: 0, y: T - 14, text: 'Number of bookings' }));
    for (var v = 0; v <= top; v += step) {
      chart.appendChild(svg('line', { class: v ? 'grid' : 'axis', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
      chart.appendChild(svg('text', { x: L - 7, y: y(v) + 4, 'text-anchor': 'end', text: v }));
    }
    var tip = $('chart-tip'), peak = byHour.indexOf(max);
    byHour.forEach(function (n, h) {
      var cx = L + band * h + band / 2, hh = (h < 10 ? '0' : '') + h;
      var words = hh + ':00 to ' + hh + ':59 – ' + n + (n === 1 ? ' booking' : ' bookings');
      var hit = svg('rect', { class: 'hit', x: L + band * h, y: T, width: band, height: ph, tabindex: h === 0 ? 0 : -1, role: 'img', 'aria-label': words });
      var show = function () {
        tip.textContent = words;
        tip.style.left = Math.min(W - 80, Math.max(80, cx)) + 'px';
        tip.style.top = y(n) + 'px';
        tip.hidden = false;
      };
      var hide = function () { tip.hidden = true; };
      hit.addEventListener('mouseenter', show);
      hit.addEventListener('mouseleave', hide);
      hit.addEventListener('focus', show);
      hit.addEventListener('blur', hide);
      hit.addEventListener('keydown', function (e) {
        var to = e.key === 'ArrowRight' ? h + 1 : e.key === 'ArrowLeft' ? h - 1 : null;
        if (to == null || to < 0 || to > 23) return;
        e.preventDefault();
        chart.querySelectorAll('.hit')[to].focus();
      });
      chart.appendChild(hit);
      if (n > 0) {
        var x0 = cx - bw / 2, y0 = y(n), r = Math.min(4, (y(0) - y0), bw / 2);
        chart.appendChild(svg('path', { class: 'bar', d: 'M' + x0 + ',' + y(0) + ' V' + (y0 + r) + ' Q' + x0 + ',' + y0 + ' ' + (x0 + r) + ',' + y0 + ' H' + (x0 + bw - r) + ' Q' + (x0 + bw) + ',' + y0 + ' ' + (x0 + bw) + ',' + (y0 + r) + ' V' + y(0) + ' Z' }));
      } else chart.appendChild(svg('g'));
      if (n > 0 && h === peak) chart.appendChild(svg('text', { class: 'val', x: cx, y: y(n) - 5, 'text-anchor': 'middle', text: n }));
      if (!narrow || h % 3 === 0) chart.appendChild(svg('text', { x: cx, y: H - B + 16, 'text-anchor': 'middle', text: hh }));
    });
    chart.appendChild(svg('text', { x: L + pw / 2, y: H - 8, 'text-anchor': 'middle', text: narrow ? 'Hour the car was wanted (UK time)' : 'Hour of the day the car was wanted (UK time, 24-hour)' }));
    if (!max) chart.appendChild(svg('text', { x: L + pw / 2, y: T + ph / 2, 'text-anchor': 'middle', text: 'No bookings in these dates' }));
    return chart;
  }
  var lastChart = null;
  function drawChart() {
    if (!lastChart) return;
    var wrap = $('chart-wrap');
    Array.prototype.slice.call(wrap.querySelectorAll('svg')).forEach(function (s) { s.remove(); });
    $('chart-tip').hidden = true;
    wrap.insertBefore(barChart(lastChart.byHour, lastChart.period, wrap.clientWidth || 720), wrap.firstChild);
  }
  window.addEventListener('resize', function () { clearTimeout(drawChart.t); drawChart.t = setTimeout(drawChart, 150); });
  var SOURCES = { controller: 'controller', web: 'website', 'ai-phone': 'phone line', partner: 'partner system', demo: 'demo passengers' };
  function runReport() {
    var from = $('rep-from').value, to = $('rep-to').value;
    if (!from || !to) return NB.say($('report-msg'), 'Choose both dates.');
    if (from > to) return NB.say($('report-msg'), 'The first date must be on or before the second.');
    NB.say($('report-msg'), '');
    var q = '?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
    $('csv-link').href = '/api/bookings.csv' + q;
    var period = from === to ? NB.niceDate(from) : NB.niceDate(from) + ' to ' + NB.niceDate(to);
    return NB.busy($('report-go'), function () {
      return Promise.all([call('GET', '/api/report' + q), call('GET', '/api/statements' + q)]).then(function (res) {
        var r = res[0], st = res[1].statements;
        $('report-title').textContent = 'Summary for ' + period;
        var stats = NB.clear($('report-stats'));
        [['Bookings', r.bookings], ['Completed', r.completed], ['Cancelled', r.cancelled], ['Passenger did not show', r.no_shows], ['Takings', money(r.revenue)], ['Average fare', r.completed ? money(r.average_fare) : '–'],
          ['Average wait for a car', r.average_wait_min == null ? '–' : r.average_wait_min + ' min'], ['1 in 10 waited longer than', r.slow_wait_min == null ? '–' : r.slow_wait_min + ' min'],
          ['Booked-ahead cars on time', r.prebooked_on_time_pct == null ? '–' : r.prebooked_on_time_pct + '%']].forEach(function (s) {
          stats.appendChild(el('div', { class: 'stat' }, el('dt', { text: s[0] }), el('dd', { text: s[1] })));
        });
        var src = Object.keys(r.by_source).map(function (k) { return r.by_source[k] + ' from ' + (SOURCES[k] || k); });
        $('report-sources').textContent = src.length ? 'Where bookings came from: ' + src.join(', ') + '.' : '';
        var table = NB.clear($('hour-table'));
        table.appendChild(el('thead', null, el('tr', null, el('th', { text: 'Hour' }), el('th', { class: 'r', text: 'Bookings' }))));
        table.appendChild(el('tbody', null, r.by_hour.map(function (n, h) { var hh = (h < 10 ? '0' : '') + h; return el('tr', null, el('td', { text: hh + ':00 to ' + hh + ':59' }), el('td', { class: 'r', text: n })); })));
        $('report-card').hidden = false;
        lastChart = { byHour: r.by_hour, period: period };
        drawChart();

        var body = NB.clear($('statements-body'));
        st.forEach(function (s) {
          body.appendChild(el('tr', null,
            cell('Call sign', el('b', { text: s.callsign })), cell('Driver', s.name), cell('Jobs', s.jobs, 'r'), cell('Fares', money(s.fares), 'r'),
            cell('Paid to driver', money(s.paid_to_driver), 'r'), cell('Account work', money(s.account_work), 'r'),
            cell('Commission', money(s.commission) + ' (' + s.commission_percent + '%)', 'r'),
            cell('Balance', s.firm_owes_driver >= 0 ? 'Firm pays driver ' + money(s.firm_owes_driver) : 'Driver pays firm ' + money(-s.firm_owes_driver), 'r')));
        });
        $('statements-empty').hidden = st.length > 0;
        $('statements-card').hidden = false;
      }, function (err) { NB.say($('report-msg'), err.message); });
    });
  }
  $('report-form').addEventListener('submit', function (e) { e.preventDefault(); runReport(); });

  // ---- Start -------------------------------------------------------------------------------------------------
  var today = NB.today();
  $('rep-from').value = today;
  $('rep-to').value = today;
  $('inv-from').value = today.slice(0, 8) + '01';
  $('inv-to').value = today;
  $('csv-link').href = '/api/bookings.csv?from=' + today + '&to=' + today;
  call('GET', '/api/board').then(function (b) {
    data.zones = b.zones;
    $('operator').textContent = b.operator;
    document.title = 'Office – ' + b.operator;
  }, function () { /* the name and areas are asked for again when needed */ });
  showTab((window.location.hash || '').slice(1));
})();
