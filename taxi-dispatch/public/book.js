// The passenger's page: see a price, book a car, then follow it. Made for a phone.
// A booking is followed with its reference and a secret key kept in the page link (after the #),
// so reloading the page or opening a shared link goes straight back to it.
(function () {
  'use strict';
  var $ = NB.$, el = NB.el, setText = NB.setText, money = NB.money;

  var LAST_KEY = 'nb-last-booking';
  var operator = '';
  var quote = null;      // the price on show, and the journey it was worked out for
  var tracking = null;   // { ref, t } while following a booking
  var poller = null;

  NB.api('GET', '/public/info').then(function (info) {
    operator = (info && info.operator) || '';
    if (!operator) return;
    setText($('operator'), operator);
    document.title = (tracking ? 'Your booking – ' : 'Book a car – ') + operator;
  }, function () { /* the page works without the name */ });

  // ---- The booking form ---------------------------------------------------------------------------
  var f = { form: $('book-view'), date: $('date'), time: $('time'), vehicle: $('vehicle'), passengers: $('passengers'), name: $('name'), phone: $('phone'), notes: $('notes'), msg: $('form-msg'), priceBtn: $('price-btn'), bookBtn: $('book-btn') };
  var search = function (q) { return NB.api('GET', '/public/places?q=' + encodeURIComponent(q)).then(function (r) { return r.places; }); };
  var pickup = NB.addressBox($('pickup'), { search: search, onChange: invalidateQuote });
  var dropoff = NB.addressBox($('dropoff'), { search: search, onChange: invalidateQuote });

  function invalidateQuote() {
    if (!quote) return;
    quote = null;
    $('quote').hidden = true;
    f.bookBtn.disabled = true;
    setText(f.bookBtn, 'Book');
    $('book-hint').hidden = false;
  }
  function syncForm() {
    var later = $('when-later').checked;
    $('later-row').hidden = !later;
    if (later && !f.date.value) { f.date.value = NB.today(); f.date.min = NB.today(); }
    $('vehicle-note').hidden = NB.vehicleFor(f.vehicle.value, f.passengers.value) === f.vehicle.value;
  }
  ['when-now', 'when-later', 'date', 'time', 'vehicle', 'passengers'].forEach(function (id) {
    $(id).addEventListener('change', function () { syncForm(); invalidateQuote(); });
    $(id).addEventListener('input', function () { syncForm(); invalidateQuote(); });
  });

  /** The journey as the office wants it, or null (after saying what is missing). */
  function journey() {
    var okPickup = pickup.check(), okDropoff = dropoff.check();
    if (!okPickup) { NB.say(f.msg, 'Choose where to pick you up from the list of results.'); $('pickup').focus(); return null; }
    if (!okDropoff) { NB.say(f.msg, 'Choose where you are going from the list of results.'); $('dropoff').focus(); return null; }
    var at = null;
    if ($('when-later').checked) {
      at = NB.ukTime(f.date.value, f.time.value);
      if (at == null) { NB.say(f.msg, 'Choose the date and time you want the car, or pick “Now”.'); (f.date.value ? f.time : f.date).focus(); return null; }
    }
    return { pickup: pickup.value(), dropoff: dropoff.value(), pickup_at: at, vehicle_type: NB.vehicleFor(f.vehicle.value, f.passengers.value) };
  }
  function seePrice() {
    NB.say(f.msg, '');
    var j = journey();
    if (!j) return;
    return NB.busy([f.priceBtn, f.bookBtn], function () {
      return NB.api('POST', '/public/quote', j).then(function (q) {
        quote = { journey: j, data: q };
        setText($('quote-fare'), money(q.fare));
        var lines = NB.clear($('quote-lines'));
        q.lines.forEach(function (l) { lines.appendChild(el('li', null, el('span', { text: l.label }), el('span', { class: 'num', text: money(l.amount) }))); });
        var later = j.pickup_at != null && j.pickup_at - Date.now() >= 5 * 60000;
        setText($('quote-eta'), later ? 'For pickup at ' + NB.when(j.pickup_at) + '.' : q.eta_minutes != null ? 'A car can be with you in about ' + NB.minutes(q.eta_minutes) + '.' : 'All our cars are busy right now, so there may be a wait.');
        $('quote').hidden = false;
        $('book-hint').hidden = true;
        setText(f.bookBtn, 'Book for ' + money(q.fare));
      }, function (err) { invalidateQuote(); NB.say(f.msg, err.message); });
    }).then(function () {
      f.bookBtn.disabled = !quote;
      if (quote) $('quote').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }
  function book() {
    NB.say(f.msg, '');
    if (!quote) return seePrice();
    if (!f.name.value.trim()) { NB.say(f.msg, 'Type your name, so the driver knows who to look for.'); f.name.focus(); return; }
    if (!f.phone.value.trim()) { NB.say(f.msg, 'Type your mobile number, so the driver can reach you.'); f.phone.focus(); return; }
    var body = Object.assign({}, quote.journey, {
      phone: f.phone.value.trim(), passenger_name: f.name.value.trim(), passengers: Number(f.passengers.value) || 1,
      payment: $('pay-card').checked ? 'card_in_car' : 'cash', notes: f.notes.value.trim()
    });
    return NB.busy([f.bookBtn, f.priceBtn], function () {
      return NB.api('POST', '/public/bookings', body).then(function (b) {
        f.form.reset();
        pickup.clear();
        dropoff.clear();
        invalidateQuote();
        syncForm();
        follow(b.ref, b.track_token, b);
      }, function (err) { NB.say(f.msg, err.message); });
    }).then(function () { f.bookBtn.disabled = !quote; });
  }
  f.form.addEventListener('submit', function (e) { e.preventDefault(); if (quote) book(); else seePrice(); });
  f.bookBtn.addEventListener('click', book);

  // ---- Following a booking --------------------------------------------------------------------------
  var DONE = { completed: true, cancelled: true, no_show: true };
  function trackUrl(extra) { return '/public/track/' + encodeURIComponent(tracking.ref) + (extra || '') + '?t=' + encodeURIComponent(tracking.t); }
  function showForm() {
    if (poller) { poller.stop(); poller = null; }
    tracking = null;
    $('conn').hidden = true;
    $('track-view').hidden = true;
    $('book-view').hidden = false;
    setText($('strap'), 'Book a car');
    document.title = 'Book a car' + (operator ? ' – ' + operator : '');
    NB.close($('cancel-dialog'));
  }
  function follow(ref, t, first) {
    if (poller) poller.stop();
    tracking = { ref: String(ref).toUpperCase(), t: t };
    NB.store.set(LAST_KEY, tracking);
    var hash = '#ref=' + encodeURIComponent(tracking.ref) + '&t=' + encodeURIComponent(t);
    if (window.location.hash !== hash) { try { window.history.replaceState(null, '', hash); } catch (e) { window.location.hash = hash; } }
    $('book-view').hidden = true;
    $('track-view').hidden = false;
    setText($('strap'), 'Your booking');
    document.title = 'Your booking' + (operator ? ' – ' + operator : '');
    setText($('track-ref'), tracking.ref);
    NB.say($('track-msg'), '');
    if (first) renderTrack(first);
    else {
      setText($('track-status'), 'Finding your booking…');
      setText($('track-eta'), '');
      $('track-driver').hidden = true;
      $('track-facts').hidden = true;
      $('cancel-btn').hidden = true;
      $('again-btn').hidden = true;
    }
    window.scrollTo(0, 0);
    var mine = tracking;
    poller = NB.poll(function () {
      return NB.api('GET', trackUrl()).then(function (b) { if (tracking === mine) renderTrack(b); });
    }, 5000, function (ok, err) {
      if (tracking !== mine) return;
      if (!ok && err && err.status === 404) {
        poller.stop();
        NB.store.drop(LAST_KEY);
        setText($('track-status'), 'We could not find that booking');
        setText($('track-eta'), 'Check the link you were given, or make a new booking.');
        $('track-driver').hidden = true;
        $('track-facts').hidden = true;
        $('cancel-btn').hidden = true;
        $('again-btn').hidden = false;
        $('track-hint').hidden = true;
        $('conn').hidden = true;
        return;
      }
      $('conn').hidden = ok;
      NB.say($('track-msg'), !ok && err && err.status ? err.message : '');
    });
  }
  function renderTrack(b) {
    var status, eta = '';
    var later = b.pickup_at && b.pickup_at - Date.now() > 15 * 60000;
    switch (b.status) {
      case 'booked':
      case 'offered':
        status = later ? 'You’re booked' : 'Finding you a driver';
        eta = later ? 'We will send a driver in time for ' + NB.when(b.pickup_at) + '.' : 'This usually takes a minute or two.';
        break;
      case 'assigned':
        status = 'Your driver is on the way';
        eta = b.eta_minutes != null ? 'About ' + NB.minutes(b.eta_minutes) + ' away.' : '';
        break;
      case 'arrived': status = 'Your driver is outside'; eta = 'Look for the car below.'; break;
      case 'on_board': status = 'You’re on your way'; break;
      case 'completed': status = 'Journey complete'; eta = 'Thank you for travelling with ' + (operator || 'us') + '.'; break;
      case 'cancelled': status = 'This booking has been cancelled'; break;
      case 'no_show': status = 'Your driver could not find you'; eta = 'The booking has been closed. Please book again if you still need a car.'; break;
      default: status = 'Booking ' + b.ref;
    }
    setText($('track-status'), status);
    setText($('track-eta'), eta);
    NB.show($('track-driver'), !!b.driver);
    if (b.driver) {
      setText($('driver-name'), b.driver.name);
      setText($('driver-car'), b.driver.car);
      setText($('driver-reg'), b.driver.reg);
    }
    $('track-facts').hidden = false;
    setText($('track-pickup'), b.pickup);
    setText($('track-dropoff'), b.dropoff);
    setText($('track-when'), b.pickup_at ? NB.when(b.pickup_at) : 'As soon as possible');
    setText($('track-fare'), money(b.fare) + (b.waiting_charge ? ' plus ' + money(b.waiting_charge) + ' waiting time, ' + money(b.fare + b.waiting_charge) + ' in all' : ''));
    NB.show($('cancel-btn'), !!b.can_cancel);
    if (!b.can_cancel) NB.close($('cancel-dialog'));
    var done = !!DONE[b.status];
    NB.show($('again-btn'), done);
    NB.show($('track-hint'), !done);
    if (done) {
      if (poller) poller.stop();
      $('conn').hidden = true;
      NB.store.drop(LAST_KEY);
    }
  }
  $('cancel-btn').addEventListener('click', function () { NB.say($('cancel-msg'), ''); NB.open($('cancel-dialog')); });
  $('cancel-yes').addEventListener('click', function () {
    if (!tracking) return;
    var mine = tracking;
    NB.busy($('cancel-yes'), function () {
      return NB.api('POST', trackUrl('/cancel')).then(function (b) {
        NB.close($('cancel-dialog'));
        if (tracking === mine) renderTrack(b);
      }, function (err) { NB.say($('cancel-msg'), err.message); });
    });
  });
  $('again-btn').addEventListener('click', function () {
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { window.location.hash = ''; }
    showForm();
    $('pickup').focus();
  });

  // ---- Start: a link to a booking, a remembered booking, or a fresh form -----------------------------
  function fromHash() {
    var p = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    var ref = p.get('ref'), t = p.get('t');
    return ref && t ? { ref: ref, t: t } : null;
  }
  function start() {
    var link = fromHash();
    if (link) { follow(link.ref, link.t); return; }
    var last = NB.store.get(LAST_KEY);
    if (last && last.ref && last.t) {
      // Only go back to a remembered booking if it is still in progress.
      NB.api('GET', '/public/track/' + encodeURIComponent(last.ref) + '?t=' + encodeURIComponent(last.t)).then(function (b) {
        if (tracking || fromHash()) return;
        if (DONE[b.status]) { NB.store.drop(LAST_KEY); showForm(); } else follow(last.ref, last.t, b);
      }, function (err) {
        if (err.status === 404) NB.store.drop(LAST_KEY);
        if (!tracking) showForm();
      });
      return;
    }
    showForm();
  }
  window.addEventListener('hashchange', function () {
    var link = fromHash();
    if (link && (!tracking || tracking.ref !== link.ref.toUpperCase() || tracking.t !== link.t)) follow(link.ref, link.t);
    else if (!link && tracking) showForm();
  });
  syncForm();
  start();
})();
