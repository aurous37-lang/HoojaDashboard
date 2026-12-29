/**
 * Hooja Ecosystem On-Chain Scanner & Penny-Accurate P&L Engine
 *
 * Capabilities:
 *  - Live Market Snapshot (ETH, GLD, $HOOJA spot price, FDV, Circulating MCap, Burned supply, GLD/HOOJA LP depth, Anvil Vault Buy/Sell quotes)
 *  - Multi-wallet support (1 or more comma-separated Robinhood Chain wallets)
 *  - Block-cursor localStorage caching for <1s incremental refreshes
 *  - Zero-archive historical USD pricing via Uniswap V3 Swap logs (WETH/USDG, WETH/GLD, USDG/GLD, GLD/HOOJA)
 *  - Full classification of:
 *      * DEX Buys & Sells (direct USDG, WETH, ETH, GLD, aggregators, ERC-4337 EntryPoint bundles)
 *      * Anvil Soft-Staking Activations & Upgrades (burned HOOJA + ETH fees)
 *      * Anvil Soft-Staking Reward Claims (historical USD at claim + current USD value)
 *      * Live per-NFT Soft-Staking tier, weight, and unclaimed pending rewards
 *      * Hooja ERC-721 NFT Mints, OpenSea/Seaport Buys & Sells, Anvil Vault Buys & Sells, Transfers
 *      * Optional manual cost-basis override per NFT (stored in localStorage)
 *  - Airtight Combined Ecosystem P&L (zero double-counting!)
 */

import {
  CONTRACTS,
  GENESIS_BLOCKS,
  TOPICS,
  SELECTORS,
  STAKING_TIERS,
  STORAGE_KEYS,
  IPFS_META_CID,
  IPFS_GATEWAYS,
  BUNDLED_HOOJAS,
} from "./config.js";
import {
  padAddress,
  padUint,
  readWordBigInt,
  readWordSigned,
  readWordAddress,
  sqrtPriceToFloat,
} from "./rpc.js";

const USDG_GLD_SET = new Set(CONTRACTS.USDG_GLD_POOLS);
const WETH_GLD_SET = new Set(CONTRACTS.WETH_GLD_POOLS);

export function normalizeWallets(raw) {
  const parts = String(raw || "")
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (/^[0-9a-f]{40}$/.test(s) ? "0x" + s : s))
    .filter((s) => /^0x[0-9a-f]{40}$/.test(s));
  return [...new Set(parts)];
}

/**
 * Fetch live market data (prices, supply, burned, LP depth, Anvil Vault quotes)
 */
export async function fetchLiveMarket(rpc, signal = null) {
  const [
    bnHex,
    slotWethUsdg,
    slotWethGld,
    slotGldHooja,
    supplyHex,
    deadHex,
    lpGldHex,
    lpHoojaHex,
    anvilSellHex,
    anvilRandHex,
    stakingBalHex,
  ] = await Promise.all([
    rpc.call("eth_blockNumber", [], signal),
    rpc.ethCall(CONTRACTS.POOL_WETH_USDG, "0x" + SELECTORS.slot0, "latest", signal),
    rpc.ethCall(CONTRACTS.POOL_WETH_GLD, "0x" + SELECTORS.slot0, "latest", signal),
    rpc.ethCall(CONTRACTS.POOL_GLD_HOOJA, "0x" + SELECTORS.slot0, "latest", signal),
    rpc.ethCall(CONTRACTS.HOOJA_V2, "0x" + SELECTORS.totalSupply, "latest", signal),
    rpc.ethCall(CONTRACTS.HOOJA_V2, "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.DEAD).slice(2), "latest", signal),
    rpc.ethCall(CONTRACTS.GLD, "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.POOL_GLD_HOOJA).slice(2), "latest", signal),
    rpc.ethCall(CONTRACTS.HOOJA_V2, "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.POOL_GLD_HOOJA).slice(2), "latest", signal),
    rpc.ethCall(CONTRACTS.ANVIL_MARKET, "0x" + SELECTORS.quoteSellNFT, "latest", signal),
    rpc.ethCall(CONTRACTS.ANVIL_MARKET, "0x" + SELECTORS.quoteRandomBuy, "latest", signal),
    rpc.ethCall(CONTRACTS.HOOJA_V2, "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.ANVIL_STAKING).slice(2), "latest", signal),
  ]);

  const headBlock = parseInt(bnHex, 16);
  const ethUsd = sqrtPriceToFloat(readWordBigInt(slotWethUsdg, 0), 18, 6);
  const gldPerEth = sqrtPriceToFloat(readWordBigInt(slotWethGld, 0), 18, 18);
  const hoojaPerGld = sqrtPriceToFloat(readWordBigInt(slotGldHooja, 0), 18, 18);
  const gldUsd = ethUsd / gldPerEth;
  const hoojaUsd = gldUsd / hoojaPerGld;

  const totalSupply = Number(BigInt(supplyHex)) / 1e18;
  const deadSupply = Number(BigInt(deadHex)) / 1e18;
  // Also note: 95% of staking fees are burned directly to 0x0 (reducing totalSupply via ERC20._burn)
  const initialSupply = 2_000_000_000;
  const directBurned = Math.max(0, initialSupply - totalSupply);
  const totalBurned = deadSupply + directBurned;
  const circulatingSupply = Math.max(0, totalSupply - deadSupply);

  const lpGld = Number(BigInt(lpGldHex)) / 1e18;
  const lpHooja = Number(BigInt(lpHoojaHex)) / 1e18;
  const lpDepthUsd = lpGld * gldUsd + lpHooja * hoojaUsd;

  const anvilSellHooja = Number(readWordBigInt(anvilSellHex, 0)) / 1e18;
  const anvilBaseHooja = Number(readWordBigInt(anvilSellHex, 1)) / 1e18;
  const anvilBuyRandomHooja = Number(readWordBigInt(anvilRandHex, 0)) / 1e18;
  const anvilVaultCount = Number(readWordBigInt(anvilRandHex, 4));
  const stakingPoolHooja = Number(BigInt(stakingBalHex)) / 1e18;

  return {
    headBlock,
    timestamp: Date.now(),
    ethUsd,
    gldUsd,
    hoojaUsd,
    hoojaPerGld,
    totalSupply,
    deadSupply,
    directBurned,
    totalBurned,
    circulatingSupply,
    fdvUsd: totalSupply * hoojaUsd,
    circulatingMcapUsd: circulatingSupply * hoojaUsd,
    lpGld,
    lpHooja,
    lpDepthUsd,
    anvilSellHooja,
    anvilSellUsd: anvilSellHooja * hoojaUsd,
    anvilBaseHooja,
    anvilBuyRandomHooja,
    anvilBuyRandomUsd: anvilBuyRandomHooja * hoojaUsd,
    anvilVaultCount,
    stakingPoolHooja,
    stakingPoolUsd: stakingPoolHooja * hoojaUsd,
  };
}

/**
 * Optional OpenSea v2 collection stats (uses user-supplied API key via local proxy or direct fetch)
 */
export async function fetchOpenSeaStats(apiKey, hasLocalProxy = false) {
  if (!apiKey) return null;
  try {
    const url = hasLocalProxy
      ? "/api/opensea-stats"
      : "https://api.opensea.io/api/v2/collections/hooja/stats";
    const r = await fetch(url, {
      headers: { Accept: "application/json", "X-API-KEY": apiKey },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const total = j.total || {};
    return {
      floorEth: typeof total.floor_price === "number" ? total.floor_price : null,
      floorSymbol: total.floor_price_symbol || "ETH",
      volume: total.volume || null,
      sales: total.sales || null,
      numOwners: total.num_owners || null,
      marketCap: total.market_cap || null,
    };
  } catch {
    return null;
  }
}

/**
 * Load static 3,333-Hooja rarity catalog (zero API keys!)
 */
let _rarityPromise = null;
export function loadRarityCatalog() {
  if (!_rarityPromise) {
    _rarityPromise = fetch("./data/hooja-rarity.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return _rarityPromise;
}

export function getTokenRarity(catalog, tokenId) {
  if (!catalog || !catalog.tokens) return null;
  const row = catalog.tokens[String(tokenId)];
  if (!row) return null;
  const [tierIdx, osRank, background, hood, quiver, arrows, eyes, oneOfOne, thematicMatch] = row;
  const tier = catalog.tiers[tierIdx] || "Common";
  const traits = [];
  const pairs = [
    ["background", "Background", background],
    ["hood", "Hood", hood],
    ["quiver", "Quiver", quiver],
    ["arrows", "Arrows", arrows],
    ["eyes", "Eyes", eyes],
  ];
  if (oneOfOne) pairs.push(["one_of_one", "1 of 1", oneOfOne]);
  for (const [cat, label, val] of pairs) {
    if (!val) continue;
    const meta = catalog.traitMap?.[`${cat}|${val}`] || null;
    const supply = meta?.supply ?? null;
    const pct = supply ? (supply / (catalog.collectionSize || 3333)) * 100 : null;
    traits.push({
      category: cat,
      label,
      value: val,
      supply,
      pct,
      tier: meta?.tier || "Common",
      hex: meta?.hex || null,
    });
  }
  return {
    tokenId: Number(tokenId),
    tier,
    osRank: osRank || null,
    percentile: osRank ? (osRank / (catalog.collectionSize || 3333)) * 100 : null,
    oneOfOne: oneOfOne || null,
    thematicMatch: thematicMatch || null,
    traits,
  };
}

export function getHoojaImageCandidates(tokenId) {
  const id = Number(tokenId);
  const list = [];
  if (BUNDLED_HOOJAS.has(id)) {
    list.push(`./assets/hoojas/hooja-${id}.webp`);
  }
  // IPFS metadata resolution happens lazily if not bundled; also include direct layered fallback info
  return list;
}

const _ipfsImgCache = new Map();
export async function resolveHoojaImageUrl(tokenId) {
  const id = Number(tokenId);
  if (BUNDLED_HOOJAS.has(id)) return `./assets/hoojas/hooja-${id}.webp`;
  if (_ipfsImgCache.has(id)) return _ipfsImgCache.get(id);
  for (const gw of IPFS_GATEWAYS) {
    try {
      const r = await fetch(`${gw}${IPFS_META_CID}/${id}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const meta = await r.json();
      const raw = String(meta.image || "").replace(/^ipfs:\/\//, "");
      if (raw) {
        const url = `${gw}${raw}`;
        _ipfsImgCache.set(id, url);
        return url;
      }
    } catch {
      // try next clean gateway
    }
  }
  return `./assets/hoojas/hooja-1118.webp`;
}

/**
 * Historical V3 pool price lookup via nearest Swap event (zero archive state needed!)
 */
class HistoricalPricer {
  constructor(rpc, liveMarket) {
    this.rpc = rpc;
    this.live = liveMarket;
    this.cache = new Map();
    this.poolTokens = new Map();
  }

  async getPoolPriceNear(pool, bnum, dec0, dec1, signal = null) {
    const bucket = Math.round(bnum / 8000) * 8000;
    const key = `${pool}:${bucket}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const windows = [250, 1200, 4500, 16000, 60000];
    for (const w of windows) {
      try {
        const logUrl = w >= 4500 && this.rpc.isLocal && this.rpc.historyLogsUrl ? this.rpc.historyLogsUrl : null;
        const logs = await this.rpc.call(
          "eth_getLogs",
          [
            {
              fromBlock: "0x" + Math.max(0, bnum - w).toString(16),
              toBlock: "0x" + (bnum + w).toString(16),
              address: pool,
              topics: [TOPICS.SWAP_V3],
            },
          ],
          signal,
          logUrl
        );
        if (logs && logs.length) {
          let best = logs[0];
          let bestDist = Math.abs(parseInt(logs[0].blockNumber, 16) - bnum);
          for (const l of logs) {
            const d = Math.abs(parseInt(l.blockNumber, 16) - bnum);
            if (d < bestDist) {
              best = l;
              bestDist = d;
            }
          }
          const sq = readWordBigInt(best.data, 2);
          const p = sqrtPriceToFloat(sq, dec0, dec1);
          this.cache.set(key, p);
          return p;
        }
      } catch (err) {
        if (err.name === "AbortError") throw err;
        if (/exceeds limit/i.test(err.message || "")) {
          const half = Math.max(40, Math.floor(w / 4));
          try {
            const logs = await this.rpc.call(
              "eth_getLogs",
              [
                {
                  fromBlock: "0x" + Math.max(0, bnum - half).toString(16),
                  toBlock: "0x" + (bnum + half).toString(16),
                  address: pool,
                  topics: [TOPICS.SWAP_V3],
                },
              ],
              signal
            );
            if (logs && logs.length) {
              const sq = readWordBigInt(logs[0].data, 2);
              const p = sqrtPriceToFloat(sq, dec0, dec1);
              this.cache.set(key, p);
              return p;
            }
          } catch {
            // continue
          }
        }
      }
    }
    return null;
  }

  async getHistoricalPrices(bnum, signal = null) {
    const [ethUsd, gldPerEth] = await Promise.all([
      this.getPoolPriceNear(CONTRACTS.POOL_WETH_USDG, bnum, 18, 6, signal),
      this.getPoolPriceNear(CONTRACTS.POOL_WETH_GLD, bnum, 18, 18, signal),
    ]);
    const finalEth = ethUsd || this.live.ethUsd;
    const finalGldPerEth = gldPerEth || this.live.ethUsd / this.live.gldUsd;
    return { ethUsd: finalEth, gldUsd: finalEth / finalGldPerEth };
  }

  async getHistoricalHoojaUsd(bnum, signal = null) {
    const [{ gldUsd }, hoojaPerGld] = await Promise.all([
      this.getHistoricalPrices(bnum, signal),
      this.getPoolPriceNear(CONTRACTS.POOL_GLD_HOOJA, bnum, 18, 18, signal),
    ]);
    return gldUsd / (hoojaPerGld || this.live.hoojaPerGld);
  }

  async identifyPool(poolAddr, signal = null) {
    const lower = poolAddr.toLowerCase();
    if (lower === CONTRACTS.POOL_GLD_HOOJA) return { t0: CONTRACTS.GLD, d0: 18, t1: CONTRACTS.HOOJA_V2, d1: 18 };
    if (lower === CONTRACTS.POOL_WETH_USDG) return { t0: CONTRACTS.WETH, d0: 18, t1: CONTRACTS.USDG, d1: 6 };
    if (USDG_GLD_SET.has(lower)) return { t0: CONTRACTS.USDG, d0: 6, t1: CONTRACTS.GLD, d1: 18 };
    if (WETH_GLD_SET.has(lower)) return { t0: CONTRACTS.WETH, d0: 18, t1: CONTRACTS.GLD, d1: 18 };
    if (this.poolTokens.has(lower)) return this.poolTokens.get(lower);
    try {
      const [r0, r1] = await Promise.all([
        this.rpc.ethCall(lower, "0x" + SELECTORS.token0, "latest", signal),
        this.rpc.ethCall(lower, "0x" + SELECTORS.token1, "latest", signal),
      ]);
      const t0 = readWordAddress(r0, 0);
      const t1 = readWordAddress(r1, 0);
      const d0 = t0 === CONTRACTS.USDG ? 6 : 18;
      const d1 = t1 === CONTRACTS.USDG ? 6 : 18;
      const info = { t0, d0, t1, d1 };
      this.poolTokens.set(lower, info);
      return info;
    } catch {
      this.poolTokens.set(lower, null);
      return null;
    }
  }
}

function loadWalletCache(wallet) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CACHE_PREFIX + wallet);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.version === 2 && Array.isArray(parsed.events)) return parsed;
  } catch {}
  return null;
}

function saveWalletCache(wallet, data) {
  try {
    localStorage.setItem(STORAGE_KEYS.CACHE_PREFIX + wallet, JSON.stringify({ version: 2, ...data }));
  } catch {
    // ignore quota errors
  }
}

export function clearWalletCaches() {
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_KEYS.CACHE_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {}
}

/**
 * Scan one or multiple wallets and compute full Ecosystem Portfolio + P&L
 */
export async function scanPortfolio({
  wallets,
  rpc,
  liveMarket,
  rarityCatalog,
  nftOverrides = {},
  forceFullRescan = false,
  onProgress = () => {},
  signal = null,
}) {
  const walletSet = new Set(wallets.map((w) => w.toLowerCase()));
  const pricer = new HistoricalPricer(rpc, liveMarket);
  const headBlock = liveMarket.headBlock;

  const allEvents = [];
  let totalLiveHoojaBal = 0;
  let totalLiveEthBal = 0;

  for (let wi = 0; wi < wallets.length; wi++) {
    const wallet = wallets[wi].toLowerCase();
    const wPad = padAddress(wallet);
    const labelPrefix = wallets.length > 1 ? `[Wallet ${wi + 1}/${wallets.length}] ` : "";

    onProgress(5 + Math.round((wi / wallets.length) * 10), `${labelPrefix}Reading live balances...`);
    const [balHex, ethBalHex] = await Promise.all([
      rpc.ethCall(CONTRACTS.HOOJA_V2, "0x" + SELECTORS.balanceOf + wPad.slice(2), "latest", signal),
      rpc.call("eth_getBalance", [wallet, "latest"], signal),
    ]);
    totalLiveHoojaBal += Number(BigInt(balHex)) / 1e18;
    totalLiveEthBal += Number(BigInt(ethBalHex)) / 1e18;

    const cached = forceFullRescan ? null : loadWalletCache(wallet);
    const existingEvents = cached ? cached.events : [];
    const seenHashes = new Set(existingEvents.map((e) => e.txHash));
    const fromBlock = cached && cached.lastBlock ? Math.max(GENESIS_BLOCKS.HOOJA_NFT, cached.lastBlock + 1) : GENESIS_BLOCKS.HOOJA_NFT;

    onProgress(
      15 + Math.round((wi / wallets.length) * 25),
      `${labelPrefix}${cached ? `Incremental sync from block ${fromBlock.toLocaleString()}...` : "Scanning on-chain $HOOJA, NFT & Anvil logs..."}`
    );

    let newEvents = [];
    if (fromBlock <= headBlock) {
      const [v2In, v2Out, nftIn, nftOut, stk2] = await Promise.all([
        rpc.getLogsRange({ address: CONTRACTS.HOOJA_V2, topics: [TOPICS.TRANSFER, null, wPad] }, Math.max(fromBlock, GENESIS_BLOCKS.HOOJA_V2), headBlock, null, signal),
        rpc.getLogsRange({ address: CONTRACTS.HOOJA_V2, topics: [TOPICS.TRANSFER, wPad, null] }, Math.max(fromBlock, GENESIS_BLOCKS.HOOJA_V2), headBlock, null, signal),
        rpc.getLogsRange({ address: CONTRACTS.HOOJA_NFT, topics: [TOPICS.TRANSFER, null, wPad] }, fromBlock, headBlock, null, signal),
        rpc.getLogsRange({ address: CONTRACTS.HOOJA_NFT, topics: [TOPICS.TRANSFER, wPad, null] }, fromBlock, headBlock, null, signal),
        rpc.getLogsRange({ address: CONTRACTS.ANVIL_STAKING, topics: [null, null, wPad] }, fromBlock, headBlock, null, signal),
      ]);

      const txBlockMap = new Map();
      for (const l of [...v2In, ...v2Out, ...nftIn, ...nftOut, ...stk2]) {
        const h = l.transactionHash.toLowerCase();
        if (seenHashes.has(h)) continue;
        const b = parseInt(l.blockNumber, 16);
        if (!txBlockMap.has(h) || b < txBlockMap.get(h)) txBlockMap.set(h, b);
      }

      const txEntries = [...txBlockMap.entries()].sort((a, b) => a[1] - b[1]);
      const totalNew = txEntries.length;

      // Decode transactions in controlled parallel batches
      const batchSize = rpc.isLocal ? 6 : 3;
      for (let i = 0; i < totalNew; i += batchSize) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const slice = txEntries.slice(i, i + batchSize);
        const pct = 35 + Math.round(((wi + (i / Math.max(1, totalNew))) / wallets.length) * 45);
        onProgress(pct, `${labelPrefix}Decoding transaction ${Math.min(i + batchSize, totalNew)} / ${totalNew}...`);

        const decoded = await Promise.all(
          slice.map(([hash, bnum]) => decodeTransaction(hash, bnum, wallet, rpc, pricer, signal))
        );
        for (const ev of decoded) {
          if (ev) newEvents.push(ev);
        }
      }
    }

    const merged = [...existingEvents, ...newEvents].sort((a, b) => a.blockNumber - b.blockNumber || a.timestamp - b.timestamp);
    saveWalletCache(wallet, { lastBlock: headBlock, events: merged });
    allEvents.push(...merged);
  }

  // Sort merged multi-wallet events chronologically
  allEvents.sort((a, b) => a.blockNumber - b.blockNumber || a.timestamp - b.timestamp);

  // Build NFT inventory & live soft-staking state
  onProgress(84, "Querying Anvil Soft-Staking vault status & pending rewards...");
  const nftMap = new Map(); // tokenId -> record
  const soldNfts = [];

  for (const ev of allEvents) {
    if (ev.nftTransfers && ev.nftTransfers.length) {
      for (const nt of ev.nftTransfers) {
        const tid = nt.tokenId;
        if (nt.dir === "IN") {
          // Determine per-NFT cost (split equally if batch mint/buy)
          const inCount = ev.nftTransfers.filter((x) => x.dir === "IN").length || 1;
          const perCost = ev.usdValue / inCount;
          nftMap.set(tid, {
            tokenId: tid,
            ownerWallet: ev.wallet,
            acquiredAt: ev.timestamp,
            acquiredBlock: ev.blockNumber,
            acquiredTx: ev.txHash,
            acquiredSource: ev.nftSource || ev.category,
            acquiredCostUsd: perCost,
            acquiredCostNote: ev.priceNote || "",
            acquiredHoojaSpent: ev.category === "ANVIL_NFT_BUY" ? ev.hoojaOut / inCount : 0,
            staked: false,
            tierId: null,
            tierName: null,
            weight: 0,
            pendingHooja: 0,
            claimedHoojaTotal: 0,
            activationCostHooja: 0,
          });
        } else if (nt.dir === "OUT") {
          const prev = nftMap.get(tid);
          const outCount = ev.nftTransfers.filter((x) => x.dir === "OUT").length || 1;
          const proceedsUsd = ev.usdValue / outCount;
          // If transferred to another wallet in the user's own multi-wallet list, don't count as sold
          if (nt.counterparty && walletSet.has(nt.counterparty.toLowerCase())) {
            continue;
          }
          soldNfts.push({
            tokenId: tid,
            wallet: ev.wallet,
            acquiredCostUsd: prev ? prev.acquiredCostUsd : 0,
            soldAt: ev.timestamp,
            soldTx: ev.txHash,
            soldProceedsUsd: proceedsUsd,
            soldSource: ev.nftSource || ev.category,
            realizedPnlUsd: proceedsUsd - (prev ? prev.acquiredCostUsd : 0),
          });
          nftMap.delete(tid);
        }
      }
    }
  }

  // Verify live owner + query Anvil soft-staking activation & pending rewards for every held NFT!
  const heldNfts = [...nftMap.values()].sort((a, b) => a.tokenId - b.tokenId);
  let totalPendingHooja = 0;
  let totalStakedCount = 0;
  let totalStakedWeight = 0;

  if (heldNfts.length) {
    const batchSize = rpc.isLocal ? 8 : 4;
    for (let i = 0; i < heldNfts.length; i += batchSize) {
      const slice = heldNfts.slice(i, i + batchSize);
      await Promise.all(
        slice.map(async (nft) => {
          const padId = padUint(nft.tokenId);
          try {
            const [actHex, pendHex] = await Promise.all([
              rpc.ethCall(CONTRACTS.ANVIL_STAKING, "0x" + SELECTORS.activationOf + padId, "latest", signal),
              rpc.ethCall(CONTRACTS.ANVIL_STAKING, "0x" + SELECTORS.pendingRewards + padId, "latest", signal),
            ]);
            const active = readWordBigInt(actHex, 0) !== 0n;
            const owner = readWordAddress(actHex, 1);
            const tierId = Number(readWordBigInt(actHex, 2));
            if (active && walletSet.has(owner.toLowerCase())) {
              const tier = STAKING_TIERS[tierId] || STAKING_TIERS[0];
              nft.staked = true;
              nft.tierId = tierId;
              nft.tierName = tier.name;
              nft.weight = tier.weight;
              nft.tierColor = tier.color;
              totalStakedCount++;
              totalStakedWeight += tier.weight;

              // Parse dynamic pendingRewards(address[], uint256[])
              const off0 = Number(readWordBigInt(pendHex, 0) / 32n);
              const off1 = Number(readWordBigInt(pendHex, 1) / 32n);
              const len = Number(readWordBigInt(pendHex, off0));
              for (let j = 0; j < len && j < 16; j++) {
                if (readWordAddress(pendHex, off0 + 1 + j) === CONTRACTS.HOOJA_V2) {
                  nft.pendingHooja = Number(readWordBigInt(pendHex, off1 + 1 + j)) / 1e18;
                  break;
                }
              }
              totalPendingHooja += nft.pendingHooja;
            }
          } catch {
            // graceful fallback if staking call fails
          }
          nft.rarity = getTokenRarity(rarityCatalog, nft.tokenId);
        })
      );
    }
  }

  onProgress(96, "Computing verified Token, Staking, NFT & Combined P&L...");

  const summary = computeMetrics({
    events: allEvents,
    heldNfts,
    soldNfts,
    liveMarket,
    liveHoojaBalance: totalLiveHoojaBal,
    liveEthBalance: totalLiveEthBal,
    totalPendingHooja,
    totalStakedCount,
    totalStakedWeight,
    nftOverrides,
    walletSet,
  });

  onProgress(100, "Complete!");
  return {
    wallets,
    liveMarket,
    events: allEvents,
    heldNfts,
    soldNfts,
    summary,
  };
}

/**
 * Decode a single transaction receipt + tx + block into a structured Ecosystem Event
 */
async function decodeTransaction(hash, bnum, wallet, rpc, pricer, signal) {
  const [tx, rcpt, blk] = await Promise.all([
    rpc.call("eth_getTransactionByHash", [hash], signal),
    rpc.call("eth_getTransactionReceipt", [hash], signal),
    rpc.call("eth_getBlockByNumber", ["0x" + bnum.toString(16), false], signal),
  ]);
  if (!tx || !rcpt || rcpt.status === "0x0") return null;

  const timestamp = blk ? parseInt(blk.timestamp, 16) : Math.floor(Date.now() / 1000);
  const toAddr = (tx.to || "").toLowerCase();
  const sel = (tx.input || "0x").slice(0, 10).toLowerCase();
  const txEth = Number(BigInt(tx.value || "0x0")) / 1e18;

  let hoojaIn = 0;
  let hoojaOut = 0;
  let hoojaFromStaking = 0;
  let hoojaToAnvil = 0;
  let hoojaFromAnvil = 0;
  let usdgIn = 0;
  let usdgOut = 0;
  let usdgGasOut = 0;
  let gldIn = 0;
  let gldOut = 0;
  let wethIn = 0;
  let wethOut = 0;
  const nftTransfers = [];
  const swaps = [];

  for (const lg of rcpt.logs || []) {
    const la = lg.address.toLowerCase();
    const t0 = (lg.topics?.[0] || "").toLowerCase();

    if (t0 === TOPICS.TRANSFER && lg.topics.length >= 3) {
      const frm = "0x" + lg.topics[1].slice(-40).toLowerCase();
      const dst = "0x" + lg.topics[2].slice(-40).toLowerCase();
      if (la === CONTRACTS.HOOJA_NFT && lg.topics.length === 4) {
        const tokenId = parseInt(lg.topics[3], 16);
        if (dst === wallet) nftTransfers.push({ tokenId, dir: "IN", counterparty: frm });
        else if (frm === wallet) nftTransfers.push({ tokenId, dir: "OUT", counterparty: dst });
      } else if (frm === wallet || dst === wallet) {
        const raw = lg.data && lg.data !== "0x" ? BigInt(lg.data) : 0n;
        if (la === CONTRACTS.HOOJA_V2) {
          const amt = Number(raw) / 1e18;
          if (dst === wallet) {
            hoojaIn += amt;
            if (frm === CONTRACTS.ANVIL_STAKING) hoojaFromStaking += amt;
            if (frm === CONTRACTS.ANVIL_MARKET) hoojaFromAnvil += amt;
          } else {
            hoojaOut += amt;
            if (dst === CONTRACTS.ANVIL_MARKET) hoojaToAnvil += amt;
          }
        } else if (la === CONTRACTS.USDG) {
          const amt = Number(raw) / 1e6;
          if (dst === wallet) {
            usdgIn += amt;
          } else {
            const isPaymaster = CONTRACTS.GAS_PAYMASTERS.some((p) => dst.startsWith(p)) && amt < 0.5;
            if (isPaymaster) usdgGasOut += amt;
            else usdgOut += amt;
          }
        } else if (la === CONTRACTS.GLD) {
          const amt = Number(raw) / 1e18;
          if (dst === wallet) gldIn += amt;
          else gldOut += amt;
        } else if (la === CONTRACTS.WETH) {
          const amt = Number(raw) / 1e18;
          if (dst === wallet) wethIn += amt;
          else wethOut += amt;
        }
      }
    } else if (t0 === TOPICS.SWAP_V3) {
      const a0 = readWordSigned(lg.data, 0);
      const a1 = readWordSigned(lg.data, 1);
      const sq = readWordBigInt(lg.data, 2);
      swaps.push({ pool: la, a0, a1, sq });
    }
  }

  // Classify event cleanly
  let category = "OTHER";
  let nftSource = null;
  let usdValue = 0;
  let ethFeeUsd = 0;
  let priceNote = "";

  const hasNftIn = nftTransfers.some((n) => n.dir === "IN");
  const hasNftOut = nftTransfers.some((n) => n.dir === "OUT");
  const isStakeAct = toAddr === CONTRACTS.ANVIL_STAKING && sel === "0x" + SELECTORS.activate;
  const isStakeClaim =
    hoojaFromStaking > 0 ||
    (toAddr === CONTRACTS.ANVIL_STAKING && (sel === "0x" + SELECTORS.claim || sel === "0x" + SELECTORS.claimMany));

  // Helper: extract exact USD from swaps inside this tx when USDG flow wasn't direct
  async function inferSwapUsd() {
    // 1. Look for direct GLD/HOOJA swap amount0 (= GLD amount)
    const gldHoojaSwap = swaps.find((s) => s.pool === CONTRACTS.POOL_GLD_HOOJA);
    let gldUsdInTx = null;
    let ethUsdInTx = null;

    for (const s of swaps) {
      const info = await pricer.identifyPool(s.pool, signal);
      if (!info) continue;
      if (info.t0 === CONTRACTS.USDG && info.t1 === CONTRACTS.GLD) {
        // price of token0(USDG) in token1(GLD) = GLD per USDG -> invert for USDG per GLD
        const gldPerUsdg = sqrtPriceToFloat(s.sq, 6, 18);
        if (gldPerUsdg > 0) gldUsdInTx = 1 / gldPerUsdg;
      } else if (info.t0 === CONTRACTS.GLD && info.t1 === CONTRACTS.USDG) {
        gldUsdInTx = sqrtPriceToFloat(s.sq, 18, 6);
      } else if (info.t0 === CONTRACTS.WETH && info.t1 === CONTRACTS.USDG) {
        ethUsdInTx = sqrtPriceToFloat(s.sq, 18, 6);
      }
    }

    if (gldHoojaSwap) {
      const gldAmt = Math.abs(Number(gldHoojaSwap.a0)) / 1e18;
      if (gldUsdInTx) {
        return { usd: gldAmt * gldUsdInTx, note: `${gldAmt.toFixed(4)} GLD @ $${gldUsdInTx.toFixed(2)}` };
      }
      const hist = await pricer.getHistoricalPrices(bnum, signal);
      return { usd: gldAmt * hist.gldUsd, note: `${gldAmt.toFixed(4)} GLD @ $${hist.gldUsd.toFixed(2)}` };
    }
    if (gldOut > 0 || gldIn > 0) {
      const amt = Math.max(gldOut, gldIn);
      const hist = await pricer.getHistoricalPrices(bnum, signal);
      return { usd: amt * hist.gldUsd, note: `${amt.toFixed(4)} GLD @ $${hist.gldUsd.toFixed(2)}` };
    }
    if (wethOut > 0 || wethIn > 0 || txEth > 0) {
      const amt = Math.max(wethOut, wethIn, txEth);
      const eUsd = ethUsdInTx || (await pricer.getHistoricalPrices(bnum, signal)).ethUsd;
      return { usd: amt * eUsd, note: `${amt.toFixed(5)} ETH @ $${eUsd.toFixed(2)}` };
    }
    // Fallback: historical HOOJA price
    const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
    const amt = Math.max(hoojaIn, hoojaOut);
    return { usd: amt * hUsd, note: `Est. @ $${hUsd.toFixed(6)}` };
  }

  if (hasNftIn && !hasNftOut) {
    if (hoojaToAnvil > 0 || toAddr === CONTRACTS.ANVIL_MARKET) {
      category = "ANVIL_NFT_BUY";
      nftSource = "Anvil Vault";
      const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
      const hist = await pricer.getHistoricalPrices(bnum, signal);
      usdValue = hoojaOut * hUsd + txEth * hist.ethUsd;
      priceNote = `${Math.round(hoojaOut).toLocaleString()} HOOJA`;
    } else {
      category = "NFT_BUY";
      const isMint = nftTransfers.some((n) => n.dir === "IN" && n.counterparty === CONTRACTS.ZERO);
      nftSource = isMint ? (txEth === 0 && usdgOut === 0 ? "Free Mint" : "SeaDrop Mint") : toAddr === CONTRACTS.SEAPORT_16 ? "OpenSea" : "Marketplace";
      if (usdgOut > 0) {
        usdValue = usdgOut;
        priceNote = `$${usdgOut.toFixed(2)} USDG`;
      } else if (txEth > 0 || wethOut > 0) {
        const ethSpent = txEth > 0 ? txEth : wethOut;
        const hist = await pricer.getHistoricalPrices(bnum, signal);
        usdValue = ethSpent * hist.ethUsd;
        priceNote = `${ethSpent.toFixed(4)} ETH @ $${hist.ethUsd.toFixed(0)}`;
      } else {
        usdValue = 0;
        priceNote = isMint ? "Free Mint ($0)" : "Transfer In ($0)";
      }
    }
  } else if (hasNftOut && !hasNftIn) {
    if (hoojaFromAnvil > 0 || toAddr === CONTRACTS.ANVIL_MARKET) {
      category = "ANVIL_NFT_SELL";
      nftSource = "Anvil Vault";
      const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
      usdValue = hoojaIn * hUsd;
      priceNote = `${Math.round(hoojaIn).toLocaleString()} HOOJA`;
    } else {
      category = "NFT_SELL";
      nftSource = toAddr === CONTRACTS.SEAPORT_16 ? "OpenSea" : "Transfer / Sale";
      if (usdgIn > 0) {
        usdValue = usdgIn;
        priceNote = `$${usdgIn.toFixed(2)} USDG`;
      } else if (wethIn > 0) {
        const hist = await pricer.getHistoricalPrices(bnum, signal);
        usdValue = wethIn * hist.ethUsd;
        priceNote = `${wethIn.toFixed(4)} WETH @ $${hist.ethUsd.toFixed(0)}`;
      } else {
        usdValue = 0;
        priceNote = "Transfer Out";
      }
    }
  } else if (isStakeAct) {
    category = "STAKE_ACTIVATE";
    const [hist, hUsd] = await Promise.all([
      pricer.getHistoricalPrices(bnum, signal),
      pricer.getHistoricalHoojaUsd(bnum, signal),
    ]);
    usdValue = hoojaOut * hUsd;
    ethFeeUsd = txEth * hist.ethUsd;
    priceNote = `${Math.round(hoojaOut).toLocaleString()} HOOJA burned + ${txEth.toFixed(4)} ETH`;
  } else if (isStakeClaim) {
    category = "STAKE_CLAIM";
    const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
    usdValue = hoojaFromStaking * hUsd;
    priceNote = `Anvil Soft-Staking @ $${hUsd.toFixed(6)}`;
  } else if (hoojaIn > 0 && hoojaOut === 0) {
    if (swaps.length > 0 || usdgOut > 0 || gldOut > 0 || wethOut > 0 || txEth > 0) {
      category = "TOKEN_BUY";
      if (usdgOut > 0) {
        usdValue = usdgOut;
        priceNote = `$${usdgOut.toFixed(2)} USDG`;
      } else {
        const res = await inferSwapUsd();
        usdValue = res.usd;
        priceNote = res.note;
      }
    } else {
      category = "TRANSFER_IN";
      const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
      usdValue = hoojaIn * hUsd;
      priceNote = "Inbound Transfer / Migration";
    }
  } else if (hoojaOut > 0 && hoojaIn === 0) {
    if (swaps.length > 0 || usdgIn > 0 || gldIn > 0 || wethIn > 0) {
      category = "TOKEN_SELL";
      if (usdgIn > 0) {
        usdValue = usdgIn;
        priceNote = `$${usdgIn.toFixed(2)} USDG`;
      } else {
        const res = await inferSwapUsd();
        usdValue = res.usd;
        priceNote = res.note;
      }
    } else {
      category = "TRANSFER_OUT";
      const hUsd = await pricer.getHistoricalHoojaUsd(bnum, signal);
      usdValue = hoojaOut * hUsd;
      priceNote = "Outbound Transfer";
    }
  } else {
    return null;
  }

  return {
    txHash: hash,
    wallet,
    blockNumber: bnum,
    timestamp,
    category,
    nftSource,
    hoojaIn,
    hoojaOut,
    hoojaFromStaking,
    usdgIn,
    usdgOut,
    usdgGasOut,
    txEth,
    usdValue,
    ethFeeUsd,
    priceNote,
    nftTransfers,
  };
}

/**
 * Pure deterministic P&L calculator — can be re-run instantly in <1ms when user switches NFT valuation mode or edits manual cost basis!
 */
export function computeMetrics({
  events,
  heldNfts,
  soldNfts,
  liveMarket,
  liveHoojaBalance,
  liveEthBalance,
  totalPendingHooja,
  totalStakedCount,
  totalStakedWeight,
  v3PrimarySummary = null,
  nftOverrides = {},
  nftValuationMode = "anvil_sell", // 'anvil_sell' | 'anvil_buy' | 'opensea_floor' | 'custom'
  customNftFloorUsd = null,
  openSeaStats = null,
}) {
  const livePrice = liveMarket.hoojaUsd;

  // Token trading & staking accumulators
  let boughtHooja = 0;
  let boughtUsd = 0;
  let buyCount = 0;
  let soldHooja = 0;
  let soldUsd = 0;
  let sellCount = 0;
  let claimedHooja = 0;
  let claimedHistUsd = 0;
  let claimCount = 0;
  let stakeBurnHooja = 0;
  let stakeBurnHistUsd = 0;
  let stakeEthFeeUsd = 0;
  let stakeActCount = 0;
  let transferInHooja = 0;
  let transferOutHooja = 0;
  let anvilNftBuyHooja = 0;
  let anvilNftSellHooja = 0;

  // Running weighted-average cost tracker for Realized vs Unrealized Token P&L
  let poolQty = 0;
  let poolCostUsd = 0;
  let tokenRealizedPnlUsd = 0;

  const timeline = [];
  const stakingTimeline = [];
  let cumInvested = 0;
  let cumProceeds = 0;
  let cumClaimedHooja = 0;

  for (const ev of events) {
    if (ev.category === "TOKEN_BUY") {
      boughtHooja += ev.hoojaIn;
      boughtUsd += ev.usdValue;
      buyCount++;
      poolQty += ev.hoojaIn;
      poolCostUsd += ev.usdValue;
      cumInvested += ev.usdValue;
    } else if (ev.category === "TOKEN_SELL") {
      soldHooja += ev.hoojaOut;
      soldUsd += ev.usdValue;
      sellCount++;
      const avgCost = poolQty > 0 ? poolCostUsd / poolQty : 0;
      const costOfSold = Math.min(poolCostUsd, ev.hoojaOut * avgCost);
      tokenRealizedPnlUsd += ev.usdValue - costOfSold;
      poolQty = Math.max(0, poolQty - ev.hoojaOut);
      poolCostUsd = Math.max(0, poolCostUsd - costOfSold);
      cumProceeds += ev.usdValue;
    } else if (ev.category === "STAKE_CLAIM") {
      const amt = ev.hoojaFromStaking || ev.hoojaIn;
      claimedHooja += amt;
      claimedHistUsd += ev.usdValue;
      claimCount++;
      // Claimed staking rewards add to token inventory at $0 incremental cash cost
      poolQty += amt;
      cumClaimedHooja += amt;
      stakingTimeline.push({
        timestamp: ev.timestamp,
        amount: amt,
        cumHooja: cumClaimedHooja,
        histUsd: ev.usdValue,
        txHash: ev.txHash,
      });
    } else if (ev.category === "STAKE_ACTIVATE") {
      stakeBurnHooja += ev.hoojaOut;
      stakeBurnHistUsd += ev.usdValue;
      stakeEthFeeUsd += ev.ethFeeUsd || 0;
      stakeActCount++;
      // Burned tokens leave inventory; their cost basis stays sunk inside ecosystem investment
      const avgCost = poolQty > 0 ? poolCostUsd / poolQty : 0;
      const burnedCost = Math.min(poolCostUsd, ev.hoojaOut * avgCost);
      poolQty = Math.max(0, poolQty - ev.hoojaOut);
      poolCostUsd = Math.max(0, poolCostUsd - burnedCost);
      cumInvested += ev.ethFeeUsd || 0;
    } else if (ev.category === "TRANSFER_IN") {
      transferInHooja += ev.hoojaIn;
      poolQty += ev.hoojaIn;
    } else if (ev.category === "TRANSFER_OUT") {
      transferOutHooja += ev.hoojaOut;
      const avgCost = poolQty > 0 ? poolCostUsd / poolQty : 0;
      const movedCost = Math.min(poolCostUsd, ev.hoojaOut * avgCost);
      poolQty = Math.max(0, poolQty - ev.hoojaOut);
      poolCostUsd = Math.max(0, poolCostUsd - movedCost);
    } else if (ev.category === "ANVIL_NFT_BUY") {
      anvilNftBuyHooja += ev.hoojaOut;
      const avgCost = poolQty > 0 ? poolCostUsd / poolQty : 0;
      const usedCost = Math.min(poolCostUsd, ev.hoojaOut * avgCost);
      poolQty = Math.max(0, poolQty - ev.hoojaOut);
      poolCostUsd = Math.max(0, poolCostUsd - usedCost);
    } else if (ev.category === "ANVIL_NFT_SELL") {
      anvilNftSellHooja += ev.hoojaIn;
      poolQty += ev.hoojaIn;
      poolCostUsd += ev.usdValue;
    }

    if (ev.category === "TOKEN_BUY" || ev.category === "TOKEN_SELL" || ev.category === "STAKE_CLAIM" || ev.category === "STAKE_ACTIVATE") {
      const spotPrice = ev.hoojaIn > 0 && ev.usdValue > 0
        ? ev.usdValue / ev.hoojaIn
        : ev.hoojaOut > 0 && ev.usdValue > 0
        ? ev.usdValue / ev.hoojaOut
        : livePrice;
      timeline.push({
        timestamp: ev.timestamp,
        category: ev.category,
        cumInvested,
        cumProceeds,
        holdingsHooja: poolQty,
        holdingsUsd: poolQty * spotPrice,
        netTokenPnl: poolQty * spotPrice + cumProceeds - cumInvested,
      });
    }
  }

  // Append final live point to timeline (including active primary-wallet Uniswap V3 LP value)
  const v3LpCount = v3PrimarySummary?.activeLpCount || 0;
  const v3LpPositionUsd = v3PrimarySummary?.lpPositionUsd || 0;
  const v3LpFeesUsd = v3PrimarySummary?.lpFeesUsd || 0;
  const v3LpTotalUsd = v3PrimarySummary?.lpTotalUsd || 0;
  const v3LpHooja = v3PrimarySummary?.lpHooja || 0;
  const v3LpGld = v3PrimarySummary?.lpGld || 0;

  const currentHoojaUsd = liveHoojaBalance * livePrice;
  const pendingUsd = totalPendingHooja * livePrice;
  const claimedLiveUsd = claimedHooja * livePrice;
  const tokenTotalPnlUsd = currentHoojaUsd + v3LpTotalUsd + soldUsd - boughtUsd;
  const tokenUnrealizedPnlUsd = tokenTotalPnlUsd - tokenRealizedPnlUsd;
  const avgBuyPrice = boughtHooja > 0 ? boughtUsd / boughtHooja : 0;
  const avgBuyFdv = avgBuyPrice * liveMarket.totalSupply;
  const avgSellPrice = soldHooja > 0 ? soldUsd / soldHooja : 0;
  // Chronological peak net out-of-pocket capital tracking (excludes recycled swing-trade profits!)
  let runningTokenNetUsd = 0;
  let peakTokenCapitalUsd = 0;
  for (const ev of events) {
    if (ev.category === "TOKEN_BUY") {
      runningTokenNetUsd += ev.usdValue;
      if (runningTokenNetUsd > peakTokenCapitalUsd) peakTokenCapitalUsd = runningTokenNetUsd;
    } else if (ev.category === "TOKEN_SELL") {
      runningTokenNetUsd -= ev.usdValue;
    }
  }
  const tokenRoiDenom = peakTokenCapitalUsd > 0 ? peakTokenCapitalUsd : boughtUsd;
  const tokenRoiPct = tokenRoiDenom > 0 ? (tokenTotalPnlUsd / tokenRoiDenom) * 100 : 0;

  if (timeline.length) {
    timeline.push({
      timestamp: Math.floor(Date.now() / 1000),
      category: "LIVE",
      cumInvested,
      cumProceeds,
      holdingsHooja: liveHoojaBalance + v3LpHooja,
      holdingsUsd: currentHoojaUsd + v3LpTotalUsd,
      netTokenPnl: currentHoojaUsd + v3LpTotalUsd + soldUsd - boughtUsd,
    });
  }

  // Determine active per-NFT floor price based on selected valuation mode
  const osFloorUsd =
    openSeaStats && openSeaStats.floorEth != null
      ? openSeaStats.floorSymbol === "ETH" || openSeaStats.floorSymbol === "WETH"
        ? openSeaStats.floorEth * liveMarket.ethUsd
        : openSeaStats.floorEth
      : null;

  let activeNftPriceUsd = liveMarket.anvilSellUsd;
  let activeNftSourceLabel = "Anvil Vault Instant Sell";
  if (nftValuationMode === "anvil_buy") {
    activeNftPriceUsd = liveMarket.anvilBuyRandomUsd;
    activeNftSourceLabel = "Anvil Vault Buy Price";
  } else if (nftValuationMode === "opensea_floor" && osFloorUsd) {
    activeNftPriceUsd = osFloorUsd;
    activeNftSourceLabel = "OpenSea Live Floor";
  } else if (nftValuationMode === "custom" && customNftFloorUsd > 0) {
    activeNftPriceUsd = Number(customNftFloorUsd);
    activeNftSourceLabel = "Custom Floor / Top Offer";
  }

  // Compute per-NFT cost (respecting user localStorage overrides) & P&L
  let heldNftCostUsd = 0;
  let heldNftAnvilBuyCostUsd = 0; // avoid double-counting HOOJA already counted in boughtUsd
  for (const nft of heldNfts) {
    const override = nftOverrides[String(nft.tokenId)];
    const effectiveCost = override !== undefined && override !== "" && Number.isFinite(Number(override))
      ? Number(override)
      : nft.acquiredCostUsd;
    nft.effectiveCostUsd = effectiveCost;
    nft.isCostOverridden = override !== undefined && override !== "";
    nft.currentValueUsd = activeNftPriceUsd;
    nft.unrealizedPnlUsd = activeNftPriceUsd - effectiveCost;
    nft.unrealizedPnlPct = effectiveCost > 0 ? ((activeNftPriceUsd - effectiveCost) / effectiveCost) * 100 : null;
    heldNftCostUsd += effectiveCost;
    if (nft.acquiredSource === "Anvil Vault") heldNftAnvilBuyCostUsd += effectiveCost;
  }

  const heldNftValueUsd = heldNfts.length * activeNftPriceUsd;
  const nftUnrealizedPnlUsd = heldNftValueUsd - heldNftCostUsd;
  const nftRealizedPnlUsd = soldNfts.reduce((s, x) => s + x.realizedPnlUsd, 0);
  const nftSoldProceedsUsd = soldNfts.reduce((s, x) => s + x.soldProceedsUsd, 0);
  const nftSoldCostUsd = soldNfts.reduce((s, x) => s + x.acquiredCostUsd, 0);
  const nftTotalPnlUsd = nftUnrealizedPnlUsd + nftRealizedPnlUsd;
  const nftTotalCostUsd = heldNftCostUsd + nftSoldCostUsd;
  const nftRoiPct = nftTotalCostUsd > 0 ? (nftTotalPnlUsd / nftTotalCostUsd) * 100 : null;

  // Airtight Combined Ecosystem Accounting (separates Net Out-of-Pocket Capital from Recycled Trade Volume!)
  const cashNftCostUsd = Math.max(0, nftTotalCostUsd - heldNftAnvilBuyCostUsd);
  const totalGrossBuyVolumeUsd = boughtUsd + cashNftCostUsd + stakeEthFeeUsd;
  const totalRealizedProceedsUsd = soldUsd + nftSoldProceedsUsd;
  const netOutOfPocketUsd = Math.max(0, totalGrossBuyVolumeUsd - totalRealizedProceedsUsd);
  const netCashExtractedUsd = Math.max(0, totalRealizedProceedsUsd - totalGrossBuyVolumeUsd);

  // Compute chronological Peak Net Capital Deployed (maximum actual out-of-pocket money ever tied up at once)
  let runningEcoNetUsd = 0;
  let peakNetCapitalUsd = 0;
  for (const ev of events) {
    if (ev.category === "TOKEN_BUY") {
      runningEcoNetUsd += ev.usdValue;
    } else if (ev.category === "NFT_BUY") {
      const inIds = (ev.nftTransfers || []).filter((n) => n.dir === "IN").map((n) => n.tokenId);
      if (inIds.length) {
        let evCost = 0;
        const perDefault = ev.usdValue / inIds.length;
        for (const tid of inIds) {
          const ov = nftOverrides[String(tid)];
          evCost += ov !== undefined && ov !== "" && Number.isFinite(Number(ov)) ? Number(ov) : perDefault;
        }
        runningEcoNetUsd += evCost;
      } else {
        runningEcoNetUsd += ev.usdValue;
      }
    } else if (ev.category === "STAKE_ACTIVATE") {
      runningEcoNetUsd += ev.ethFeeUsd || 0;
    } else if (ev.category === "TOKEN_SELL" || ev.category === "NFT_SELL") {
      runningEcoNetUsd -= ev.usdValue;
    }
    if (runningEcoNetUsd > peakNetCapitalUsd) peakNetCapitalUsd = runningEcoNetUsd;
  }

  const totalCapitalInvestedUsd = totalGrossBuyVolumeUsd; // retained for backward-compat
  const totalNetWorthUsd = currentHoojaUsd + v3LpTotalUsd + heldNftValueUsd + pendingUsd;
  const combinedPnlUsd = totalNetWorthUsd + totalRealizedProceedsUsd - totalGrossBuyVolumeUsd;
  const roiDenom = peakNetCapitalUsd > 0 ? peakNetCapitalUsd : totalGrossBuyVolumeUsd;
  const combinedRoiPct = roiDenom > 0 ? (combinedPnlUsd / roiDenom) * 100 : 0;

  // Staking net metrics
  const stakingTotalEarnedHooja = claimedHooja + totalPendingHooja;
  const stakingTotalEarnedLiveUsd = stakingTotalEarnedHooja * livePrice;
  const stakingTotalCostHistUsd = stakeBurnHistUsd + stakeEthFeeUsd;
  const stakingNetUsdVsHistBurn = stakingTotalEarnedLiveUsd - stakingTotalCostHistUsd;
  const stakingTokenRecoupPct = stakeBurnHooja > 0 ? (stakingTotalEarnedHooja / stakeBurnHooja) * 100 : null;

  return {
    // Live balances & active Uniswap V3 LP summary
    liveHoojaBalance,
    liveEthBalance,
    currentHoojaUsd,
    v3LpCount,
    v3LpPositionUsd,
    v3LpFeesUsd,
    v3LpTotalUsd,
    v3LpHooja,
    v3LpGld,
    totalHoojaExposure: liveHoojaBalance + v3LpHooja + totalPendingHooja,
    pendingHooja: totalPendingHooja,
    pendingUsd,
    // Token P&L
    boughtHooja,
    boughtUsd,
    buyCount,
    soldHooja,
    soldUsd,
    sellCount,
    avgBuyPrice,
    avgBuyFdv,
    avgSellPrice,
    remainingCostBasisUsd: poolCostUsd,
    tokenRealizedPnlUsd,
    tokenUnrealizedPnlUsd,
    tokenTotalPnlUsd,
    tokenRoiPct,
    transferInHooja,
    transferOutHooja,
    anvilNftBuyHooja,
    anvilNftSellHooja,
    // Staking
    claimedHooja,
    claimedHistUsd,
    claimedLiveUsd,
    claimCount,
    stakeBurnHooja,
    stakeBurnHistUsd,
    stakeEthFeeUsd,
    stakeActCount,
    totalStakedCount,
    totalStakedWeight,
    stakingTotalEarnedHooja,
    stakingTotalEarnedLiveUsd,
    stakingTotalCostHistUsd,
    stakingNetUsdVsHistBurn,
    stakingTokenRecoupPct,
    // NFTs
    heldNftCount: heldNfts.length,
    soldNftCount: soldNfts.length,
    activeNftPriceUsd,
    activeNftSourceLabel,
    osFloorUsd,
    heldNftCostUsd,
    heldNftValueUsd,
    nftUnrealizedPnlUsd,
    nftRealizedPnlUsd,
    nftSoldProceedsUsd,
    nftTotalPnlUsd,
    nftTotalCostUsd,
    nftRoiPct,
    // Combined Ecosystem
    totalCapitalInvestedUsd,
    totalGrossBuyVolumeUsd,
    totalRealizedProceedsUsd,
    netOutOfPocketUsd,
    netCashExtractedUsd,
    peakNetCapitalUsd,
    peakTokenCapitalUsd,
    totalNetWorthUsd,
    combinedPnlUsd,
    combinedRoiPct,
    // Charts
    timeline,
    stakingTimeline,
  };
}

/**
 * Synthetic Demo Portfolio for instant community preview (ZERO personal addresses!)
 */
export function buildDemoPortfolio(liveMarket, rarityCatalog) {
  const now = Math.floor(Date.now() / 1000);
  const day = 86400;
  const mk = liveMarket || {
    headBlock: 146_095_000,
    ethUsd: 1570,
    gldUsd: 334,
    hoojaUsd: 0.00021,
    totalSupply: 1_998_000_000,
    deadSupply: 204_397_600,
    totalBurned: 206_397_600,
    circulatingSupply: 1_793_602_400,
    fdvUsd: 419_580,
    circulatingMcapUsd: 376_656,
    lpDepthUsd: 148_500,
    anvilSellHooja: 716_000,
    anvilSellUsd: 716_000 * 0.00021,
    anvilBuyRandomHooja: 884_000,
    anvilBuyRandomUsd: 884_000 * 0.00021,
    anvilVaultCount: 1235,
    stakingPoolHooja: 18_450_000,
    stakingPoolUsd: 18_450_000 * 0.00021,
  };

  const demoNfts = [
    { tokenId: 1118, acquiredAt: now - 22 * day, acquiredSource: "Free Mint", acquiredCostUsd: 0, acquiredCostNote: "Free Mint ($0)", staked: true, tierId: 3, tierName: "Forgemaster", weight: 2.0, tierColor: "#EC38BC", pendingHooja: 4120 },
    { tokenId: 1586, acquiredAt: now - 16 * day, acquiredSource: "OpenSea", acquiredCostUsd: 68.5, acquiredCostNote: "0.045 ETH", staked: true, tierId: 1, tierName: "Striker", weight: 1.25, tierColor: "#5FB0FF", pendingHooja: 2575 },
    { tokenId: 2632, acquiredAt: now - 14 * day, acquiredSource: "OpenSea", acquiredCostUsd: 59.0, acquiredCostNote: "$59.00 USDG", staked: true, tierId: 0, tierName: "Apprentice", weight: 1.0, tierColor: "#9FE870", pendingHooja: 2060 },
    { tokenId: 3091, acquiredAt: now - 8 * day, acquiredSource: "OpenSea", acquiredCostUsd: 98.0, acquiredCostNote: "0.066 ETH", staked: true, tierId: 0, tierName: "Apprentice", weight: 1.0, tierColor: "#9FE870", pendingHooja: 2060 },
    { tokenId: 2754, acquiredAt: now - 7 * day, acquiredSource: "OpenSea", acquiredCostUsd: 105.0, acquiredCostNote: "$105.00 USDG", staked: true, tierId: 0, tierName: "Apprentice", weight: 1.0, tierColor: "#9FE870", pendingHooja: 2060 },
  ].map((n) => ({
    ...n,
    ownerWallet: "0xdemo000000000000000000000000000000001118",
    acquiredBlock: 127_500_000,
    acquiredTx: "0x" + "a".repeat(64),
    rarity: getTokenRarity(rarityCatalog, n.tokenId),
  }));

  const events = [
    { txHash: "0x" + "1".repeat(64), wallet: "0xdemo...1118", blockNumber: 127_700_000, timestamp: now - 21 * day, category: "TOKEN_BUY", hoojaIn: 4_200_000, hoojaOut: 0, usdValue: 315.0, priceNote: "$315.00 USDG", nftTransfers: [] },
    { txHash: "0x" + "2".repeat(64), wallet: "0xdemo...1118", blockNumber: 128_200_000, timestamp: now - 19 * day, category: "STAKE_ACTIVATE", hoojaIn: 0, hoojaOut: 720_000, usdValue: 58.0, ethFeeUsd: 1.05, priceNote: "720,000 HOOJA Forgemaster", nftTransfers: [] },
    { txHash: "0x" + "3".repeat(64), wallet: "0xdemo...1118", blockNumber: 130_500_000, timestamp: now - 15 * day, category: "TOKEN_BUY", hoojaIn: 2_800_000, hoojaOut: 0, usdValue: 240.0, priceNote: "$240.00 USDG", nftTransfers: [] },
    { txHash: "0x" + "4".repeat(64), wallet: "0xdemo...1118", blockNumber: 133_200_000, timestamp: now - 12 * day, category: "STAKE_CLAIM", hoojaIn: 94_500, hoojaOut: 0, hoojaFromStaking: 94_500, usdValue: 8.9, priceNote: "Anvil Soft-Staking", nftTransfers: [] },
    { txHash: "0x" + "5".repeat(64), wallet: "0xdemo...1118", blockNumber: 138_900_000, timestamp: now - 7 * day, category: "STAKE_CLAIM", hoojaIn: 148_200, hoojaOut: 0, hoojaFromStaking: 148_200, usdValue: 18.4, priceNote: "Anvil Soft-Staking", nftTransfers: [] },
    { txHash: "0x" + "6".repeat(64), wallet: "0xdemo...1118", blockNumber: 143_100_000, timestamp: now - 3 * day, category: "TOKEN_SELL", hoojaIn: 0, hoojaOut: 3_100_000, usdValue: 590.0, priceNote: "$590.00 USDG", nftTransfers: [] },
    { txHash: "0x" + "7".repeat(64), wallet: "0xdemo...1118", blockNumber: 145_400_000, timestamp: now - 1 * day, category: "STAKE_CLAIM", hoojaIn: 112_800, hoojaOut: 0, hoojaFromStaking: 112_800, usdValue: 22.9, priceNote: "Anvil Soft-Staking", nftTransfers: [] },
  ];

  const liveHoojaBalance = 4_200_000 + 2_800_000 + 94_500 + 148_200 + 112_800 - 720_000 - 3_100_000;
  const totalPendingHooja = demoNfts.reduce((s, n) => s + n.pendingHooja, 0);

  const summary = computeMetrics({
    events,
    heldNfts: demoNfts,
    soldNfts: [],
    liveMarket: mk,
    liveHoojaBalance,
    liveEthBalance: 0.24,
    totalPendingHooja,
    totalStakedCount: demoNfts.length,
    totalStakedWeight: demoNfts.reduce((s, n) => s + n.weight, 0),
  });

  return {
    isDemo: true,
    wallets: ["0xDemo...Hood1118"],
    liveMarket: mk,
    events,
    heldNfts: demoNfts,
    soldNfts: [],
    summary,
  };
}
