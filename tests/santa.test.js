const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createSecretSantaAssignments, verifyAssignments } = require('../src/draw');
const { SantaStore } = require('../src/store');
const { createApp } = require('../src/app');

function makeParticipants(n) {
  return Array.from({ length: n }, (_, i) => ({ id: `u${i + 1}` }));
}

test('Draw rejects fewer than 3 participants', () => {
  for (const count of [0, 1, 2]) {
    const res = createSecretSantaAssignments(makeParticipants(count));
    assert.equal(res.ok, false);
  }
});

test('Draw creates valid derangements without self-gifts or 2-cycles', () => {
  for (const count of [3, 5, 10]) {
    const parts = makeParticipants(count);
    for (let run = 0; run < 25; run++) {
      const res = createSecretSantaAssignments(parts);
      assert.equal(res.ok, true);
      const check = verifyAssignments(parts, res.pairs);
      assert.equal(check.ok, true);

      const map = new Map(res.pairs.map((p) => [p.giverId, p.receiverId]));
      for (const [g, r] of map.entries()) {
        assert.notEqual(g, r);
        assert.notEqual(map.get(r), g, 'Should avoid 2-person mutual loop');
      }
    }
  }
});

test('Draw respects symmetric exclusions and detects impossible graphs', () => {
  const parts = makeParticipants(4); // u1, u2, u3, u4
  const exclusions = [
    { aId: 'u1', bId: 'u2' },
    { aId: 'u3', bId: 'u4' }
  ];
  for (let run = 0; run < 20; run++) {
    const res = createSecretSantaAssignments(parts, exclusions);
    assert.equal(res.ok, true);
    assert.equal(verifyAssignments(parts, res.pairs, exclusions).ok, true);
    for (const pair of res.pairs) {
      assert.equal(
        (pair.giverId === 'u1' && pair.receiverId === 'u2') ||
          (pair.giverId === 'u2' && pair.receiverId === 'u1') ||
          (pair.giverId === 'u3' && pair.receiverId === 'u4') ||
          (pair.giverId === 'u4' && pair.receiverId === 'u3'),
        false
      );
    }
  }

  // Impossible: 3 people where u1 cannot pair with u2 or u3
  const impossible = createSecretSantaAssignments(makeParticipants(3), [
    { aId: 'u1', bId: 'u2' },
    { aId: 'u1', bId: 'u3' }
  ]);
  assert.equal(impossible.ok, false);
});

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async req(method, urlPath, body) {
    const headers = { Accept: 'application/json' };
    if (this.cookies.size > 0) {
      headers.Cookie = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });

    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) {
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (!v) {
          this.cookies.delete(k);
        } else {
          this.cookies.set(k, v);
        }
      }
    }

    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }
}

test('End-to-end API flow: registration, draw, zero-leakage, anonymous chat, gift status', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-test-'));
  const store = new SantaStore(tmpDir);
  const app = createApp(store);
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const admin = new CookieClient(baseUrl);
    const c1 = new CookieClient(baseUrl);
    const c2 = new CookieClient(baseUrl);
    const c3 = new CookieClient(baseUrl);

    // 1. Setup admin & invite code
    let r = await admin.req('POST', '/api/admin/setup', { pin: 'admin2027' });
    assert.equal(r.status, 200);

    r = await admin.req('PUT', '/api/admin/settings', {
      budget: '2500 ₽',
      inviteCode: 'TENET53'
    });
    assert.equal(r.status, 200);

    // 2. Invite code enforcement
    r = await c1.req('POST', '/api/auth/register', {
      name: 'Иван Петров',
      pin: '1111',
      inviteCode: 'WRONG'
    });
    assert.equal(r.status, 403);

    // 3. Register 3 colleagues
    r = await c1.req('POST', '/api/auth/register', {
      name: 'Иван Петров',
      pin: '1111',
      inviteCode: 'tenet53',
      wishlist: 'Кофе в зёрнах'
    });
    assert.equal(r.status, 201);

    // Duplicate name rejected (even with extra spaces/different case)
    r = await c2.req('POST', '/api/auth/register', {
      name: '  иван   петров ',
      pin: '2222',
      inviteCode: 'TENET53'
    });
    assert.equal(r.status, 409);

    r = await c2.req('POST', '/api/auth/register', {
      name: 'Мария Соколова',
      pin: '2222',
      inviteCode: 'TENET53',
      wishlist: 'Термокружка'
    });
    assert.equal(r.status, 201);

    // Draw fails before 3rd user
    r = await admin.req('POST', '/api/admin/draw');
    assert.equal(r.status, 400);

    r = await c3.req('POST', '/api/auth/register', {
      name: 'Дмитрий Волков',
      pin: '3333',
      inviteCode: 'TENET53',
      wishlist: 'Сертификат'
    });
    assert.equal(r.status, 201);

    // 4. Run draw
    r = await admin.req('POST', '/api/admin/draw');
    assert.equal(r.status, 200);
    assert.equal(r.json.count, 3);

    // Admin overview does not leak assignments
    const overview = await admin.req('GET', '/api/admin/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.json.assignments, undefined);

    // Public state hides sensitive fields
    const pub = await c1.req('GET', '/api/state');
    for (const p of pub.json.participants) {
      assert.equal(p.pinHash, undefined);
    }

    // 5. Each user checks /api/me -> sees unique recipient, never self
    const clients = [c1, c2, c3];
    const recipients = new Set();
    const byId = new Map();
    for (const client of clients) {
      const me = await client.req('GET', '/api/me');
      assert.equal(me.status, 200);
      assert.ok(me.json.recipient);
      assert.notEqual(me.json.recipient.id, me.json.self.id);
      recipients.add(me.json.recipient.id);
      byId.set(me.json.self.id, { client, me: me.json });
    }
    assert.equal(recipients.size, 3);

    // 6. Two-way anonymous chat & gift status
    const senderInfo = Array.from(byId.values())[0];
    const recipientInfo = byId.get(senderInfo.me.recipient.id);

    r = await senderInfo.client.req('POST', '/api/me/reveal');
    assert.equal(r.status, 200);

    r = await senderInfo.client.req('PUT', '/api/me/gift-status', { status: 'bought' });
    assert.equal(r.status, 200);

    r = await senderInfo.client.req('POST', '/api/me/messages', {
      target: 'recipient',
      text: 'Привет! Какой цвет предпочитаешь?'
    });
    assert.equal(r.status, 201);

    const recMe = await recipientInfo.client.req('GET', '/api/me');
    assert.equal(recMe.json.mySantaStatus.giftStatus, 'bought');
    assert.equal(recMe.json.messagesFromSanta.length, 1);
    assert.equal(recMe.json.messagesFromSanta[0].senderLabel, 'Ваш Тайный Санта');
    assert.equal(recMe.json.messagesFromSanta[0].text, 'Привет! Какой цвет предпочитаешь?');

    // Recipient replies anonymously
    r = await recipientInfo.client.req('POST', '/api/me/messages', {
      target: 'santa',
      text: 'Чёрный или изумрудный!'
    });
    assert.equal(r.status, 201);

    const santaMe = await senderInfo.client.req('GET', '/api/me');
    assert.equal(santaMe.json.messagesToRecipient.length, 2);
    assert.equal(santaMe.json.messagesToRecipient[1].text, 'Чёрный или изумрудный!');

    // 7. Admin resets user PIN -> old session invalidated
    const targetId = recipientInfo.me.self.id;
    r = await admin.req('POST', `/api/admin/participants/${targetId}/reset-pin`);
    assert.equal(r.status, 200);
    const tempPin = r.json.tempPin;

    const staleCheck = await recipientInfo.client.req('GET', '/api/me');
    assert.equal(staleCheck.status, 401);

    // Login with new temporary PIN works
    r = await recipientInfo.client.req('POST', '/api/auth/login', {
      participantId: targetId,
      pin: tempPin
    });
    assert.equal(r.status, 200);

    // 8. Recipient changes own PIN, confirms gift received, and registration is blocked after draw
    r = await recipientInfo.client.req('PUT', '/api/me/pin', {
      currentPin: tempPin,
      newPin: '5678'
    });
    assert.equal(r.status, 200);

    r = await recipientInfo.client.req('POST', '/api/me/confirm-received');
    assert.equal(r.status, 200);

    const lateUser = new CookieClient(baseUrl);
    r = await lateUser.req('POST', '/api/auth/register', {
      name: 'Опоздавший Коллега',
      pin: '9999',
      inviteCode: 'TENET53'
    });
    assert.equal(r.status, 409);

    // 9. Rate-limit blocks brute-force PIN attempts
    const attacker = new CookieClient(baseUrl);
    for (let i = 0; i < 8; i++) {
      r = await attacker.req('POST', '/api/auth/login', {
        participantId: targetId,
        pin: '0000'
      });
      assert.equal(r.status, 401);
    }
    r = await attacker.req('POST', '/api/auth/login', {
      participantId: targetId,
      pin: '5678'
    });
    assert.equal(r.status, 429);

    // 10. Backup & restore + reset draw
    const backup = await admin.req('GET', '/api/admin/backup');
    assert.equal(backup.status, 200);
    assert.equal(backup.json.participants.length, 3);

    r = await admin.req('POST', '/api/admin/reset-draw', { confirm: true });
    assert.equal(r.status, 200);

    const afterReset = await admin.req('GET', '/api/admin/overview');
    assert.equal(afterReset.json.event.status, 'registration');

    r = await admin.req('POST', '/api/admin/restore', backup.json);
    assert.equal(r.status, 200);

    const afterRestore = await admin.req('GET', '/api/admin/overview');
    assert.equal(afterRestore.json.event.status, 'drawn');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
