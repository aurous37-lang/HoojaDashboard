/**
 * Resilient Browser JSON-RPC Client for Robinhood Chain (4663)
 * - Concurrency semaphore & polite throttling for public RPCs
 * - Automatic exponential backoff on HTTP 429 / rate-limit errors
 * - Adaptive eth_getLogs chunk splitting when an RPC enforces block-span or 10K log caps
 * - Automatic detection of optional local /api/local-rpc proxy when self-hosted
 */

export class RpcClient {
  constructor(url, options = {}) {
    this.url = url;
    this.isLocal = Boolean(options.isLocal);
    this.historyLogsUrl = options.historyLogsUrl || null;
    this.historyMaxLogSpan = options.historyMaxLogSpan ?? 9_500_000;
    this.maxConcurrency = options.concurrency ?? (this.isLocal ? 8 : 4);
    this.maxLogSpan = options.maxLogSpan ?? (this.isLocal ? 60_000 : 9_500_000);
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this._inFlight = 0;
    this._queue = [];
    this._reqId = 1;
    this.stats = { calls: 0, retries: 0 };
  }

  _acquire() {
    if (this._inFlight < this.maxConcurrency) {
      this._inFlight++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this._queue.push(resolve));
  }

  _release() {
    this._inFlight--;
    const next = this._queue.shift();
    if (next) {
      this._inFlight++;
      next();
    }
  }

  async call(method, params = [], signal = null, targetUrlOverride = null) {
    await this._acquire();
    try {
      const endpoint = targetUrlOverride || this.url;
      let lastErr;
      for (let attempt = 0; attempt < 6; attempt++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        this.stats.calls++;
        const id = this._reqId++;
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
          const onAbort = () => ctrl.abort();
          if (signal) signal.addEventListener("abort", onAbort, { once: true });

          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
            signal: ctrl.signal,
          });
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);

          if (res.status === 429 || res.status === 503 || res.status === 502) {
            this.stats.retries++;
            await sleep(500 * Math.pow(1.6, attempt));
            continue;
          }
          if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
          const json = await res.json();
          if (json.error) {
            const msg = String(json.error.message || json.error);
            if (/too many|429|rate|limit exceeded|try again/i.test(msg) && !/exceeds limit of|narrow the block range|ranges over/i.test(msg)) {
              this.stats.retries++;
              await sleep(600 * (attempt + 1));
              continue;
            }
            const err = new Error(msg);
            err.rpcCode = json.error.code;
            throw err;
          }
          return json.result;
        } catch (err) {
          if (err.name === "AbortError" && signal?.aborted) throw err;
          lastErr = err;
          // Don't retry deterministic range/revert errors here
          if (/narrow the block range|exceeds limit|ranges over|execution reverted|historical state/i.test(err.message || "")) {
            throw err;
          }
          this.stats.retries++;
          await sleep(450 * (attempt + 1));
        }
      }
      throw lastErr || new Error(`RPC ${method} failed`);
    } finally {
      this._release();
    }
  }

  async ethCall(to, data, blockTag = "latest", signal = null) {
    return this.call("eth_call", [{ to, data }, blockTag], signal);
  }

  /**
   * Adaptive chunked eth_getLogs that handles both max block spans and >10,000 log caps gracefully.
   */
  async getLogsRange(filter, fromBlock, toBlock, onProgress = null, signal = null) {
    if (fromBlock > toBlock) return [];
    const totalBlocks = toBlock - fromBlock + 1;
    // Hybrid Turbo Mode: local Nitro PebbleDB is ~20ms on live calls, receipts, and recent <=60K log ranges,
    // while wide multi-million-block cold genesis log scans run 50x faster (~0.2s) against indexed history RPC.
    const useHistoryIndex = Boolean(this.isLocal && this.historyLogsUrl && totalBlocks > 15_000);
    const targetUrl = useHistoryIndex ? this.historyLogsUrl : null;
    const baseMaxSpan = useHistoryIndex ? this.historyMaxLogSpan : this.maxLogSpan;

    const results = [];
    let cur = fromBlock;
    let span = Math.min(baseMaxSpan, totalBlocks);

    while (cur <= toBlock) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const hi = Math.min(toBlock, cur + span - 1);
      try {
        const chunk = await this.call(
          "eth_getLogs",
          [
            {
              ...filter,
              fromBlock: "0x" + cur.toString(16),
              toBlock: "0x" + hi.toString(16),
            },
          ],
          signal,
          targetUrl
        );
        results.push(...chunk);
        cur = hi + 1;
        if (onProgress) onProgress(cur - fromBlock, totalBlocks);
        if (span < baseMaxSpan && chunk.length < 2500) {
          span = Math.min(baseMaxSpan, Math.floor(span * 2));
        }
      } catch (err) {
        if (err.name === "AbortError") throw err;
        const msg = err.message || "";
        if (/exceeds limit|narrow the block range|ranges over|timed out|timeout|too large/i.test(msg) && span > 50) {
          span = Math.max(50, Math.floor(span / 3));
          continue;
        }
        throw err;
      }
    }
    return results;
  }
}

export async function detectLocalProxy() {
  try {
    if (location.protocol === "file:") return { available: false };
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1600);
    const r = await fetch("/api/health", { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return { available: false };
    const j = await r.json();
    return {
      available: Boolean(j.ok),
      localRpc: Boolean(j.localRpc),
      chainId: j.chainId || null,
      launchWallet: j.launchWallet || null,
      partnerWallet: j.partnerWallet || null,
      partnerLabel: j.partnerLabel || "Partner Maker",
      proxyUrl: `${location.origin}/api/local-rpc`,
      publicProxyUrl: `${location.origin}/api/public-rpc`,
    };
  } catch {
    return { available: false };
  }
}

export function padAddress(addr) {
  return "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export function padUint(n) {
  return BigInt(n).toString(16).padStart(64, "0");
}

export function padSignedInt(n) {
  const b = BigInt(n);
  const v = b < 0n ? (1n << 256n) + b : b;
  return v.toString(16).padStart(64, "0");
}

/**
 * Encode Multicall3.aggregate3((address target, bool allowFailure, bytes callData)[])
 */
export function encodeAggregate3(calls) {
  const n = calls.length;
  const headOffsets = [];
  const tupleBodies = [];
  let currentOffset = n * 32;
  for (const c of calls) {
    headOffsets.push(padUint(currentOffset));
    const rawHex = String(c.callData || "0x").replace(/^0x/i, "");
    const byteLen = rawHex.length / 2;
    const paddedHex = rawHex.padEnd(Math.ceil(rawHex.length / 64) * 64, "0");
    const targetWord = c.target.toLowerCase().replace(/^0x/, "").padStart(64, "0");
    const allowWord = padUint(c.allowFailure === false ? 0 : 1);
    const body = targetWord + allowWord + padUint(96) + padUint(byteLen) + paddedHex;
    tupleBodies.push(body);
    currentOffset += body.length / 2;
  }
  return "0x82ad56cb" + padUint(32) + padUint(n) + headOffsets.join("") + tupleBodies.join("");
}

/**
 * Decode Multicall3.aggregate3 return bytes into [{ success, returnData }]
 */
export function decodeAggregate3(hex) {
  if (!hex || hex === "0x" || hex.length < 130) return [];
  const arrOffsetWords = Number(readWordBigInt(hex, 0) / 32n);
  const len = Number(readWordBigInt(hex, arrOffsetWords));
  const elemBaseWord = arrOffsetWords + 1;
  const out = [];
  for (let i = 0; i < len; i++) {
    const tupleRelBytes = Number(readWordBigInt(hex, elemBaseWord + i));
    const tupleWord = elemBaseWord + tupleRelBytes / 32;
    const success = readWordBigInt(hex, tupleWord) !== 0n;
    const bytesRelOffset = Number(readWordBigInt(hex, tupleWord + 1));
    const bytesLenWord = tupleWord + bytesRelOffset / 32;
    const byteLen = Number(readWordBigInt(hex, bytesLenWord));
    const dataStartChar = 2 + (bytesLenWord + 1) * 64;
    const returnData = "0x" + hex.slice(dataStartChar, dataStartChar + byteLen * 2);
    out.push({ success, returnData });
  }
  return out;
}

export function readWordBigInt(hex, wordIndex) {
  if (!hex || hex === "0x") return 0n;
  const start = 2 + wordIndex * 64;
  const slice = hex.slice(start, start + 64);
  if (slice.length < 64) return 0n;
  return BigInt("0x" + slice);
}

export function readWordSigned(hex, wordIndex) {
  const v = readWordBigInt(hex, wordIndex);
  return v >= 1n << 255n ? v - (1n << 256n) : v;
}

export function readWordAddress(hex, wordIndex) {
  return "0x" + readWordBigInt(hex, wordIndex).toString(16).padStart(40, "0");
}

export function sqrtPriceToFloat(sqrtPriceX96, dec0, dec1) {
  const sq = Number(sqrtPriceX96) / 2 ** 96;
  return sq * sq * 10 ** (dec0 - dec1);
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
