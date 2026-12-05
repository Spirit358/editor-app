// Staff log in: one password box. On success, go to the controller's screen.
(function () {
  'use strict';
  var $ = NB.$;
  var form = $('login-form'), box = $('password'), btn = $('login-btn'), msg = $('login-msg');

  // Show the firm's name (the passenger page's public details are the only place it is offered without logging in).
  NB.api('GET', '/public/info').then(function (info) {
    if (info && info.operator) {
      $('operator').textContent = info.operator;
      document.title = 'Staff log in – ' + info.operator;
    }
  }, function () { /* the name is a nicety; the form works without it */ });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!box.value) {
      NB.say(msg, 'Type the password.');
      box.focus();
      return;
    }
    NB.say(msg, '');
    NB.busy(btn, function () {
      return NB.api('POST', '/api/login', { password: box.value }).then(function () {
        window.location.assign('/');
      }, function (err) {
        NB.say(msg, err.message);
        box.select();
        box.focus();
      });
    });
  });
})();
