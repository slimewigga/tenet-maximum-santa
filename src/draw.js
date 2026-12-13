const crypto = require('node:crypto');

/**
 * Cryptographically unbiased Fisher-Yates shuffle.
 * @template T
 * @param {T[]} items
 * @returns {T[]}
 */
function cryptoShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Builds a lookup Set of forbidden directed pairs `"giverId->receiverId"`.
 * Exclusions are treated symmetrically (neither A->B nor B->A).
 * @param {Array<{aId: string, bId: string}>} exclusions
 * @returns {Set<string>}
 */
function buildForbiddenSet(exclusions) {
  const forbidden = new Set();
  for (const ex of exclusions || []) {
    if (!ex || !ex.aId || !ex.bId) continue;
    forbidden.add(`${ex.aId}->${ex.bId}`);
    forbidden.add(`${ex.bId}->${ex.aId}`);
  }
  return forbidden;
}

/**
 * Checks whether `giverId` is allowed to gift to `receiverId`.
 * @param {string} giverId
 * @param {string} receiverId
 * @param {Set<string>} forbidden
 * @returns {boolean}
 */
function isAllowedPair(giverId, receiverId, forbidden) {
  if (giverId === receiverId) return false;
  return !forbidden.has(`${giverId}->${receiverId}`);
}

/**
 * Attempts randomized single-cycle (Hamiltonian) draw respecting exclusions.
 * A single cycle guarantees no self-gifts and no 2-person mutual loops (A <-> B).
 * @param {string[]} ids
 * @param {Set<string>} forbidden
 * @param {number} maxAttempts
 * @returns {Array<{giverId: string, receiverId: string}> | null}
 */
function trySingleCycle(ids, forbidden, maxAttempts = 500) {
  const n = ids.length;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const order = cryptoShuffle(ids);
    let valid = true;
    for (let i = 0; i < n; i++) {
      const giverId = order[i];
      const receiverId = order[(i + 1) % n];
      if (!isAllowedPair(giverId, receiverId, forbidden)) {
        valid = false;
        break;
      }
    }
    if (valid) {
      return order.map((giverId, i) => ({
        giverId,
        receiverId: order[(i + 1) % n]
      }));
    }
  }
  return null;
}

/**
 * Exact backtracking solver for arbitrary exclusion graphs (prefers avoiding 2-cycles when possible).
 * @param {string[]} ids
 * @param {Set<string>} forbidden
 * @param {boolean} avoidTwoCycles
 * @returns {Array<{giverId: string, receiverId: string}> | null}
 */
function solveByBacktracking(ids, forbidden, avoidTwoCycles) {
  const shuffledGivers = cryptoShuffle(ids);
  // Order givers with fewest valid receivers first (MRV heuristic)
  const candidatesMap = new Map();
  for (const g of shuffledGivers) {
    const validReceivers = cryptoShuffle(
      ids.filter((r) => isAllowedPair(g, r, forbidden))
    );
    if (validReceivers.length === 0) return null;
    candidatesMap.set(g, validReceivers);
  }

  shuffledGivers.sort(
    (a, b) => candidatesMap.get(a).length - candidatesMap.get(b).length
  );

  const usedReceivers = new Set();
  const chosen = new Map(); // giverId -> receiverId

  function backtrack(index) {
    if (index === shuffledGivers.length) return true;
    const giver = shuffledGivers[index];
    const candidates = candidatesMap.get(giver);

    for (const receiver of candidates) {
      if (usedReceivers.has(receiver)) continue;
      if (avoidTwoCycles && chosen.get(receiver) === giver) continue;

      usedReceivers.add(receiver);
      chosen.set(giver, receiver);
      if (backtrack(index + 1)) return true;
      chosen.delete(giver);
      usedReceivers.delete(receiver);
    }
    return false;
  }

  if (!backtrack(0)) return null;
  return ids.map((giverId) => ({
    giverId,
    receiverId: chosen.get(giverId)
  }));
}

/**
 * Generates valid Secret Santa assignments for all participants.
 * Enforces >= 3 participants, bijection, no self-gifting, and exclusion constraints.
 *
 * @param {Array<{id: string}>} participants
 * @param {Array<{aId: string, bId: string}>} exclusions
 * @returns {{ ok: true, pairs: Array<{giverId: string, receiverId: string}> } | { ok: false, error: string }}
 */
function createSecretSantaAssignments(participants, exclusions = []) {
  if (!Array.isArray(participants) || participants.length < 3) {
    return {
      ok: false,
      error: 'Для Тайного Санты нужно минимум 3 участника (иначе пара очевидна сразу).'
    };
  }

  const ids = participants.map((p) => p.id);
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length) {
    return { ok: false, error: 'Обнаружены дублирующиеся ID участников.' };
  }

  const forbidden = buildForbiddenSet(exclusions);

  // 1. Prefer a single Hamiltonian cycle (zero 2-person mutual loops, max mystery)
  let pairs = trySingleCycle(ids, forbidden, 600);

  // 2. Fallback: backtracking without 2-cycles
  if (!pairs) {
    pairs = solveByBacktracking(ids, forbidden, true);
  }

  // 3. Final fallback: backtracking allowing 2-cycles if exclusions force them
  if (!pairs) {
    pairs = solveByBacktracking(ids, forbidden, false);
  }

  if (!pairs) {
    return {
      ok: false,
      error:
        'Невозможно распределить подарки с текущими исключениями — попробуйте убрать одно из ограничений.'
    };
  }

  const check = verifyAssignments(participants, pairs, exclusions);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  return { ok: true, pairs };
}

/**
 * Verifies all mathematical invariants of a Secret Santa draw.
 * @param {Array<{id: string}>} participants
 * @param {Array<{giverId: string, receiverId: string}>} pairs
 * @param {Array<{aId: string, bId: string}>} exclusions
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
function verifyAssignments(participants, pairs, exclusions = []) {
  const ids = new Set(participants.map((p) => p.id));
  if (pairs.length !== ids.size) {
    return { ok: false, error: 'Количество пар не совпадает с числом участников.' };
  }

  const givers = new Set();
  const receivers = new Set();
  const forbidden = buildForbiddenSet(exclusions);

  for (const { giverId, receiverId } of pairs) {
    if (!ids.has(giverId) || !ids.has(receiverId)) {
      return { ok: false, error: 'Обнаружен несуществующий участник в парах.' };
    }
    if (!isAllowedPair(giverId, receiverId, forbidden)) {
      return { ok: false, error: 'Нарушено правило самодарения или исключения.' };
    }
    givers.add(giverId);
    receivers.add(receiverId);
  }

  if (givers.size !== ids.size || receivers.size !== ids.size) {
    return { ok: false, error: 'Каждый участник должен дарить и получать ровно 1 подарок.' };
  }

  return { ok: true };
}

module.exports = {
  createSecretSantaAssignments,
  verifyAssignments
};
