/**
 * Simple in-memory fixed-window rate limiter to protect PIN endpoints against brute-force.
 */
class RateLimiter {
  /**
   * @param {number} maxAttempts
   * @param {number} windowMs
   */
  constructor(maxAttempts = 8, windowMs = 5 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  /**
   * Checks if a key is currently blocked without incrementing.
   * @param {string} key
   * @returns {{ blocked: boolean, retryAfterSec: number }}
   */
  check(key) {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket) return { blocked: false, retryAfterSec: 0 };

    if (now > bucket.resetAt) {
      this.buckets.delete(key);
      return { blocked: false, retryAfterSec: 0 };
    }

    if (bucket.count >= this.maxAttempts) {
      return {
        blocked: true,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
      };
    }

    return { blocked: false, retryAfterSec: 0 };
  }

  /**
   * Records a failed attempt for a key.
   * @param {string} key
   */
  recordFailure(key) {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    bucket.count += 1;
  }

  /**
   * Clears attempts on successful authentication.
   * @param {string} key
   */
  reset(key) {
    this.buckets.delete(key);
  }
}

module.exports = { RateLimiter };
