// The driver's app: log in, go on and off shift, send a position, answer job offers,
// and take a job through its steps. Made for a phone.
(function () {
  'use strict';
  var $ = NB.$, el = NB.el, setText = NB.setText, money = NB.money;

  var TOKEN_KEY = 'nb-driver-token';
  var token = NB.store.get(TOKEN_KEY) || '';
  var state = null;       // the latest picture from the server
  var poller = null;
  var offerEnds = 0;      // when the offer on screen runs out (this phone's clock)
  var lastOfferRef = '';

  var AREAS = [['City Centre', 53.7975, -1.5437], ['Headingley', 53.8195, -1.579], ['Chapel Allerton', 53.829, -1.538], ['Roundhay', 53.837, -1.505], ['Beeston', 53.773, -1.565], ['Horsforth', 53.841, -1.64], ['Crossgates', 53.806, -1.45], ['Morley', 53.744, -1.599]];
  AREAS.forEach(function (a) { $('area').appendChild(el('option', { value: a[0], text: a[0] })); });

  function api(method, url, body) {
    return NB.api(method, url, body, token).catch(function (err) {
      if (err.status === 401 && token) signedOut(err.message);
      throw err;
    });
  }

  // ---- Logging in and out ---------------------------------------------------------------------
  function showLogin(message) {
    $('login-view').hidden = false;
    $('app-view').hidden = true;
    $('logout').hidden = true;
    $('conn').hidden = true;
    setText($('who'), 'For drivers');
    NB.say($('login-msg'), message || '');
    var last = NB.store.get('nb-driver-callsign');
    if (last && !$('callsign').value) $('callsign').value = last;
    ($('callsign').value ? $('pin') : $('callsign')).focus();
  }
  function signedOut(message) {
    token = '';
    state = null;
    NB.store.drop(TOKEN_KEY);
    if (poller) { poller.stop(); poller = null; }
    stopGps();
    NB.close($('noshow-dialog'));
    showLogin(message);
  }
  function signedIn() {
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    $('logout').hidden = false;
    $('pin').value = '';
    startGps();
    if (poller) poller.stop();
    poller = NB.poll(function () { return api('GET', '/driver-api/state').then(take); }, 2000, function (ok, err) {
      if (!token) return;
      $('conn').hidden = ok || (err && err.status === 401);
    });
  }
  $('login-view').addEventListener('submit', function (e) {
    e.preventDefault();
    var callsign = $('callsign').value.trim().toUpperCase(), pin = $('pin').value.trim();
    if (!callsign) { NB.say($('login-msg'), 'Type your call sign.'); $('callsign').focus(); return; }
    if (!pin) { NB.say($('login-msg'), 'Type your PIN.'); $('pin').focus(); return; }
    NB.say($('login-msg'), '');
    NB.busy($('login-btn'), function () {
      return NB.api('POST', '/driver-api/login', { callsign: callsign, pin: pin }).then(function (r) {
        token = r.token;
        NB.store.set(TOKEN_KEY, token);
        NB.store.set('nb-driver-callsign', callsign);
        take(r);
        signedIn();
      }, function (err) {
        NB.say($('login-msg'), err.message);
        $('pin').select();
        $('pin').focus();
      });
    });
  });
  $('logout').addEventListener('click', function () {
    NB.busy($('logout'), function () {
      return api('POST', '/driver-api/logout').then(function () { signedOut(''); }, function (err) {
        if (err.status !== 401) appMessage(err.message);
      });
    });
  });
  function appMessage(text, kind) {
    NB.say($('app-msg'), text, kind);
    clearTimeout(appMessage.t);
    if (text) {
      appMessage.t = setTimeout(function () { NB.say($('app-msg'), ''); }, 9000);
      $('app-msg').scrollIntoView({ block: 'nearest' });
    }
  }

  // ---- Showing the picture ----------------------------------------------------------------------
  var mapsLink = function (p) { return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.lat + ',' + p.lng); };
  var whenWords = function (j) { return j.pickup_at ? NB.when(j.pickup_at) : 'As soon as possible'; };
  var people = function (n) { return n + (n === 1 ? ' passenger' : ' passengers'); };
  // What the passenger owes: the fare, plus any charge for keeping the driver waiting at the pickup.
  var owed = function (j) { return j.fare + (j.waiting_charge || 0); };
  var fareWords = function (j) { return j.waiting_charge ? money(owed(j)) + ' (' + money(j.fare) + ' fare + ' + money(j.waiting_charge) + ' waiting)' : money(j.fare); };
  function payWords(j) {
    if (j.payment === 'cash') return 'Cash: collect ' + money(owed(j));
    if (j.payment === 'card_in_car') return 'Card in the car: take ' + money(owed(j));
    if (j.payment === 'account') return 'On account: do not take payment';
    return NB.payment(j.payment);
  }
  function take(s) {
    if (!s || !s.driver) return;
    state = s;
    render();
  }
  function render() {
    var d = state.driver;
    setText($('operator'), state.operator);
    document.title = (state.offer ? 'Job offer – ' : '') + 'Driver app – ' + state.operator;
    setText($('who'), d.callsign + ' · ' + d.name);

    // Problems
    NB.show($('problems'), state.problems.length > 0);
    var pl = $('problem-list'), key = state.problems.join('|');
    if (pl.dataset.key !== key) {
      pl.dataset.key = key;
      NB.clear(pl);
      state.problems.forEach(function (p) { pl.appendChild(el('li', { class: 'flag-bad', text: NB.niceDates(p) })); });
    }

    // Status
    var onJob = d.state === 'to_pickup' || d.state === 'waiting' || d.state === 'on_trip';
    var words = onJob ? 'On a job' : ({ off: 'Off shift', available: 'Available', break: 'On a break' }[d.status] || d.status);
    setText($('status-now'), words);
    $('status-dot').className = 'status-dot' + (onJob ? ' is-busy' : d.status === 'available' ? ' is-available' : d.status === 'break' ? ' is-break' : '');
    var busyWith = { offered: 'You have a job offer waiting.', to_pickup: 'You are on the way to a pickup.', waiting: 'You are waiting for your passenger.', on_trip: 'You are on a journey.' }[d.state];
    if (busyWith && onJob) busyWith += d.status === 'break' ? ' After this job you are on a break, so no more jobs will be offered.' : ' You stay available for your next job.';
    setText($('status-sub'), busyWith || (d.status === 'off' ? 'You are not working. Go available when you are ready for jobs.'
      : d.status === 'break' ? 'You will not be offered jobs while you are on a break.'
      : positionOk() ? 'You can be offered jobs.' : 'You will not be offered jobs until your position is being sent. See “Your position” below.'));
    NB.show($('go-available'), d.status !== 'available');
    NB.show($('go-break'), d.status !== 'break');
    NB.show($('go-off'), d.status !== 'off');
    setText($('go-available'), d.status === 'break' ? 'Back from break: go available' : 'Go available');
    if ($('auto-accept').dataset.busy !== '1') $('auto-accept').checked = !!d.auto_accept;

    // Offer
    var o = state.offer;
    NB.show($('offer'), !!o);
    if (o) {
      offerEnds = Date.now() + o.seconds_left * 1000;
      if (o.ref !== lastOfferRef) {
        lastOfferRef = o.ref;
        try { if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]); } catch (e) { /* no buzzer on this phone */ }
        $('offer').scrollIntoView({ block: 'start' });
      }
      setText($('offer-pickup'), o.pickup.label);
      setText($('offer-dropoff'), o.dropoff.label);
      setText($('offer-fare'), money(o.fare));
      setText($('offer-payment'), NB.payment(o.payment));
      setText($('offer-passengers'), people(o.passengers));
      setText($('offer-when'), whenWords(o));
      setText($('offer-notes'), o.notes);
      NB.show($('offer-notes'), !!o.notes);
      NB.show($('offer-notes-label'), !!o.notes);
      tickOffer();
    } else lastOfferRef = '';

    // Current job
    var j = state.job;
    NB.show($('job'), !!j);
    if (j) {
      if ($('job').dataset.ref !== j.ref + j.status) { $('job').dataset.ref = j.ref + j.status; NB.say($('job-msg'), ''); }
      setText($('job-title'), 'Current job ' + j.ref);
      var at = { assigned: 0, arrived: 1, on_board: 2 }[j.status];
      Array.prototype.forEach.call($('job-steps').children, function (li, i) {
        li.className = i < at ? 'is-done' : i === at ? 'is-now' : '';
        if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      setText($('job-passenger'), j.passenger_name);
      setText($('job-phone'), NB.phone(j.phone));
      if ($('job-phone').getAttribute('href') !== 'tel:' + j.phone) $('job-phone').setAttribute('href', 'tel:' + j.phone);
      setText($('job-when'), whenWords(j));
      setText($('job-pickup'), j.pickup.label);
      setText($('job-dropoff'), j.dropoff.label);
      if ($('job-pickup-map').getAttribute('href') !== mapsLink(j.pickup)) $('job-pickup-map').setAttribute('href', mapsLink(j.pickup));
      if ($('job-dropoff-map').getAttribute('href') !== mapsLink(j.dropoff)) $('job-dropoff-map').setAttribute('href', mapsLink(j.dropoff));
      setText($('job-pickup-map'), 'Open pickup in maps');
      setText($('job-dropoff-map'), 'Open drop-off in maps');
      setText($('job-fare'), fareWords(j));
      setText($('job-payment'), payWords(j));
      setText($('job-passengers'), people(j.passengers));
      setText($('job-notes'), j.notes);
      NB.show($('job-notes'), !!j.notes);
      NB.show($('job-notes-label'), !!j.notes);
      setText($('job-next'), { assigned: 'I’ve arrived', arrived: 'Passenger on board', on_board: 'Journey complete' }[j.status] || '');
      NB.show($('job-noshow'), j.status === 'arrived');
    }

    // Next job, today
    var n = state.next;
    NB.show($('next'), !!n);
    if (n) setText($('next-text'), n.ref + ': ' + whenWords(n) + ', from ' + n.pickup.label + ' to ' + n.dropoff.label + '. ' + n.passenger_name + ', ' + people(n.passengers) + ', ' + money(n.fare) + '.');
    setText($('today-jobs'), state.today.jobs);
    setText($('today-fares'), money(state.today.fares));
    setText($('my-vehicle'), d.vehicle || 'No vehicle');
    renderPosition();
  }
  function tickOffer() {
    if (!state || !state.offer) return;
    var left = Math.max(0, Math.ceil((offerEnds - Date.now()) / 1000));
    setText($('offer-countdown'), left > 0 ? left + ' seconds left' : 'Time is up');
  }
  setInterval(tickOffer, 250);

  // ---- Shift ---------------------------------------------------------------------------------------
  function setShift(status, button, extra) {
    NB.say($('status-msg'), '');
    var body = Object.assign({ status: status }, extra || {});
    return NB.busy(button, function () {
      return api('POST', '/driver-api/shift', body).then(function (s) {
        take(s);
        if (status !== 'off') nudge();
      }, function (err) {
        if (err.status === 401) return;
        NB.say($('status-msg'), NB.niceDates(err.message));
        clearTimeout(setShift.t);
        setShift.t = setTimeout(function () { NB.say($('status-msg'), ''); }, 10000);
      });
    });
  }
  $('go-available').addEventListener('click', function () { setShift('available', $('go-available')); });
  $('go-break').addEventListener('click', function () { setShift('break', $('go-break')); });
  $('go-off').addEventListener('click', function () { setShift('off', $('go-off')); });
  $('auto-accept').addEventListener('change', function () {
    if (!state) return;
    var box = $('auto-accept'), wanted = box.checked;
    setShift(state.driver.status, box, { auto_accept: wanted }).then(function () { if (state) box.checked = !!state.driver.auto_accept; });
  });

  // ---- Offers and job steps -----------------------------------------------------------------------
  function answer(accept) {
    if (!state || !state.offer) return;
    var ref = state.offer.ref;
    NB.busy([$('offer-accept'), $('offer-decline')], function () {
      return api('POST', '/driver-api/offer', { ref: ref, accept: accept }).then(function (s) {
        take(s);
        appMessage(accept ? 'Job ' + ref + ' is yours.' : 'You declined ' + ref + '.', 'ok');
      }, function (err) { if (err.status !== 401) { appMessage(err.message); poller.now(); } });
    });
  }
  $('offer-accept').addEventListener('click', function () { answer(true); });
  $('offer-decline').addEventListener('click', function () { answer(false); });

  function step(action, button) {
    if (!state || !state.job) return;
    var j = state.job;
    NB.say($('job-msg'), '');
    return NB.busy([button, $('job-next'), $('job-noshow')], function () {
      return api('POST', '/driver-api/job', { ref: j.ref, action: action }).then(function (s) {
        take(s);
        if (action === 'complete') appMessage('Journey ' + j.ref + ' complete. ' + fareWords(j) + '.', 'ok');
        if (action === 'no_show') appMessage(j.ref + ' has been closed as a no-show.', 'ok');
      }, function (err) { if (err.status !== 401) { NB.say($('job-msg'), err.message); poller.now(); } });
    });
  }
  $('job-next').addEventListener('click', function () {
    var action = state && state.job ? { assigned: 'arrived', arrived: 'on_board', on_board: 'complete' }[state.job.status] : null;
    if (action) step(action, $('job-next'));
  });
  $('job-noshow').addEventListener('click', function () { NB.open($('noshow-dialog')); });
  $('noshow-yes').addEventListener('click', function () {
    var done = step('no_show', $('noshow-yes'));
    if (done) done.then(function () { NB.close($('noshow-dialog')); });
  });

  // ---- Position ------------------------------------------------------------------------------------
  // Jobs only go to drivers whose position has been heard in the last few minutes, so the app keeps
  // sending it while on shift: from the phone's GPS, or from an area the driver picks.
  var pos = { fix: null, fixAt: 0, area: NB.store.get('nb-driver-area') || '', watch: null, gpsProblem: '', lastTry: 0, lastSent: 0, lastSentFix: 0, sendError: '', sending: false };
  function areaPoint() { var a = AREAS.find(function (x) { return x[0] === pos.area; }); return a ? { lat: a[1], lng: a[2] } : null; }
  // A GPS fix is trusted for two minutes; after that the phone has lost its place and we say so.
  function gpsPoint() { return pos.fix && Date.now() - pos.fixAt < 120000 ? pos.fix : null; }
  function currentPoint() { return areaPoint() || gpsPoint(); }
  /** Send now if that is allowed: an area at once, GPS never more often than every 10 seconds. */
  function nudge() {
    if (areaPoint() || Date.now() - pos.lastTry >= 10000) { pos.lastTry = 0; sendPosition(); }
  }
  function positionOk() { return !!currentPoint() && !pos.sendError && pos.lastSent > 0 && Date.now() - pos.lastSent < 120000; }
  function startGps() {
    stopGps();
    if (!('geolocation' in navigator)) { pos.gpsProblem = 'This phone or browser cannot give its location.'; renderPosition(); return; }
    pos.gpsProblem = '';
    try {
      pos.watch = navigator.geolocation.watchPosition(function (p) {
        pos.fix = { lat: p.coords.latitude, lng: p.coords.longitude };
        pos.fixAt = Date.now();
        pos.gpsProblem = '';
        renderPosition();
      }, function (err) {
        if (err && err.code === 1) pos.fix = null;
        pos.gpsProblem = err && err.code === 1 ? 'This page is not allowed to use your phone’s location. You can allow it in your browser’s settings.'
          : 'Your phone could not find its location just now.';
        renderPosition();
      }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    } catch (e) {
      pos.gpsProblem = 'This phone or browser cannot give its location.';
    }
    renderPosition();
  }
  function stopGps() {
    if (pos.watch != null) { try { navigator.geolocation.clearWatch(pos.watch); } catch (e) { /* nothing to stop */ } }
    pos.watch = null;
    pos.fix = null;
    pos.lastSent = 0;
    pos.sendError = '';
  }
  function sendPosition() {
    var p = currentPoint();
    if (!token || !state || state.driver.status === 'off' || !p || pos.sending) return;
    pos.sending = true;
    pos.lastTry = Date.now();
    var fixAt = pos.fixAt;
    api('POST', '/driver-api/position', { lat: p.lat, lng: p.lng }).then(function () {
      pos.lastSent = Date.now();
      pos.lastSentFix = fixAt;
      pos.sendError = '';
    }, function (err) {
      pos.sendError = err.status === 0 ? 'no connection' : err.message;
    }).then(function () { pos.sending = false; if (state) render(); });
  }
  // GPS: a new fix goes at most every 10 seconds; an unchanged one is repeated every 30 so the office still hears from us.
  // Area: repeated every 30 seconds.
  setInterval(function () {
    if (!token || !state || state.driver.status === 'off' || !currentPoint()) return;
    var gap = Date.now() - pos.lastTry;
    var every = !areaPoint() && pos.fixAt > pos.lastSentFix ? 10000 : 30000;
    if (gap >= every) sendPosition();
    else renderPosition();
  }, 1000);
  function renderPosition() {
    if (!state) return;
    var box = $('pos-status'), off = state.driver.status === 'off', area = areaPoint();
    var text, kind;
    if (!currentPoint()) {
      kind = 'warn';
      text = 'No position is being sent' + (off ? '' : ', so you will not be offered any jobs') + '. ' + (pos.gpsProblem || 'Waiting for your phone’s location…') + ' Or set your position by area below.';
      if (pos.lastSent) pos.lastSent = 0;
    } else if (off) {
      kind = 'info';
      text = 'You are off shift, so your position is not being sent. ' + (area ? 'When you go on shift, “' + pos.area + '” will be sent as your position.' : 'When you go on shift, your phone’s location will be sent.');
    } else if (pos.sendError) {
      kind = 'warn';
      text = 'Your position is not getting through, so you will not be offered jobs: ' + (pos.sendError === 'no connection' ? 'there is no connection. Trying again.' : pos.sendError);
    } else if (!pos.lastSent) {
      kind = 'info';
      text = 'Sending your position…';
    } else {
      kind = 'ok';
      text = (area ? 'Sending “' + pos.area + '” as your position every 30 seconds.' : 'Sending your phone’s location.') + ' Last sent at ' + NB.clockSeconds(pos.lastSent) + '.';
    }
    setText(box, text);
    if (box.className !== 'msg msg-' + kind) box.className = 'msg msg-' + kind;
    var note = area && pos.gpsProblem ? pos.gpsProblem : '';
    setText($('gps-note'), note);
    NB.show($('gps-note'), !!note);
    NB.show($('use-gps'), !!area);
    if (document.activeElement !== $('area') && !$('area').value && pos.area) $('area').value = pos.area;
  }
  $('use-area').addEventListener('click', function () {
    var name = $('area').value;
    if (!name) { appMessage('Choose an area from the list first.'); $('area').focus(); return; }
    pos.area = name;
    pos.sendError = '';
    pos.lastSent = 0;
    pos.lastTry = 0;
    NB.store.set('nb-driver-area', name);
    renderPosition();
    sendPosition();
    if (state) render();
  });
  $('use-gps').addEventListener('click', function () {
    pos.area = '';
    $('area').value = '';
    NB.store.drop('nb-driver-area');
    pos.sendError = '';
    pos.lastSent = 0;
    startGps();
    if (state) render();
  });

  // ---- Start ---------------------------------------------------------------------------------------
  NB.api('GET', '/public/info').then(function (info) { if (info && info.operator && !state) setText($('operator'), info.operator + ' drivers'); }, function () { /* only the heading */ });
  if (token) {
    // Already logged in on this phone: check the login still holds before showing the app.
    NB.api('GET', '/driver-api/state', undefined, token).then(function (s) { take(s); signedIn(); }, function (err) {
      if (err.status === 401) signedOut('');
      else { signedIn(); $('conn').hidden = false; } // keep trying; the app fills in when the connection is back
    });
  } else showLogin('');
})();
