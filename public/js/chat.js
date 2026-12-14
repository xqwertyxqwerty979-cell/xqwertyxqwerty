(function () {
  'use strict';

  var INTERESTS = [
    'Müzik', 'Film & Dizi', 'Oyun', 'Spor', 'Kitap', 'Seyahat',
    'Teknoloji', 'Sanat', 'Yemek', 'Felsefe', 'Doğa', 'Mizah'
  ];
  var MAX_INTERESTS = 5;
  var MAX_LENGTH = 500;
  var TYPING_IDLE_MS = 2000;
  var SOUND_KEY = 'anonimdate-sound';
  var BASE_TITLE = 'Sohbet | AnonimDate';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    status: $('status'),
    statusText: $('status-text'),
    btnSound: $('btn-sound'),
    btnReport: $('btn-report'),
    btnNext: $('btn-next'),
    btnLeave: $('btn-leave'),
    screenStart: $('screen-start'),
    screenWait: $('screen-wait'),
    screenChat: $('screen-chat'),
    interestList: $('interest-list'),
    ageCheck: $('age-check'),
    btnStart: $('btn-start'),
    btnCancel: $('btn-cancel'),
    messages: $('messages'),
    typing: $('typing'),
    composer: $('composer'),
    input: $('input'),
    btnSend: $('btn-send'),
    charCount: $('char-count'),
    modal: $('modal-report'),
    reportCancel: $('report-cancel'),
    reportSubmit: $('report-submit'),
    toast: $('toast')
  };

  var socket = null;
  var state = 'start'; // start | wait | chat | ended
  var selected = [];
  var transcript = [];
  var typingTimer = null;
  var typingSent = false;
  var toastTimer = null;
  var hasConnected = false;
  var unreadCount = 0;

  // ---- Mesaj sesi (Web Audio, harici dosya gerektirmez) ----
  var audioCtx = null;
  var soundOn = localStorage.getItem(SOUND_KEY) !== 'off';

  function ensureAudio() {
    if (audioCtx) return audioCtx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audioCtx = new Ctx(); } catch (err) { audioCtx = null; }
    return audioCtx;
  }

  function playMessageSound() {
    if (!soundOn) return;
    var ctx = ensureAudio();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    var now = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.25, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  function renderSoundButton() {
    els.btnSound.textContent = soundOn ? 'Ses açık' : 'Ses kapalı';
    els.btnSound.setAttribute('aria-pressed', String(soundOn));
  }

  // ---- Yardımcılar ----
  function show(screen) {
    [els.screenStart, els.screenWait, els.screenChat].forEach(function (s) {
      s.classList.toggle('active', s === screen);
    });
  }

  function setStatus(kind, text) {
    els.status.className = 'chat-status ' + kind;
    els.statusText.textContent = text;
  }

  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 3200);
  }

  function addSystem(text) {
    var div = document.createElement('div');
    div.className = 'system-msg';
    div.textContent = text;
    els.messages.appendChild(div);
    scrollBottom();
  }

  function addMessage(text, mine) {
    var div = document.createElement('div');
    div.className = 'msg ' + (mine ? 'mine' : 'them');
    div.textContent = text;
    els.messages.appendChild(div);
    transcript.push({ mine: mine, text: text });
    if (transcript.length > 20) transcript.shift();
    scrollBottom();
  }

  function scrollBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function setChatInputEnabled(enabled) {
    els.input.disabled = !enabled;
    els.btnSend.disabled = !enabled;
    els.btnReport.hidden = !enabled;
    if (enabled) els.input.focus();
  }

  function resetChatUi() {
    els.messages.textContent = '';
    els.typing.textContent = '';
    els.input.value = '';
    transcript = [];
    updateCount();
    setChatInputEnabled(false);
    els.btnReport.hidden = true;
  }

  function updateCount() {
    els.charCount.textContent = els.input.value.length + ' / ' + MAX_LENGTH;
  }

  function updateChips() {
    els.btnStart.disabled = !els.ageCheck.checked;
  }

  function setTitleUnread(count) {
    document.title = count > 0 ? '(' + count + ') Yeni mesaj | AnonimDate' : BASE_TITLE;
  }

  // Sohbet ekranına dönüş: tüm durumu sıfırlar.
  function goToStart() {
    stopTyping();
    state = 'start';
    resetChatUi();
    els.btnNext.hidden = true;
    els.btnLeave.hidden = true;
    show(els.screenStart);
    setStatus(socket && socket.connected ? 'live' : '', socket && socket.connected ? 'Bağlı' : 'Bağlanıyor…');
  }

  // ---- Başlangıç ekranı ----
  function buildChips() {
    INTERESTS.forEach(function (name, i) {
      var label = document.createElement('label');
      label.className = 'chip';

      var input = document.createElement('input');
      input.type = 'checkbox';
      input.value = name;
      input.id = 'interest-' + i;

      var span = document.createElement('span');
      span.textContent = name;

      input.addEventListener('change', function () {
        if (input.checked && selected.length >= MAX_INTERESTS) {
          input.checked = false;
          toast('En fazla ' + MAX_INTERESTS + ' ilgi alanı seçebilirsin.');
          return;
        }
        selected = Array.prototype.map.call(
          els.interestList.querySelectorAll('input:checked'),
          function (el) { return el.value; }
        );
      });

      label.appendChild(input);
      label.appendChild(span);
      els.interestList.appendChild(label);
    });
  }

  // ---- Socket ----
  function connect() {
    if (typeof io !== 'function') {
      setStatus('', 'Bağlantı kurulamadı');
      toast('Sunucuya bağlanılamadı. Sayfayı yenilemeyi dene.');
      return;
    }

    socket = io({
      transports: ['websocket', 'polling'],
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000
    });

    socket.on('connect', function () {
      if (hasConnected && state !== 'start') {
        // Yeniden bağlanıldı: eski eşleşme sunucuda yok, ekranı sıfırla.
        goToStart();
        toast('Bağlantı yeniden kuruldu. Tekrar eşleşebilirsin.');
      }
      hasConnected = true;
      if (state === 'start') setStatus('live', 'Bağlı');
    });

    socket.on('disconnect', function () {
      setStatus('', 'Bağlantı koptu, yeniden bağlanılıyor…');
      if (state === 'chat') {
        addSystem('Bağlantı koptu.');
        state = 'ended';
      }
      if (state === 'wait') state = 'ended';
      setChatInputEnabled(false);
      els.typing.textContent = '';
      els.btnNext.hidden = true;
    });

    socket.on('searching', function () {
      state = 'wait';
      show(els.screenWait);
      setStatus('wait', 'Aranıyor');
    });

    socket.on('matched', function (data) {
      state = 'chat';
      resetChatUi();
      show(els.screenChat);
      setStatus('live', 'Eşleşildi');
      els.btnNext.hidden = false;
      els.btnLeave.hidden = false;
      addSystem('Biriyle eşleştin. Kimliğin gizli kalır.');
      if (data && data.shared && data.shared.length) {
        addSystem('Ortak ilgi alanları: ' + data.shared.join(', '));
      }
      setChatInputEnabled(true);
    });

    socket.on('message', function (msg) {
      if (state !== 'chat' || !msg || typeof msg.text !== 'string') return;
      addMessage(msg.text, false);
      els.typing.textContent = '';
      playMessageSound();
      if (document.hidden) {
        unreadCount += 1;
        setTitleUnread(unreadCount);
      }
    });

    socket.on('typing', function (isTyping) {
      els.typing.textContent = isTyping ? 'Karşı taraf yazıyor…' : '';
    });

    socket.on('partner-left', function (data) {
      if (state !== 'chat') return;
      state = 'ended';
      els.typing.textContent = '';
      setChatInputEnabled(false);
      els.btnReport.hidden = true;
      setStatus('', 'Sohbet sona erdi');
      var reason = data && data.reason;
      if (reason === 'reported') addSystem('Sohbet bildirim nedeniyle sonlandırıldı.');
      else if (reason === 'disconnected') addSystem('Karşı taraf bağlantısını kapattı.');
      else addSystem('Karşı taraf sohbetten ayrıldı.');
    });

    socket.on('report-received', function () {
      toast('Bildirimin alındı. Teşekkür ederiz.');
    });

    socket.on('notice', function (text) {
      toast(text);
    });

    socket.on('stats', function (s) { renderStats(s); });
  }

  function renderStats(s) {
    var el = $('online-count');
    if (el && s && typeof s.online === 'number') {
      el.textContent = s.online + ' kişi şu an çevrimiçi';
    }
  }

  // ---- Olaylar ----
  function startSearch() {
    if (!socket || !socket.connected) {
      toast('Bağlantı yok. Yeniden bağlanana kadar bekle.');
      return;
    }
    state = 'wait';
    show(els.screenWait);
    setStatus('wait', 'Aranıyor');
    socket.emit('join', { interests: selected.slice(0, MAX_INTERESTS) });
  }

  function sendMessage() {
    var text = els.input.value.trim();
    if (!text || state !== 'chat' || !socket) return;
    if (text.length > MAX_LENGTH) text = text.slice(0, MAX_LENGTH);

    var pending = els.input.value;
    els.btnSend.disabled = true;
    socket.timeout(8000).emit('message', text, function (err, res) {
      els.btnSend.disabled = state !== 'chat';
      if (err || !res || !res.ok) {
        if (state !== 'chat') return;
        if (res && res.error === 'rate') toast('Çok hızlı mesaj gönderiyorsun. Biraz bekle.');
        else if (res && res.error === 'none') toast('Karşı taraf artık bağlı değil.');
        else toast('Mesaj gönderilemedi. Tekrar dene.');
        if (els.input.value === '') els.input.value = pending;
        updateCount();
        return;
      }
      addMessage(text, true);
    });

    els.input.value = '';
    updateCount();
    stopTyping();
  }

  function notifyTyping() {
    if (state !== 'chat') return;
    if (!typingSent) {
      typingSent = true;
      if (socket) socket.emit('typing', true);
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, TYPING_IDLE_MS);
  }

  function stopTyping() {
    clearTimeout(typingTimer);
    if (typingSent && socket) socket.emit('typing', false);
    typingSent = false;
  }

  function leaveToStart() {
    if (socket) socket.emit('leave');
    goToStart();
  }

  function bindEvents() {
    // Ses tarayıcı kuralları gereği ilk kullanıcı etkileşiminde açılır.
    document.addEventListener('pointerdown', ensureAudio, { once: true });
    document.addEventListener('keydown', ensureAudio, { once: true });

    els.btnSound.addEventListener('click', function () {
      soundOn = !soundOn;
      localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off');
      renderSoundButton();
      if (soundOn) playMessageSound();
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        unreadCount = 0;
        setTitleUnread(0);
      }
    });

    els.ageCheck.addEventListener('change', updateChips);

    els.btnStart.addEventListener('click', function () {
      if (!els.ageCheck.checked) return;
      startSearch();
    });

    els.btnCancel.addEventListener('click', leaveToStart);

    els.btnNext.addEventListener('click', function () {
      if (!socket || !socket.connected) {
        toast('Bağlantı yok. Yeniden bağlanana kadar bekle.');
        return;
      }
      stopTyping();
      state = 'wait';
      resetChatUi();
      show(els.screenWait);
      setStatus('wait', 'Aranıyor');
      socket.emit('next');
    });

    els.btnLeave.addEventListener('click', leaveToStart);

    els.composer.addEventListener('submit', function (e) {
      e.preventDefault();
      sendMessage();
    });

    els.input.addEventListener('input', function () {
      updateCount();
      notifyTyping();
    });

    els.input.addEventListener('keydown', function (e) {
      // Türkçe ve diğer IME girişlerinde kelime onaylanırken Enter gönderme yapmasın.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    els.btnReport.addEventListener('click', function () {
      els.modal.classList.add('open');
      els.reportSubmit.focus();
    });

    els.reportCancel.addEventListener('click', function () {
      els.modal.classList.remove('open');
    });

    els.modal.addEventListener('click', function (e) {
      if (e.target === els.modal) els.modal.classList.remove('open');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') els.modal.classList.remove('open');
    });

    els.reportSubmit.addEventListener('click', function () {
      var checked = document.querySelector('input[name="reason"]:checked');
      var reason = checked ? checked.value : 'diger';
      els.modal.classList.remove('open');
      stopTyping();
      if (socket && state === 'chat') {
        socket.emit('report', { reason: reason, transcript: transcript });
        state = 'ended';
        setChatInputEnabled(false);
        els.btnReport.hidden = true;
        setStatus('', 'Sohbet sona erdi');
        addSystem('Bildirimin alındı. Sohbet sonlandırıldı.');
      }
    });
  }

  // ---- Başlat ----
  renderSoundButton();
  buildChips();
  bindEvents();
  connect();
})();
