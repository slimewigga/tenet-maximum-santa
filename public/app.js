(() => {
  'use strict';

  const appState = {
    publicState: null,
    meData: null,
    adminData: null,
    activeAuthTab: 'register',
    activeCabTab: 'recipient',
    dirtyProfile: false
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined) continue;
      if (k === 'className') {
        node.className = v;
      } else if (k === 'dataset') {
        Object.assign(node.dataset, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of children) {
      if (child === null || child === undefined) continue;
      node.appendChild(
        typeof child === 'string' || typeof child === 'number'
          ? document.createTextNode(String(child))
          : child
      );
    }
    return node;
  }

  function showToast(message, type = 'info') {
    const container = $('toast-container');
    const toast = el('div', { className: `toast ${type}` }, message);
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  async function api(url, options = {}) {
    const opts = {
      method: options.method || 'GET',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      credentials: 'same-origin'
    };
    if (options.body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(options.body);
    }
    const res = await fetch(url, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && data.error) || `Ошибка запроса (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function formatTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  function populateSelectOptions(selectEl, items, placeholder) {
    const current = selectEl.value;
    selectEl.replaceChildren();
    if (placeholder !== undefined) {
      selectEl.appendChild(el('option', { value: '' }, placeholder));
    }
    for (const item of items) {
      const value = typeof item === 'string' ? item : item.value;
      const label = typeof item === 'string' ? item : item.label;
      selectEl.appendChild(el('option', { value }, label));
    }
    if (current && Array.from(selectEl.options).some((o) => o.value === current)) {
      selectEl.value = current;
    }
  }

  function renderPublicState(state) {
    appState.publicState = state;
    const { event, participants, stats, me } = state;

    $('event-title').textContent = event.title;
    $('event-notes').textContent = event.notes || '';
    $('meta-budget').textContent = event.budget || 'По договоренности';
    $('meta-date').textContent = event.exchangeDate || 'Скоро уточним';
    $('meta-count').textContent = `${stats.total} чел.`;

    const statusPill = $('event-status-pill');
    if (event.status === 'drawn') {
      statusPill.textContent = '🎄 Жеребьёвка проведена';
      statusPill.classList.add('drawn');
      $('meta-progress-label').textContent = 'Подарков куплено / под ёлкой';
      $('meta-progress').textContent = `${stats.boughtCount} / ${stats.total}`;
    } else {
      statusPill.textContent = '✨ Идёт регистрация';
      statusPill.classList.remove('drawn');
      $('meta-progress-label').textContent = 'Вишлисты заполнены';
      $('meta-progress').textContent = `${stats.withWishlist} / ${stats.total}`;
    }

    // Invite code field visibility
    const inviteWrap = $('reg-invite-wrap');
    const inviteInput = $('reg-invite');
    if (event.hasInviteCode) {
      inviteWrap.classList.remove('hidden');
      inviteInput.required = true;
    } else {
      inviteWrap.classList.add('hidden');
      inviteInput.required = false;
    }

    // Registration lock if drawn
    const isClosed = event.status !== 'registration';
    $('registration-closed-banner').classList.toggle('hidden', !isClosed);
    $('register-fields').classList.toggle('hidden', isClosed);
    if (isClosed && appState.activeAuthTab === 'register' && !me) {
      switchAuthTab('login');
    }

    // Login dropdown
    populateSelectOptions(
      $('login-participant'),
      participants.map((p) => ({ value: p.id, label: p.name })),
      participants.length ? 'Выберите ваше имя...' : 'Пока нет участников'
    );

    // Header user pill & main section visibility
    if (me) {
      $('user-pill').classList.remove('hidden');
      $('user-pill-name').textContent = me.name;
      $('auth-section').classList.add('hidden');
      $('cabinet-section').classList.remove('hidden');
    } else {
      $('user-pill').classList.add('hidden');
      $('auth-section').classList.remove('hidden');
      $('cabinet-section').classList.add('hidden');
    }

    // Roster grid
    $('roster-badge').textContent = `${participants.length} чел.`;
    const rosterGrid = $('roster-grid');
    rosterGrid.replaceChildren();
    if (participants.length === 0) {
      rosterGrid.appendChild(
        el(
          'p',
          { className: 'hint' },
          'Пока никто не зарегистрировался. Станьте первым коллегой в игре!'
        )
      );
    } else {
      for (const p of participants) {
        rosterGrid.appendChild(
          el(
            'div',
            { className: 'roster-item' },
            el('div', { className: 'roster-name' }, p.name),
            el(
              'div',
              { className: `roster-wish-badge ${p.hasWishlist ? '' : 'empty'}` },
              p.hasWishlist ? '✓ Вишлист заполнен' : '○ Вишлист пока пуст'
            )
          )
        );
      }
    }
  }

  function renderChatList(containerEl, messages, emptyText) {
    const prevCount = Number(containerEl.dataset.msgCount || 0);
    const nearBottom =
      containerEl.scrollHeight - containerEl.scrollTop - containerEl.clientHeight < 48;

    containerEl.replaceChildren();
    if (!messages || messages.length === 0) {
      containerEl.dataset.msgCount = '0';
      containerEl.appendChild(el('div', { className: 'chat-empty' }, emptyText));
      return;
    }
    for (const msg of messages) {
      const isMine = msg.senderLabel.startsWith('Вы');
      containerEl.appendChild(
        el(
          'div',
          { className: `chat-bubble ${isMine ? 'mine' : 'theirs'}` },
          el(
            'div',
            { className: 'chat-meta' },
            el('span', {}, msg.senderLabel),
            el('span', {}, formatTime(msg.createdAt))
          ),
          el('div', {}, msg.text)
        )
      );
    }
    containerEl.dataset.msgCount = String(messages.length);
    if (messages.length > prevCount || nearBottom) {
      containerEl.scrollTop = containerEl.scrollHeight;
    }
  }

  function renderMeData(data, preserveInputs = false) {
    appState.meData = data;
    const { eventStatus, self, recipient, mySantaStatus, messagesToRecipient, messagesFromSanta } =
      data;

    // Populate editable self fields only when not actively editing/polling
    if (!preserveInputs && !appState.dirtyProfile) {
      $('me-wishlist').value = self.wishlist || '';
      $('me-antiwishlist').value = self.antiWishlist || '';
    }

    // Tab 1: My Recipient
    const waitingBox = $('waiting-draw-box');
    const sealedBox = $('sealed-envelope-box');
    const revealedBox = $('recipient-revealed-box');

    if (eventStatus !== 'drawn' || !recipient) {
      waitingBox.classList.remove('hidden');
      sealedBox.classList.add('hidden');
      revealedBox.classList.add('hidden');
    } else if (!recipient.revealedAt) {
      waitingBox.classList.add('hidden');
      sealedBox.classList.remove('hidden');
      revealedBox.classList.add('hidden');
    } else {
      waitingBox.classList.add('hidden');
      sealedBox.classList.add('hidden');
      revealedBox.classList.remove('hidden');

      $('rec-name').textContent = recipient.name;

      $('rec-wishlist').textContent =
        recipient.wishlist || 'Коллега пока ничего не написал в вишлисте — можете спросить в анонимном чате справа!';
      $('rec-antiwishlist').textContent =
        recipient.antiWishlist || 'Особых ограничений не указано.';

      const buttons = $('santa-status-buttons').querySelectorAll('.status-btn');
      buttons.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.status === recipient.giftStatus);
      });

      $('rec-confirmed-badge').classList.toggle('hidden', !recipient.receivedConfirmedAt);

      renderChatList(
        $('chat-to-recipient-list'),
        messagesToRecipient,
        'Сообщений пока нет. Можете анонимно уточнить размер, вкусы или детали!'
      );
    }

    // Tab 2: My Santa status & chat
    const statusMap = {
      pending: {
        title: '🎅 Тайный Санта изучает ваш вишлист',
        sub: 'Жеребьёвка прошла! Не забудьте заполнить пожелания ниже.'
      },
      preparing: {
        title: '🛍️ Ваш Тайный Санта уже выбирает подарок',
        sub: 'Ожидайте сюрприз к обмену подарками.'
      },
      bought: {
        title: '🎁 Подарок для вас уже куплен!',
        sub: 'Скоро он окажется под новогодней ёлкой в салоне.'
      },
      delivered: {
        title: '🎄 Подарок уже ждёт вас под ёлкой!',
        sub: 'После получения нажмите кнопку подтверждения ниже.'
      }
    };

    if (eventStatus !== 'drawn' || !mySantaStatus.assigned) {
      $('my-santa-status-text').textContent = '⏳ Ожидаем проведение жеребьёвки';
      $('my-santa-status-sub').textContent =
        'Заполните вишлист, чтобы коллеге было проще выбрать идеальный подарок.';
      $('confirm-received-wrap').classList.add('hidden');
      $('received-done-badge').classList.add('hidden');
      $('form-chat-to-santa').classList.add('hidden');
    } else {
      const info = statusMap[mySantaStatus.giftStatus] || statusMap.pending;
      $('my-santa-status-text').textContent = info.title;
      $('my-santa-status-sub').textContent = mySantaStatus.giftStatusUpdatedAt
        ? `Обновлено: ${formatTime(mySantaStatus.giftStatusUpdatedAt)}`
        : info.sub;

      const isReceived = Boolean(mySantaStatus.receivedConfirmedAt);
      $('confirm-received-wrap').classList.toggle('hidden', isReceived);
      $('received-done-badge').classList.toggle('hidden', !isReceived);
      $('form-chat-to-santa').classList.remove('hidden');
    }

    renderChatList(
      $('chat-from-santa-list'),
      messagesFromSanta,
      eventStatus === 'drawn'
        ? 'Пока сообщений от вашего Тайного Санты нет. Если он что-то спросит, переписка появится здесь.'
        : 'Анонимный чат с вашим Сантой откроется после жеребьёвки.'
    );
  }

  function renderAdminModal() {
    const pub = appState.publicState;
    if (!pub) return;

    const setupForm = $('admin-setup-form');
    const loginForm = $('admin-login-form');
    const dash = $('admin-dashboard');

    if (!pub.event.hasAdminPin) {
      setupForm.classList.remove('hidden');
      loginForm.classList.add('hidden');
      dash.classList.add('hidden');
      return;
    }

    if (!pub.isAdmin) {
      setupForm.classList.add('hidden');
      loginForm.classList.remove('hidden');
      dash.classList.add('hidden');
      return;
    }

    setupForm.classList.add('hidden');
    loginForm.classList.add('hidden');
    dash.classList.remove('hidden');

    if (!appState.adminData) return;
    const { event, participants, exclusions } = appState.adminData;

    const badge = $('admin-status-badge');
    if (event.status === 'drawn') {
      badge.textContent = `Жеребьёвка проведена (${formatTime(event.drawnAt)})`;
      badge.classList.add('drawn');
    } else {
      badge.textContent = `Регистрация открыта • Участников: ${participants.length}`;
      badge.classList.remove('drawn');
    }

    $('btn-run-draw').classList.toggle('hidden', event.status === 'drawn');
    $('btn-run-draw').disabled = participants.length < 3;
    $('btn-reset-draw').classList.toggle('hidden', event.status !== 'drawn');
    $('admin-draw-hint').textContent =
      event.status === 'drawn'
        ? 'Жеребьёвка завершена. Пары скрыты даже от организатора для честной игры.'
        : participants.length < 3
          ? `Сейчас зарегистрировано ${participants.length} чел. Для запуска нужно минимум 3 участника.`
          : `Готово к запуску! Зарегистрировано ${participants.length} коллег.`;

    $('adm-title').value = event.title || '';
    $('adm-budget').value = event.budget || '';
    $('adm-date').value = event.exchangeDate || '';
    $('adm-invite').value = event.inviteCode || '';
    $('adm-notes').value = event.notes || '';

    // Exclusions selects & list
    const opts = participants.map((p) => ({ value: p.id, label: p.name }));
    populateSelectOptions($('excl-a'), opts, 'Коллега 1...');
    populateSelectOptions($('excl-b'), opts, 'Коллега 2...');
    $('admin-exclusion-form').classList.toggle('hidden', event.status !== 'registration');

    const exclList = $('admin-exclusions-list');
    exclList.replaceChildren();
    if (exclusions.length === 0) {
      exclList.appendChild(el('li', { className: 'hint' }, 'Исключения не заданы.'));
    } else {
      for (const ex of exclusions) {
        const removeBtn =
          event.status === 'registration'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger btn-sm',
                  onClick: () => deleteExclusion(ex.id)
                },
                'Удалить'
              )
            : null;
        exclList.appendChild(
          el(
            'li',
            { className: 'admin-list-item' },
            el('span', {}, `${ex.aName} ↔ ${ex.bName}`),
            removeBtn
          )
        );
      }
    }

    // Participants admin list
    const pList = $('admin-participants-list');
    pList.replaceChildren();
    if (participants.length === 0) {
      pList.appendChild(el('li', { className: 'hint' }, 'Участников пока нет.'));
    } else {
      for (const p of participants) {
        const actions = el(
          'div',
          { className: 'admin-item-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () => resetParticipantPin(p.id, p.name)
            },
            'Сбросить PIN'
          ),
          event.status === 'registration'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger btn-sm',
                  onClick: () => removeParticipant(p.id, p.name)
                },
                'Удалить'
              )
            : null
        );

        pList.appendChild(
          el(
            'li',
            { className: 'admin-list-item' },
            el('div', {}, el('strong', {}, p.name)),
            actions
          )
        );
      }
    }
  }

  async function refreshAll(preserveInputs = false) {
    const state = await api('/api/state');
    renderPublicState(state);
    if (state.me) {
      const meData = await api('/api/me');
      renderMeData(meData, preserveInputs);
    } else {
      appState.meData = null;
    }
    if (state.isAdmin && $('admin-dialog').open) {
      appState.adminData = await api('/api/admin/overview');
      renderAdminModal();
    }
  }

  function switchAuthTab(tab) {
    appState.activeAuthTab = tab;
    const isReg = tab === 'register';
    $('tab-register').classList.toggle('active', isReg);
    $('tab-login').classList.toggle('active', !isReg);
    $('tab-register').setAttribute('aria-selected', String(isReg));
    $('tab-login').setAttribute('aria-selected', String(!isReg));
    $('register-form').classList.toggle('hidden', !isReg);
    $('login-form').classList.toggle('hidden', isReg);
  }

  function switchCabTab(tab) {
    appState.activeCabTab = tab;
    $('cab-tab-recipient').classList.toggle('active', tab === 'recipient');
    $('cab-tab-santa').classList.toggle('active', tab === 'santa');
    $('cab-tab-profile').classList.toggle('active', tab === 'profile');
    $('panel-recipient').classList.toggle('hidden', tab !== 'recipient');
    $('panel-santa').classList.toggle('hidden', tab !== 'santa');
    $('panel-profile').classList.toggle('hidden', tab !== 'profile');
  }

  async function deleteExclusion(id) {
    try {
      await api(`/api/admin/exclusions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      appState.adminData = await api('/api/admin/overview');
      renderAdminModal();
      showToast('Исключение удалено.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function resetParticipantPin(id, name) {
    try {
      const res = await api(`/api/admin/participants/${encodeURIComponent(id)}/reset-pin`, {
        method: 'POST'
      });
      const banner = $('admin-temp-pin-banner');
      banner.textContent = `Новый временный PIN для ${res.name}: ${res.tempPin} — передайте его коллеге лично.`;
      banner.classList.remove('hidden');
      showToast(`Временный PIN для ${name}: ${res.tempPin}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function removeParticipant(id, name) {
    if (!window.confirm(`Удалить участника «${name}» из списка?`)) return;
    try {
      await api(`/api/admin/participants/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await refreshAll(true);
      appState.adminData = await api('/api/admin/overview');
      renderAdminModal();
      showToast(`Участник ${name} удалён.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function initSnow() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const canvas = $('snow-canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const flakes = Array.from({ length: 48 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.2 + Math.random() * 2.4,
      speed: 0.4 + Math.random() * 0.9,
      drift: (Math.random() - 0.5) * 0.45,
      alpha: 0.25 + Math.random() * 0.45
    }));

    window.addEventListener('resize', () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    });

    function tick() {
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        f.y += f.speed;
        f.x += f.drift;
        if (f.y > height + 5) {
          f.y = -5;
          f.x = Math.random() * width;
        }
        if (f.x > width + 5) f.x = -5;
        if (f.x < -5) f.x = width + 5;

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 250, 238, ${f.alpha})`;
        ctx.fill();
      }
      window.requestAnimationFrame(tick);
    }

    tick();
  }

  function wireEvents() {
    // Auth tabs
    $('tab-register').addEventListener('click', () => switchAuthTab('register'));
    $('tab-login').addEventListener('click', () => switchAuthTab('login'));

    // Cabinet tabs
    $('cab-tab-recipient').addEventListener('click', () => switchCabTab('recipient'));
    $('cab-tab-santa').addEventListener('click', () => switchCabTab('santa'));
    $('cab-tab-profile').addEventListener('click', () => switchCabTab('profile'));

    // Track dirty profile edits so auto-poll doesn't clobber typing
    ['me-wishlist', 'me-antiwishlist'].forEach((id) => {
      $(id).addEventListener('input', () => {
        appState.dirtyProfile = true;
      });
    });

    // Copy invite URL
    $('btn-copy-link').addEventListener('click', async () => {
      const url = window.location.origin + window.location.pathname;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Ссылка скопирована! Отправьте её коллегам в чат.', 'success');
      } catch {
        window.prompt('Скопируйте ссылку для коллег:', url);
      }
    });

    // Register
    $('register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/auth/register', {
          method: 'POST',
          body: {
            name: $('reg-name').value,
            pin: $('reg-pin').value,
            inviteCode: $('reg-invite').value,
            wishlist: $('reg-wishlist').value,
            antiWishlist: $('reg-antiwishlist').value
          }
        });
        $('register-form').reset();
        appState.dirtyProfile = false;
        await refreshAll(false);
        showToast('Добро пожаловать в Тайного Санту! Вы в игре 🎅', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Login
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: {
            participantId: $('login-participant').value,
            pin: $('login-pin').value
          }
        });
        $('login-pin').value = '';
        appState.dirtyProfile = false;
        await refreshAll(false);
        showToast('Вы вошли в личный кабинет!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Logout
    $('btn-logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      appState.dirtyProfile = false;
      await refreshAll(false);
      showToast('Вы вышли из аккаунта.', 'info');
    });

    // Reveal recipient card
    $('btn-reveal-recipient').addEventListener('click', async () => {
      try {
        await api('/api/me/reveal', { method: 'POST' });
        await refreshAll(true);
        showToast('Подопечный открыт! Сохраняйте интригу 🤫', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Santa gift status buttons
    $('santa-status-buttons').addEventListener('click', async (e) => {
      const btn = e.target.closest('.status-btn');
      if (!btn) return;
      try {
        await api('/api/me/gift-status', {
          method: 'PUT',
          body: { status: btn.dataset.status }
        });
        await refreshAll(true);
        showToast('Статус подарка обновлён!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Confirm gift received
    $('btn-confirm-received').addEventListener('click', async () => {
      try {
        await api('/api/me/confirm-received', { method: 'POST' });
        await refreshAll(true);
        showToast('Отлично! С наступающим Новым годом! 🎉', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Save wishlist
    $('my-wishlist-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/me/profile', {
          method: 'PUT',
          body: {
            wishlist: $('me-wishlist').value,
            antiWishlist: $('me-antiwishlist').value
          }
        });
        appState.dirtyProfile = false;
        await refreshAll(false);
        showToast('Пожелания сохранены!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Change PIN
    $('change-pin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/me/pin', {
          method: 'PUT',
          body: {
            currentPin: $('pin-current').value,
            newPin: $('pin-new').value
          }
        });
        $('change-pin-form').reset();
        showToast('Личный PIN-код успешно изменён.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Anonymous chat: Santa -> Recipient
    $('form-chat-to-recipient').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('input-chat-to-recipient');
      const text = input.value.trim();
      if (!text) return;
      try {
        await api('/api/me/messages', {
          method: 'POST',
          body: { target: 'recipient', text }
        });
        input.value = '';
        await refreshAll(true);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Anonymous chat: Recipient -> Santa
    $('form-chat-to-santa').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('input-chat-to-santa');
      const text = input.value.trim();
      if (!text) return;
      try {
        await api('/api/me/messages', {
          method: 'POST',
          body: { target: 'santa', text }
        });
        input.value = '';
        await refreshAll(true);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin modal open/close
    const dialog = $('admin-dialog');
    $('btn-open-admin').addEventListener('click', async () => {
      $('admin-temp-pin-banner').classList.add('hidden');
      if (appState.publicState?.isAdmin) {
        try {
          appState.adminData = await api('/api/admin/overview');
        } catch {
          appState.adminData = null;
          appState.publicState.isAdmin = false;
        }
      }
      renderAdminModal();
      dialog.showModal();
    });
    $('btn-close-admin').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });

    // Admin setup
    $('admin-setup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/setup', {
          method: 'POST',
          body: { pin: $('admin-setup-pin').value }
        });
        $('admin-setup-pin').value = '';
        await refreshAll(true);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Код организатора создан!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin login
    $('admin-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/login', {
          method: 'POST',
          body: { pin: $('admin-login-pin').value }
        });
        $('admin-login-pin').value = '';
        await refreshAll(true);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Вы вошли в панель организатора.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin logout
    $('btn-admin-logout').addEventListener('click', async () => {
      await api('/api/admin/logout', { method: 'POST' });
      appState.adminData = null;
      await refreshAll(true);
      renderAdminModal();
      showToast('Вы вышли из панели организатора.', 'info');
    });

    // Admin settings
    $('admin-settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/settings', {
          method: 'PUT',
          body: {
            title: $('adm-title').value,
            budget: $('adm-budget').value,
            exchangeDate: $('adm-date').value,
            inviteCode: $('adm-invite').value,
            notes: $('adm-notes').value
          }
        });
        await refreshAll(true);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Настройки сохранены!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin copy invite link
    $('btn-copy-invite-link').addEventListener('click', async () => {
      const code = $('adm-invite').value.trim();
      const base = window.location.origin + window.location.pathname;
      const url = code ? `${base}?invite=${encodeURIComponent(code)}` : base;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Ссылка-приглашение скопирована!', 'success');
      } catch {
        window.prompt('Ссылка-приглашение:', url);
      }
    });

    // Admin add exclusion
    $('admin-exclusion-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/exclusions', {
          method: 'POST',
          body: { aId: $('excl-a').value, bId: $('excl-b').value }
        });
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Исключение добавлено.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin run draw
    $('btn-run-draw').addEventListener('click', async () => {
      if (
        !window.confirm(
          'Провести жеребьёвку сейчас? После старта регистрация закроется, и каждый сможет увидеть своего подопечного.'
        )
      ) {
        return;
      }
      try {
        const res = await api('/api/admin/draw', { method: 'POST' });
        await refreshAll(true);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast(`Жеребьёвка проведена для ${res.count} коллег! 🎄`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin reset draw
    $('btn-reset-draw').addEventListener('click', async () => {
      if (
        !window.confirm(
          'Сбросить жеребьёвку? Все текущие пары и анонимные чаты будут удалены, но участники и вишлисты сохранятся.'
        )
      ) {
        return;
      }
      try {
        await api('/api/admin/reset-draw', {
          method: 'POST',
          body: { confirm: true }
        });
        await refreshAll(true);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Жеребьёвка сброшена. Регистрация снова открыта.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Admin restore JSON backup
    $('input-restore-backup').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        if (!window.confirm('Восстановить данные из файла? Текущее состояние будет заменено.')) {
          e.target.value = '';
          return;
        }
        await api('/api/admin/restore', { method: 'POST', body: json });
        e.target.value = '';
        await refreshAll(false);
        appState.adminData = await api('/api/admin/overview');
        renderAdminModal();
        showToast('Резервная копия успешно загружена!', 'success');
      } catch (err) {
        showToast(err.message || 'Ошибка чтения JSON-файла.', 'error');
      }
    });
  }

  async function init() {
    initSnow();
    wireEvents();

    const params = new URLSearchParams(window.location.search);
    const invite = params.get('invite');
    if (invite) {
      $('reg-invite').value = invite;
    }

    try {
      await refreshAll(false);
    } catch (err) {
      showToast(err.message, 'error');
    }

    // Gentle polling every 15s when page is visible
    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      refreshAll(true).catch(() => {});
    }, 15000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
