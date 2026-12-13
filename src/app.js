const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const {
  generateId,
  normalizeName,
  hashPin,
  verifyPin,
  signToken,
  verifyToken
} = require('./crypto');
const { createSecretSantaAssignments } = require('./draw');
const { RateLimiter } = require('./rateLimit');
const { VALID_GIFT_STATUSES } = require('./store');

const USER_COOKIE = 'santa_session';
const ADMIN_COOKIE = 'santa_admin';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function cookieOptions(req) {
  const isHttps =
    Boolean(req.secure) ||
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim() === 'https';

  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 30
  };
}

function cleanText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function validateUserPin(pin) {
  const s = String(pin || '').trim();
  if (!/^\d{4,8}$/.test(s)) {
    throw new HttpError(400, 'PIN-код участника должен состоять из 4–8 цифр.');
  }
  return s;
}

function validateAdminPin(pin) {
  const s = String(pin || '').trim();
  if (s.length < 4 || s.length > 24) {
    throw new HttpError(400, 'Код организатора должен быть длиной от 4 до 24 символов.');
  }
  return s;
}

function toPublicParticipant(p) {
  return {
    id: p.id,
    name: p.name,
    hasWishlist: Boolean((p.wishlist && p.wishlist.trim()) || (p.antiWishlist && p.antiWishlist.trim()))
  };
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Creates the Express application wired to the provided SantaStore.
 * @param {import('./store').SantaStore} store
 */
function createApp(store) {
  const app = express();
  const userLoginLimiter = new RateLimiter(8, 5 * 60 * 1000);
  const adminLoginLimiter = new RateLimiter(6, 5 * 60 * 1000);

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null
        }
      }
    })
  );
  app.use(express.json({ limit: '512kb' }));

  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir, { index: 'index.html' }));

  function getAuthUser(req) {
    const cookies = parseCookies(req);
    const token = cookies[USER_COOKIE];
    if (!token) return null;
    const payload = verifyToken(token, store.getSessionSecret());
    if (!payload || payload.kind !== 'user' || typeof payload.userId !== 'string') return null;

    const state = store.getState();
    const user = state.participants.find((p) => p.id === payload.userId);
    if (!user) return null;
    // Invalidate old tokens if admin reset user's PIN / sessionVersion
    if ((payload.sv || 1) !== (user.sessionVersion || 1)) return null;
    return user;
  }

  function isAdminAuthenticated(req) {
    const state = store.getState();
    if (!state.event.adminPinHash) return false;
    const cookies = parseCookies(req);
    const token = cookies[ADMIN_COOKIE];
    if (!token) return false;
    const payload = verifyToken(token, store.getSessionSecret());
    if (!payload || payload.kind !== 'admin') return false;
    return (payload.av || 1) === (state.event.adminSessionVersion || 1);
  }

  function requireUser(req, res, next) {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Требуется вход в личный кабинет.' });
    }
    req.user = user;
    return next();
  }

  function requireAdmin(req, res, next) {
    if (!isAdminAuthenticated(req)) {
      return res.status(401).json({ error: 'Требуется авторизация организатора.' });
    }
    return next();
  }

  function asyncRoute(handler) {
    return (req, res, next) => {
      Promise.resolve(handler(req, res, next)).catch((err) => {
        if (err instanceof HttpError) {
          return res.status(err.status).json({ error: err.message });
        }
        console.error('[API Error]', err);
        return res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
      });
    };
  }

  // Health check for hosting platforms
  app.get('/api/health', (_req, res) => {
    const state = store.getState();
    res.json({
      ok: true,
      status: state.event.status,
      participants: state.participants.length
    });
  });

  // Public room summary (never exposes pins, pairs, or private chats)
  app.get('/api/state', (req, res) => {
    const state = store.getState();
    const user = getAuthUser(req);
    const isAdmin = isAdminAuthenticated(req);

    const boughtCount = state.assignments.filter(
      (a) => a.giftStatus === 'bought' || a.giftStatus === 'delivered'
    ).length;
    const deliveredCount = state.assignments.filter((a) => a.giftStatus === 'delivered').length;
    const receivedCount = state.assignments.filter((a) => Boolean(a.receivedConfirmedAt)).length;
    const revealedCount = state.assignments.filter((a) => Boolean(a.revealedAt)).length;

    res.json({
      event: {
        title: state.event.title,
        dealership: state.event.dealership,
        address: state.event.address,
        budget: state.event.budget,
        exchangeDate: state.event.exchangeDate,
        notes: state.event.notes,
        status: state.event.status,
        drawnAt: state.event.drawnAt,
        hasInviteCode: Boolean(state.event.inviteCode),
        hasAdminPin: Boolean(state.event.adminPinHash)
      },
      participants: state.participants.map(toPublicParticipant),
      exclusionsCount: state.exclusions.length,
      stats: {
        total: state.participants.length,
        withWishlist: state.participants.filter(
          (p) => Boolean((p.wishlist && p.wishlist.trim()) || (p.antiWishlist && p.antiWishlist.trim()))
        ).length,
        revealedCount,
        boughtCount,
        deliveredCount,
        receivedCount
      },
      me: user ? { id: user.id, name: user.name } : null,
      isAdmin
    });
  });

  // Self-registration
  app.post(
    '/api/auth/register',
    asyncRoute(async (req, res) => {
      const name = cleanText(req.body?.name, 60).replace(/\s+/g, ' ');
      if (name.length < 2) {
        throw new HttpError(400, 'Введите имя и фамилию (минимум 2 символа).');
      }

      const pin = validateUserPin(req.body?.pin);
      const wishlist = cleanText(req.body?.wishlist, 1000);
      const antiWishlist = cleanText(req.body?.antiWishlist, 600);
      const inviteCodeInput = cleanText(req.body?.inviteCode, 40);

      const created = await store.update((draft) => {
        if (draft.event.status !== 'registration') {
          throw new HttpError(
            409,
            'Жеребьёвка уже проведена — регистрация закрыта. Если вы уже регистрировались, войдите по своему имени и PIN-коду.'
          );
        }

        if (draft.event.inviteCode) {
          if (inviteCodeInput.toLowerCase() !== draft.event.inviteCode.toLowerCase()) {
            throw new HttpError(403, 'Неверный код приглашения салона. Уточните код у организатора.');
          }
        }

        const norm = normalizeName(name);
        if (draft.participants.some((p) => p.normalizedName === norm)) {
          throw new HttpError(
            409,
            'Участник с таким именем уже зарегистрирован. Если это вы — войдите через вкладку «Войти».'
          );
        }

        const now = new Date().toISOString();
        const participant = {
          id: generateId(),
          name,
          normalizedName: norm,
          pinHash: hashPin(pin),
          sessionVersion: 1,
          wishlist,
          antiWishlist,
          createdAt: now,
          updatedAt: now
        };
        draft.participants.push(participant);
        return participant;
      });

      const token = signToken(
        { kind: 'user', userId: created.id, sv: created.sessionVersion },
        store.getSessionSecret()
      );
      res.cookie(USER_COOKIE, token, cookieOptions(req));
      res.status(201).json({ ok: true, participant: toPublicParticipant(created) });
    })
  );

  // Participant login by ID + PIN
  app.post(
    '/api/auth/login',
    asyncRoute(async (req, res) => {
      const participantId = cleanText(req.body?.participantId, 80);
      const pin = String(req.body?.pin || '').trim();
      if (!participantId || !pin) {
        throw new HttpError(400, 'Выберите имя из списка и введите ваш PIN-код.');
      }

      const limiterKey = `${getClientIp(req)}:${participantId}`;
      const limit = userLoginLimiter.check(limiterKey);
      if (limit.blocked) {
        throw new HttpError(
          429,
          `Слишком много неверных попыток PIN. Попробуйте снова через ${limit.retryAfterSec} сек.`
        );
      }

      const state = store.getState();
      const user = state.participants.find((p) => p.id === participantId);
      if (!user || !verifyPin(pin, user.pinHash)) {
        userLoginLimiter.recordFailure(limiterKey);
        throw new HttpError(401, 'Неверный PIN-код. Если забыли PIN — обратитесь к организатору.');
      }

      userLoginLimiter.reset(limiterKey);
      const token = signToken(
        { kind: 'user', userId: user.id, sv: user.sessionVersion || 1 },
        store.getSessionSecret()
      );
      res.cookie(USER_COOKIE, token, cookieOptions(req));
      res.json({ ok: true, participant: toPublicParticipant(user) });
    })
  );

  app.post('/api/auth/logout', (req, res) => {
    res.clearCookie(USER_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // Personal dashboard (zero leakage of who my Santa is!)
  app.get('/api/me', requireUser, (req, res) => {
    const state = store.getState();
    const me = req.user;

    const myAssignment =
      state.event.status === 'drawn'
        ? state.assignments.find((a) => a.giverId === me.id) || null
        : null;
    const incomingAssignment =
      state.event.status === 'drawn'
        ? state.assignments.find((a) => a.receiverId === me.id) || null
        : null;

    let recipient = null;
    let messagesToRecipient = [];
    if (myAssignment) {
      const target = state.participants.find((p) => p.id === myAssignment.receiverId);
      if (target) {
        recipient = {
          id: target.id,
          name: target.name,
          wishlist: target.wishlist || '',
          antiWishlist: target.antiWishlist || '',
          revealedAt: myAssignment.revealedAt || null,
          giftStatus: myAssignment.giftStatus || 'pending',
          giftStatusUpdatedAt: myAssignment.giftStatusUpdatedAt || null,
          receivedConfirmedAt: myAssignment.receivedConfirmedAt || null
        };
      }
      messagesToRecipient = (myAssignment.messages || []).map((m) => ({
        id: m.id,
        fromRole: m.fromRole,
        senderLabel: m.fromRole === 'santa' ? 'Вы (Тайный Санта)' : target ? target.name : 'Подопечный',
        text: m.text,
        createdAt: m.createdAt
      }));
    }

    const mySantaStatus = incomingAssignment
      ? {
          assigned: true,
          revealedBySanta: Boolean(incomingAssignment.revealedAt),
          giftStatus: incomingAssignment.giftStatus || 'pending',
          giftStatusUpdatedAt: incomingAssignment.giftStatusUpdatedAt || null,
          receivedConfirmedAt: incomingAssignment.receivedConfirmedAt || null
        }
      : {
          assigned: false,
          revealedBySanta: false,
          giftStatus: 'pending',
          giftStatusUpdatedAt: null,
          receivedConfirmedAt: null
        };

    const messagesFromSanta = incomingAssignment
      ? (incomingAssignment.messages || []).map((m) => ({
          id: m.id,
          fromRole: m.fromRole,
          senderLabel: m.fromRole === 'santa' ? 'Ваш Тайный Санта' : 'Вы',
          text: m.text,
          createdAt: m.createdAt
        }))
      : [];

    res.json({
      eventStatus: state.event.status,
      self: {
        id: me.id,
        name: me.name,
        wishlist: me.wishlist || '',
        antiWishlist: me.antiWishlist || ''
      },
      recipient,
      mySantaStatus,
      messagesToRecipient,
      messagesFromSanta
    });
  });

  // Update own wishlist (allowed before & after draw)
  app.put(
    '/api/me/profile',
    requireUser,
    asyncRoute(async (req, res) => {
      const wishlist = cleanText(req.body?.wishlist, 1000);
      const antiWishlist = cleanText(req.body?.antiWishlist, 600);

      await store.update((draft) => {
        const user = draft.participants.find((p) => p.id === req.user.id);
        if (!user) throw new HttpError(404, 'Участник не найден.');
        user.wishlist = wishlist;
        user.antiWishlist = antiWishlist;
        user.updatedAt = new Date().toISOString();
      });

      res.json({ ok: true });
    })
  );

  // Change own PIN
  app.put(
    '/api/me/pin',
    requireUser,
    asyncRoute(async (req, res) => {
      const currentPin = String(req.body?.currentPin || '').trim();
      const newPin = validateUserPin(req.body?.newPin);

      const newSv = await store.update((draft) => {
        const user = draft.participants.find((p) => p.id === req.user.id);
        if (!user) throw new HttpError(404, 'Участник не найден.');
        if (!verifyPin(currentPin, user.pinHash)) {
          throw new HttpError(401, 'Текущий PIN-код введён неверно.');
        }
        user.pinHash = hashPin(newPin);
        user.sessionVersion = (user.sessionVersion || 1) + 1;
        user.updatedAt = new Date().toISOString();
        return user.sessionVersion;
      });

      const token = signToken(
        { kind: 'user', userId: req.user.id, sv: newSv },
        store.getSessionSecret()
      );
      res.cookie(USER_COOKIE, token, cookieOptions(req));
      res.json({ ok: true });
    })
  );

  // Mark recipient card as opened/revealed
  app.post(
    '/api/me/reveal',
    requireUser,
    asyncRoute(async (req, res) => {
      await store.update((draft) => {
        if (draft.event.status !== 'drawn') {
          throw new HttpError(409, 'Жеребьёвка ещё не проведена.');
        }
        const assignment = draft.assignments.find((a) => a.giverId === req.user.id);
        if (!assignment) throw new HttpError(404, 'Назначение не найдено.');
        if (!assignment.revealedAt) {
          assignment.revealedAt = new Date().toISOString();
        }
      });
      res.json({ ok: true });
    })
  );

  // Santa updates gift status
  app.put(
    '/api/me/gift-status',
    requireUser,
    asyncRoute(async (req, res) => {
      const status = cleanText(req.body?.status, 30);
      if (!VALID_GIFT_STATUSES.includes(status)) {
        throw new HttpError(400, 'Некорректный статус подарка.');
      }

      await store.update((draft) => {
        if (draft.event.status !== 'drawn') {
          throw new HttpError(409, 'Жеребьёвка ещё не проведена.');
        }
        const assignment = draft.assignments.find((a) => a.giverId === req.user.id);
        if (!assignment) throw new HttpError(404, 'Назначение не найдено.');
        assignment.giftStatus = status;
        assignment.giftStatusUpdatedAt = new Date().toISOString();
      });

      res.json({ ok: true });
    })
  );

  // Recipient confirms gift receipt
  app.post(
    '/api/me/confirm-received',
    requireUser,
    asyncRoute(async (req, res) => {
      await store.update((draft) => {
        if (draft.event.status !== 'drawn') {
          throw new HttpError(409, 'Жеребьёвка ещё не проведена.');
        }
        const incoming = draft.assignments.find((a) => a.receiverId === req.user.id);
        if (!incoming) throw new HttpError(404, 'Назначение не найдено.');
        if (!incoming.receivedConfirmedAt) {
          incoming.receivedConfirmedAt = new Date().toISOString();
        }
      });
      res.json({ ok: true });
    })
  );

  // Two-way anonymous chat (target: 'recipient' | 'santa')
  app.post(
    '/api/me/messages',
    requireUser,
    asyncRoute(async (req, res) => {
      const target = cleanText(req.body?.target, 20);
      const text = cleanText(req.body?.text, 500);
      if (target !== 'recipient' && target !== 'santa') {
        throw new HttpError(400, 'Некорректный адресат сообщения.');
      }
      if (!text) {
        throw new HttpError(400, 'Введите текст сообщения.');
      }

      const msg = await store.update((draft) => {
        if (draft.event.status !== 'drawn') {
          throw new HttpError(409, 'Анонимный чат открывается после проведения жеребьёвки.');
        }

        const assignment =
          target === 'recipient'
            ? draft.assignments.find((a) => a.giverId === req.user.id)
            : draft.assignments.find((a) => a.receiverId === req.user.id);

        if (!assignment) throw new HttpError(404, 'Пара для переписки не найдена.');
        if (!Array.isArray(assignment.messages)) assignment.messages = [];

        if (assignment.messages.length >= 200) {
          throw new HttpError(400, 'Достигнут лимит сообщений в этом диалоге.');
        }

        const entry = {
          id: generateId(),
          fromRole: target === 'recipient' ? 'santa' : 'recipient',
          text,
          createdAt: new Date().toISOString()
        };
        assignment.messages.push(entry);
        return entry;
      });

      res.status(201).json({ ok: true, message: msg });
    })
  );

  // ======================== ADMIN / ORGANIZER ROUTES ========================

  // Initial organizer PIN setup (only when not yet configured)
  app.post(
    '/api/admin/setup',
    asyncRoute(async (req, res) => {
      const pin = validateAdminPin(req.body?.pin);
      const av = await store.update((draft) => {
        if (draft.event.adminPinHash) {
          throw new HttpError(409, 'Код организатора уже настроен. Используйте вход.');
        }
        draft.event.adminPinHash = hashPin(pin);
        draft.event.adminSessionVersion = 1;
        return draft.event.adminSessionVersion;
      });

      const token = signToken({ kind: 'admin', av }, store.getSessionSecret());
      res.cookie(ADMIN_COOKIE, token, cookieOptions(req));
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/login',
    asyncRoute(async (req, res) => {
      const state = store.getState();
      if (!state.event.adminPinHash) {
        throw new HttpError(400, 'Сначала задайте код организатора.');
      }

      const pin = String(req.body?.pin || '').trim();
      const limiterKey = `admin:${getClientIp(req)}`;
      const limit = adminLoginLimiter.check(limiterKey);
      if (limit.blocked) {
        throw new HttpError(
          429,
          `Слишком много попыток входа. Подождите ${limit.retryAfterSec} сек.`
        );
      }

      if (!verifyPin(pin, state.event.adminPinHash)) {
        adminLoginLimiter.recordFailure(limiterKey);
        throw new HttpError(401, 'Неверный код организатора.');
      }

      adminLoginLimiter.reset(limiterKey);
      const token = signToken(
        { kind: 'admin', av: state.event.adminSessionVersion || 1 },
        store.getSessionSecret()
      );
      res.cookie(ADMIN_COOKIE, token, cookieOptions(req));
      res.json({ ok: true });
    })
  );

  app.post('/api/admin/logout', (_req, res) => {
    res.clearCookie(ADMIN_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // Organizer overview (intentionally hides who drew whom so organizer can play too!)
  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    const state = store.getState();
    const byId = new Map(state.participants.map((p) => [p.id, p]));

    res.json({
      event: {
        title: state.event.title,
        dealership: state.event.dealership,
        address: state.event.address,
        budget: state.event.budget,
        exchangeDate: state.event.exchangeDate,
        notes: state.event.notes,
        inviteCode: state.event.inviteCode,
        status: state.event.status,
        drawnAt: state.event.drawnAt
      },
      participants: state.participants.map((p) => ({
        ...toPublicParticipant(p),
        createdAt: p.createdAt
      })),
      exclusions: state.exclusions
        .filter((ex) => byId.has(ex.aId) && byId.has(ex.bId))
        .map((ex) => ({
          id: ex.id,
          aId: ex.aId,
          bId: ex.bId,
          aName: byId.get(ex.aId).name,
          bName: byId.get(ex.bId).name
        }))
    });
  });

  app.put(
    '/api/admin/settings',
    requireAdmin,
    asyncRoute(async (req, res) => {
      await store.update((draft) => {
        if (typeof req.body?.title === 'string' && req.body.title.trim()) {
          draft.event.title = cleanText(req.body.title, 100);
        }
        if (typeof req.body?.budget === 'string') {
          draft.event.budget = cleanText(req.body.budget, 60);
        }
        if (typeof req.body?.exchangeDate === 'string') {
          draft.event.exchangeDate = cleanText(req.body.exchangeDate, 60);
        }
        if (typeof req.body?.notes === 'string') {
          draft.event.notes = cleanText(req.body.notes, 500);
        }
        if (typeof req.body?.inviteCode === 'string') {
          draft.event.inviteCode = cleanText(req.body.inviteCode, 30);
        }
      });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/admin/exclusions',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const aId = cleanText(req.body?.aId, 80);
      const bId = cleanText(req.body?.bId, 80);
      if (!aId || !bId || aId === bId) {
        throw new HttpError(400, 'Выберите двух разных коллег для исключения.');
      }

      const exclusion = await store.update((draft) => {
        if (draft.event.status !== 'registration') {
          throw new HttpError(409, 'Исключения можно настраивать только до жеребьёвки.');
        }
        const existsA = draft.participants.some((p) => p.id === aId);
        const existsB = draft.participants.some((p) => p.id === bId);
        if (!existsA || !existsB) {
          throw new HttpError(404, 'Указанный участник не найден.');
        }
        const dup = draft.exclusions.some(
          (ex) => (ex.aId === aId && ex.bId === bId) || (ex.aId === bId && ex.bId === aId)
        );
        if (dup) {
          throw new HttpError(409, 'Такое исключение уже добавлено.');
        }
        const item = { id: generateId(), aId, bId };
        draft.exclusions.push(item);
        return item;
      });

      res.status(201).json({ ok: true, exclusion });
    })
  );

  app.delete(
    '/api/admin/exclusions/:id',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const id = cleanText(req.params.id, 80);
      await store.update((draft) => {
        if (draft.event.status !== 'registration') {
          throw new HttpError(409, 'Нельзя менять исключения после жеребьёвки.');
        }
        const idx = draft.exclusions.findIndex((ex) => ex.id === id);
        if (idx === -1) throw new HttpError(404, 'Исключение не найдено.');
        draft.exclusions.splice(idx, 1);
      });
      res.json({ ok: true });
    })
  );

  // Reset a colleague's forgotten PIN to a random 4-digit temporary PIN
  app.post(
    '/api/admin/participants/:id/reset-pin',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const id = cleanText(req.params.id, 80);
      const tempPin = String(crypto.randomInt(1000, 10000));

      const name = await store.update((draft) => {
        const user = draft.participants.find((p) => p.id === id);
        if (!user) throw new HttpError(404, 'Участник не найден.');
        user.pinHash = hashPin(tempPin);
        user.sessionVersion = (user.sessionVersion || 1) + 1;
        user.updatedAt = new Date().toISOString();
        return user.name;
      });

      res.json({ ok: true, name, tempPin });
    })
  );

  // Remove a participant (only before draw)
  app.delete(
    '/api/admin/participants/:id',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const id = cleanText(req.params.id, 80);
      await store.update((draft) => {
        if (draft.event.status !== 'registration') {
          throw new HttpError(
            409,
            'После жеребьёвки нельзя удалить участника без сброса жеребьёвки.'
          );
        }
        const idx = draft.participants.findIndex((p) => p.id === id);
        if (idx === -1) throw new HttpError(404, 'Участник не найден.');
        draft.participants.splice(idx, 1);
        draft.exclusions = draft.exclusions.filter((ex) => ex.aId !== id && ex.bId !== id);
      });
      res.json({ ok: true });
    })
  );

  // Execute Secret Santa draw
  app.post(
    '/api/admin/draw',
    requireAdmin,
    asyncRoute(async (_req, res) => {
      const count = await store.update((draft) => {
        if (draft.event.status === 'drawn') {
          throw new HttpError(409, 'Жеребьёвка уже проведена!');
        }
        const result = createSecretSantaAssignments(draft.participants, draft.exclusions);
        if (!result.ok) {
          throw new HttpError(400, result.error);
        }

        const now = new Date().toISOString();
        draft.assignments = result.pairs.map((pair) => ({
          giverId: pair.giverId,
          receiverId: pair.receiverId,
          revealedAt: null,
          giftStatus: 'pending',
          giftStatusUpdatedAt: null,
          receivedConfirmedAt: null,
          messages: []
        }));
        draft.event.status = 'drawn';
        draft.event.drawnAt = now;
        return draft.assignments.length;
      });

      res.json({ ok: true, count });
    })
  );

  // Reset draw back to registration
  app.post(
    '/api/admin/reset-draw',
    requireAdmin,
    asyncRoute(async (req, res) => {
      if (req.body?.confirm !== true) {
        throw new HttpError(400, 'Требуется подтверждение сброса жеребьёвки.');
      }
      await store.update((draft) => {
        draft.event.status = 'registration';
        draft.event.drawnAt = null;
        draft.assignments = [];
      });
      res.json({ ok: true });
    })
  );

  // Export backup JSON (for safe migration between temporary hosts)
  app.get('/api/admin/backup', requireAdmin, (_req, res) => {
    const state = store.getState();
    res.setHeader('Content-Disposition', 'attachment; filename="tenet-maximum-santa-backup.json"');
    res.json(state);
  });

  // Restore backup JSON
  app.post(
    '/api/admin/restore',
    requireAdmin,
    asyncRoute(async (req, res) => {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.participants)) {
        throw new HttpError(400, 'Некорректный формат файла резервной копии.');
      }
      await store.restoreFromObject(payload);
      res.json({ ok: true });
    })
  );

  // Fallback to index.html for unknown non-API GET routes
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Маршрут не найден.' });
  });

  return app;
}

module.exports = { createApp };
