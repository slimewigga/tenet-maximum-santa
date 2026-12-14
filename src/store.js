const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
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
      adminSessionVersion: 1,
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

class SantaStore {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.filePath = path.join(this.dataDir, 'store.json');
    this.databaseUrl = process.env.DATABASE_URL ? String(process.env.DATABASE_URL).trim() : '';
    this.pool = this.databaseUrl
      ? new Pool({
          connectionString: this.databaseUrl,
          ssl: { rejectUnauthorized: false }
        })
      : null;

    this.writeChain = Promise.resolve();
    this.state = this.loadInitialFromFile();
    this.ready = this.initDatabase();
  }

  async initDatabase() {
    if (!this.pool) return;

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS santa_state (
        id INTEGER PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const res = await this.pool.query('SELECT payload FROM santa_state WHERE id = 1');
    if (res.rows.length > 0 && res.rows[0].payload) {
      const clean = sanitizeState(res.rows[0].payload);
      this.state = clean;
      this.persistFileSync(clean);
    } else {
      const initial = sanitizeState(this.state);
      await this.persistDb(initial);
      this.state = initial;
    }
  }

  loadInitialFromFile() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      const fresh = createDefaultState();
      this.persistFileSync(fresh);
      return fresh;
    }

    try {
      const rawText = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(rawText);
      return sanitizeState(parsed);
    } catch {
      const backupName = `store.corrupt.${Date.now()}.json`;
      try {
        fs.copyFileSync(this.filePath, path.join(this.dataDir, backupName));
      } catch {
        // ignore copy error
      }
      const fresh = createDefaultState();
      this.persistFileSync(fresh);
      return fresh;
    }
  }

  persistFileSync(state) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  async persistDb(state) {
    if (!this.pool) return;
    await this.pool.query(
      `
      INSERT INTO santa_state (id, payload, updated_at)
      VALUES (1, $1::jsonb, NOW())
      ON CONFLICT (id) DO UPDATE
      SET payload = EXCLUDED.payload, updated_at = NOW();
      `,
      [JSON.stringify(state)]
    );
  }

  getState() {
    return this.state;
  }

  getSessionSecret() {
    return process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
      ? process.env.SESSION_SECRET.trim()
      : this.state.event.sessionSecret;
  }

  /**
   * Executes an atomic state mutation inside the serialized write queue.
   * @template T
   * @param {(draft: ReturnType<typeof createDefaultState>) => T | Promise<T>} mutator
   * @returns {Promise<T>}
   */
  update(mutator) {
    const task = this.writeChain.then(async () => {
      if (this.ready) {
        await this.ready;
      }
      const draft = structuredClone(this.state);
      const result = await mutator(draft);
      await this.persistDb(draft);
      this.persistFileSync(draft);
      this.state = draft;
      return result;
    });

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