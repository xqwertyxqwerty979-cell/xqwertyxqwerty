(function () {
  'use strict';

  var yearEl = document.querySelector('[data-year]');
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  var toggle = document.querySelector('.menu-toggle');
  var nav = document.getElementById('nav-links');
  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Menüyü kapat' : 'Menüyü aç');
    });
  }

  var onlineEl = document.getElementById('online-count');
  if (onlineEl && window.fetch) {
    fetch('/api/stats', { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (data && typeof data.online === 'number') {
          onlineEl.textContent = data.online + ' kişi şu an çevrimiçi';
        }
      })
      .catch(function () {
        onlineEl.textContent = 'Anonim sohbet için hazır';
      });
  }
})();
