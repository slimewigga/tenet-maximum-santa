const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { hashPin } = require('./crypto');

const VALID_GIFT_STATUSES = ['pending', 'preparing', 'bought', 'delivered'];

function createDefaultState() {
  const adminPinFromEnv = process.env.ADMIN_PIN ? String(process.env.ADMIN_PIN).trim() : '';
  return {
    version: 1,
    event: {
      title: 'Тайный Санта — Отдел продаж TENET',
      dealership: 'Автосалон «Максимум»',
      address: 'г. Санкт-Петербург, ул. Руставели, 53',
      budget: '2 000 – 3 000 ₽',
      exchangeDate: '30 декабря, 18:00',
      notes:
        'Подарки оставляем под новогодней ёлкой в шоу-руме TENET. Обязательно подпишите имя получателя, но не раскрывайте, кто Санта!',
      inviteCode: '',
      status: 'registration', // 'registration' | 'drawn'
      drawnAt: null,
      adminPinHash: adminPinFromEnv ? hashPin(adminPinFromEnv) : null,
      sessionSecret: crypto.randomBytes(32).toString('hex')
    },
    participants: [],
    exclusions: [],
    assignments: []
  };
}

/**
 * Validates and repairs loaded JSON state structure.
 * @param {unknown} raw
 */
function sanitizeState(raw) {
  const def = createDefaultState();
  if (!raw || typeof raw !== 'object') return def;

  const eventIn = raw.event && typeof raw.event === 'object' ? raw.event : {};
  const status = eventIn.status === 'drawn' ? 'drawn' : 'registration';

  const state = {
    version: 1,
    event: {
      title: typeof eventIn.title === 'string' && eventIn.title.trim() ? eventIn.title.trim() : def.event.title,
      dealership:
        typeof eventIn.dealership === 'string' && eventIn.dealership.trim()
          ? eventIn.dealership.trim()
          : def.event.dealership,
      address:
        typeof eventIn.address === 'string' && eventIn.address.trim()
          ? eventIn.address.trim()
          : def.event.address,
      budget: typeof eventIn.budget === 'string' ? eventIn.budget.trim() : def.event.budget,
      exchangeDate:
        typeof eventIn.exchangeDate === 'string' ? eventIn.exchangeDate.trim() : def.event.exchangeDate,
      notes: typeof eventIn.notes === 'string' ? eventIn.notes.trim() : def.event.notes,
      inviteCode: typeof eventIn.inviteCode === 'string' ? eventIn.inviteCode.trim() : '',
      status,
      drawnAt: status === 'drawn' && eventIn.drawnAt ? eventIn.drawnAt : null,
      adminPinHash:
        typeof eventIn.adminPinHash === 'string' && eventIn.adminPinHash.includes(':')
          ? eventIn.adminPinHash
          : def.event.adminPinHash,
      adminSessionVersion: Number(eventIn.adminSessionVersion) || 1,
      sessionSecret:
        typeof eventIn.sessionSecret === 'string' && eventIn.sessionSecret.length >= 32
          ? eventIn.sessionSecret
          : def.event.sessionSecret
    },
    participants: Array.isArray(raw.participants) ? raw.participants : [],
    exclusions: Array.isArray(raw.exclusions) ? raw.exclusions : [],
    assignments: Array.isArray(raw.assignments) ? raw.assignments : []
  };

  if (state.event.status === 'registration') {
    state.assignments = [];
    state.event.drawnAt = null;
  }

  return state;
}

/**
 * File-backed JSON store with serialized async write queue and atomic file replacement.
 */
class SantaStore {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.filePath = path.join(this.dataDir, 'store.json');
    this.writeChain = Promise.resolve();
    this.state = this.loadInitial();
  }

  loadInitial() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      const fresh = createDefaultState();
      this.persistSync(fresh);
      return fresh;
    }

    try {
      const rawText = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(rawText);
      const clean = sanitizeState(parsed);
      return clean;
    } catch (err) {
      // Preserve corrupted file as backup rather than destroying it silently
      const backupName = `store.corrupt.${Date.now()}.json`;
      try {
        fs.copyFileSync(this.filePath, path.join(this.dataDir, backupName));
      } catch {
        // ignore copy error
      }
      const fresh = createDefaultState();
      this.persistSync(fresh);
      return fresh;
    }
  }

  persistSync(state) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  /**
   * Returns current in-memory state (read-only by convention).
   */
  getState() {
    return this.state;
  }

  /**
   * Returns active HMAC secret (env override takes precedence).
   * @returns {string}
   */
  getSessionSecret() {
    return process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
      ? process.env.SESSION_SECRET.trim()
      : this.state.event.sessionSecret;
  }

  /**
   * Executes an atomic state mutation inside the serialized write queue.
   * Mutator receives a deep clone of current state and can return a result or throw.
   * @template T
   * @param {(draft: ReturnType<typeof createDefaultState>) => T | Promise<T>} mutator
   * @returns {Promise<T>}
   */
  update(mutator) {
    const task = this.writeChain.then(async () => {
      const draft = structuredClone(this.state);
      const result = await mutator(draft);
      this.persistSync(draft);
      this.state = draft;
      return result;
    });

    // Keep queue alive even if one mutation rejects
    this.writeChain = task.catch(() => {});
    return task;
  }

  /**
   * Replaces state from an uploaded backup object.
   * @param {unknown} rawBackup
   */
  restoreFromObject(rawBackup) {
    return this.update((draft) => {
      const clean = sanitizeState(rawBackup);
      draft.version = clean.version;
      draft.event = clean.event;
      draft.participants = clean.participants;
      draft.exclusions = clean.exclusions;
      draft.assignments = clean.assignments;
    });
  }
}

module.exports = {
  SantaStore,
  VALID_GIFT_STATUSES,
  sanitizeState
};
