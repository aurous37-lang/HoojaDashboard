/**
 * Uniswap V3 Liquidity & Coordinated Maker Ladder Engine + Renderer
 *
 * - Queries live GLD/HOOJA (1.00% fee, tickSpacing 200) Uniswap V3 LP positions
 *   for both the Primary Wallet(s) and an optional Partner / Co-Maker Wallet via Multicall3.
 * - Exact BigInt Q64.96 TickMath + LiquidityAmounts (token0 = GLD, token1 = HOOJA;
 *   lower tick = fewer HOOJA per GLD = HIGHER HOOJA USD price & Circulating Market Cap).
 * - Computes uncollected 1% fees using an optional collect simulation and
 *   same-block feeGrowthInside reads within the final Multicall3.
 * - Detects tick collisions / overlaps across coordinated rungs.
 * - Renders flicker-free Corridor Ladder + Side-by-Side Maker Cards for 5s live polling.
 */

import { CONTRACTS, SELECTORS, LINKS } from "./config.js";
import {
  padAddress,
  padUint,
  padSignedInt,
  readWordBigInt,
  readWordSigned,
  readWordAddress,
  sqrtPriceToFloat,
  encodeAggregate3,
  decodeAggregate3,
} from "./rpc.js";
import { fmtUsd, fmtHooja } from "./charts.js";

const Q96 = 1n << 96n;
const Q128 = 1n << 128n;
const MOD256 = 1n << 256n;
const MAX_UINT256 = MOD256 - 1n;
const MAX_UINT128_HEX = ((1n << 128n) - 1n).toString(16).padStart(64, "0");

const TICK_MULTS = [
  [0x2n, 0xfff97272373d413259a46990580e213an],
  [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10n, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40n, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200n, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000n, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000n, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000n, 0x48a170391f7dc42444e8fa2n],
];

function sub256(a, b) {
  return (a - b + MOD256) % MOD256;
}

/**
 * Exact Uniswap V3 TickMath.getSqrtRatioAtTick(int24 tick) -> uint160 sqrtPriceX96
 */
export function getSqrtRatioAtTick(tick) {
  const absTick = BigInt(Math.abs(tick));
  let ratio =
    (absTick & 0x1n) !== 0n
      ? 0xfffcb933bd6fad37aa2d162d1a594001n
      : 0x100000000000000000000000000000000n;
  for (const [bit, m] of TICK_MULTS) {
    if ((absTick & bit) !== 0n) ratio = (ratio * m) >> 128n;
  }
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/**
 * Exact Uniswap V3 LiquidityAmounts.getAmountsForLiquidity
 * Returns { amount0: BigInt (GLD wei), amount1: BigInt (HOOJA wei) }
 */
export function getAmountsForLiquidity(sqrtRatioX96, sqrtRatioAX96, sqrtRatioBX96, liquidity) {
  if (sqrtRatioAX96 > sqrtRatioBX96) {
    [sqrtRatioAX96, sqrtRatioBX96] = [sqrtRatioBX96, sqrtRatioAX96];
  }
  let amount0 = 0n;
  let amount1 = 0n;
  if (liquidity <= 0n) return { amount0, amount1 };

  if (sqrtRatioX96 <= sqrtRatioAX96) {
    amount0 = (((liquidity << 96n) * (sqrtRatioBX96 - sqrtRatioAX96)) / sqrtRatioBX96) / sqrtRatioAX96;
  } else if (sqrtRatioX96 < sqrtRatioBX96) {
    amount0 = (((liquidity << 96n) * (sqrtRatioBX96 - sqrtRatioX96)) / sqrtRatioBX96) / sqrtRatioX96;
    amount1 = (liquidity * (sqrtRatioX96 - sqrtRatioAX96)) / Q96;
  } else {
    amount1 = (liquidity * (sqrtRatioBX96 - sqrtRatioAX96)) / Q96;
  }
  return { amount0, amount1 };
}

/**
 * Convert Uniswap V3 GLD/HOOJA tick to HOOJA USD price.
 * token0 = GLD (18 dec), token1 = HOOJA (18 dec) => 1.0001^tick = HOOJA per 1 GLD.
 * Lower tick => fewer HOOJA per GLD => HIGHER HOOJA USD price & HIGHER MCap!
 */
export function tickToHoojaUsd(tick, gldUsd) {
  const hoojaPerGld = Math.pow(1.0001, tick);
  return hoojaPerGld > 0 ? gldUsd / hoojaPerGld : 0;
}

async function multicall(rpc, calls, signal = null) {
  if (!calls.length) return [];
  const data = encodeAggregate3(calls);
  const resHex = await rpc.ethCall(CONTRACTS.MULTICALL3, data, "latest", signal);
  const results = decodeAggregate3(resHex);
  if (results.length !== calls.length) throw new Error("Incomplete V3 multicall");
  return results;
}

function hasWords(result, count) {
  return result?.success && result.returnData?.length >= 2 + 64 * count;
}

function requireWords(result, count) {
  if (!hasWords(result, count)) {
    throw new Error("Incomplete V3 pool or position data");
  }
}

/**
 * Fetch complete live V3 Maker Ladder state for Primary Wallet(s) & 1-to-5 Partner Wallets (`N = 1..6` Elastic Cohort) via Multicall3
 */
export async function fetchCoordinatedV3Ladder(
  rpc,
  { primaryWallets = [], partnerWallet = null, partnerWallets = [], partnerLabel = "Partner Maker", signal = null } = {}
) {
  const cleanPrimary = [...new Set(primaryWallets.map((w) => String(w || "").trim().toLowerCase()).filter((w) => /^0x[0-9a-f]{40}$/.test(w)))];
  const primarySet = new Set(cleanPrimary);
  const rawPartnerTokens = [
    ...(Array.isArray(partnerWallets) ? partnerWallets : []),
    ...String(partnerWallet || "").split(/[\s,;]+/),
  ];
  const cleanPartners = [
    ...new Set(
      rawPartnerTokens
        .map((w) => String(w || "").trim().toLowerCase())
        .filter((w) => /^0x[0-9a-f]{40}$/.test(w) && !primarySet.has(w))
    ),
  ].slice(0, 5);

  const primaryKey = cleanPrimary.slice().sort().join(",");
  try {
    return await readLadderSnapshot(rpc, cleanPrimary, cleanPartners, partnerLabel, signal);
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return { primaryKey, isDemo: false, fetchedAt: Date.now(), snapshotComplete: false,
      status: "UNKNOWN", elasticCohort: null, snapshotError: error.message };
  }
}

async function readLadderSnapshot(rpc, cleanPrimary, cleanPartners, partnerLabel, signal) {
  // Pricing, liquidity, balances and ownership are consumed only from the final batch.
  const baseCalls = [
    { target: CONTRACTS.POOL_WETH_USDG, callData: "0x" + SELECTORS.slot0 },           // 0
    { target: CONTRACTS.POOL_WETH_GLD, callData: "0x" + SELECTORS.slot0 },            // 1
    { target: CONTRACTS.POOL_GLD_HOOJA, callData: "0x" + SELECTORS.slot0 },           // 2
    { target: CONTRACTS.POOL_GLD_HOOJA, callData: "0x" + SELECTORS.liquidity },       // 3
    { target: CONTRACTS.POOL_GLD_HOOJA, callData: "0x" + SELECTORS.feeGrowthGlobal0X128 }, // 4
    { target: CONTRACTS.POOL_GLD_HOOJA, callData: "0x" + SELECTORS.feeGrowthGlobal1X128 }, // 5
    { target: CONTRACTS.HOOJA_V2, callData: "0x" + SELECTORS.totalSupply },           // 6
    { target: CONTRACTS.HOOJA_V2, callData: "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.DEAD).slice(2) }, // 7
    { target: CONTRACTS.GLD, callData: "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.POOL_GLD_HOOJA).slice(2) }, // 8
    { target: CONTRACTS.HOOJA_V2, callData: "0x" + SELECTORS.balanceOf + padAddress(CONTRACTS.POOL_GLD_HOOJA).slice(2) }, // 9
  ];

  const trackedWallets = [
    ...cleanPrimary.map((addr) => ({ addr, side: "primary", peerIdx: 0 })),
    ...cleanPartners.map((addr, idx) => ({ addr, side: "partner", peerIdx: idx + 1 })),
  ];

  for (const w of trackedWallets) {
    const p = padAddress(w.addr).slice(2);
    baseCalls.push(
      { target: CONTRACTS.HOOJA_V2, callData: "0x" + SELECTORS.balanceOf + p },
      { target: CONTRACTS.GLD, callData: "0x" + SELECTORS.balanceOf + p },
      { target: CONTRACTS.MULTICALL3, callData: "0x" + SELECTORS.getEthBalance + p },
      { target: CONTRACTS.NFPM, callData: "0x" + SELECTORS.balanceOf + p }
    );
  }

  // Discover only the center and candidate IDs. Re-read every count and
  // owner-index mapping in the same execution as positions and pool state.
  const discovery = await multicall(rpc, [baseCalls[2], ...trackedWallets.map((_, i) => baseCalls[13 + 4*i])], signal);
  requireWords(discovery[0], 2);
  let center = Math.floor(Number(readWordSigned(discovery[0].returnData, 1)) / 200) * 200;
  const enumJobs = [];
  const counts = trackedWallets.map((wallet, i) => {
    requireWords(discovery[i + 1], 1);
    const count = Number(readWordBigInt(discovery[i + 1].returnData, 0));
    if (count > 64) throw new Error("Incomplete V3 snapshot, over 64 positions per wallet");
    for (let index = 0; index < count; index++) enumJobs.push({ ...wallet, index });
    return count;
  });
  const enumCalls = enumJobs.map(({ addr, index }) => ({
    target: CONTRACTS.NFPM,
    callData: "0x" + SELECTORS.tokenOfOwnerByIndex + padAddress(addr).slice(2) + padUint(index),
  }));
  const ids = await multicall(rpc, enumCalls, signal);
  const tokenJobs = ids.map((result, i) => {
    requireWords(result, 1);
    const tokenId = Number(readWordBigInt(result.returnData, 0));
    if (!Number.isSafeInteger(tokenId) || tokenId <= 0) throw new Error("Invalid V3 token ID");
    return { ...enumJobs[i], tokenId };
  });
  if (new Set(tokenJobs.map(p => p.tokenId)).size !== tokenJobs.length) throw new Error("Duplicate V3 position");

  const positions = tokenJobs.map(({ tokenId }) => ({
    target: CONTRACTS.NFPM, callData: "0x" + SELECTORS.positions + padUint(tokenId),
  }));
  // All simulations run after the reads. A reverted collect is normal when
  // Multicall3 has no approval. Never combine these results with another head.
  const collects = tokenJobs.map(({ tokenId, addr }) => ({
    target: CONTRACTS.NFPM, allowFailure: true,
    callData: "0x" + SELECTORS.collect + padUint(tokenId) + padAddress(addr).slice(2) + MAX_UINT128_HEX + MAX_UINT128_HEX,
  }));
  const arbBlockNumber = { target: "0x" + "64".padStart(40, "0"), callData: "0xa3b1b31d" };
  let extraTicks = [];
  let snapshot;
  for (let attempt = 0; attempt < 3; attempt++) {
    const boundaries = Array.from({ length: 39 }, (_, index) => center + (index - 19) * 200);
    const ticks = [...new Set([...boundaries, ...extraTicks])];
    const tickCalls = ticks.map(t => ({
      target: CONTRACTS.POOL_GLD_HOOJA, callData: "0x" + SELECTORS.ticks + padSignedInt(t),
    }));
    const batch = await multicall(rpc, [
      arbBlockNumber, ...baseCalls, ...enumCalls, ...positions, ...tickCalls, ...collects,
    ], signal);
    requireWords(batch[0], 1);
    const blockNumber = Number(readWordBigInt(batch[0].returnData, 0));
    if (!Number.isSafeInteger(blockNumber) || blockNumber <= 0) throw new Error("Invalid ArbSys block");
    let cursor = 1;
    const take = calls => {
      const rows = batch.slice(cursor, cursor + calls.length);
      cursor += calls.length;
      return rows;
    };
    const pool = take(baseCalls);
    const owners = take(enumCalls);
    const nftRows = take(positions);
    const tickRows = take(tickCalls);
    const simulations = take(collects);
    pool.forEach((result, i) => {
      if (i !== 4 && i !== 5) requireWords(result, i === 2 ? 2 : 1);
    });
    counts.forEach((count, i) => {
      if (readWordBigInt(pool[13 + 4*i].returnData, 0) !== BigInt(count)) throw new Error("V3 owner count changed");
    });
    owners.forEach((result, i) => {
      requireWords(result, 1);
      if (readWordBigInt(result.returnData, 0) !== BigInt(tokenJobs[i].tokenId)) throw new Error("V3 ownership changed");
    });
    const spotTick = Number(readWordSigned(pool[2].returnData, 1));
    if (Math.abs(spotTick) > 887272) throw new Error("Invalid V3 spot tick");
    const spotSlot = Math.floor(spotTick / 200) * 200;
    const rawActivePositions = [];
    const staticCollectMap = new Map();
    nftRows.forEach((result, i) => {
      requireWords(result, 12);
      const hex = result.returnData;
      const fee = Number(readWordBigInt(hex, 4));
      if (readWordAddress(hex, 2).toLowerCase() !== CONTRACTS.GLD ||
          readWordAddress(hex, 3).toLowerCase() !== CONTRACTS.HOOJA_V2 || fee !== 10000) return;
      const liquidity = readWordBigInt(hex, 7);
      const tokensOwed0 = readWordBigInt(hex, 10);
      const tokensOwed1 = readWordBigInt(hex, 11);
      if (!liquidity && !tokensOwed0 && !tokensOwed1) return;
      const tickLower = Number(readWordSigned(hex, 5));
      const tickUpper = Number(readWordSigned(hex, 6));
      if (tickLower >= tickUpper || tickLower < -887272 || tickUpper > 887272 ||
          tickLower % 200 || tickUpper % 200) throw new Error("Invalid V3 position range");
      rawActivePositions.push({
        ...tokenJobs[i], fee, tickLower, tickUpper, liquidity, tokensOwed0, tokensOwed1,
        feeGrowthInside0Last: readWordBigInt(hex, 8), feeGrowthInside1Last: readWordBigInt(hex, 9),
      });
      if (hasWords(simulations[i], 2)) {
        staticCollectMap.set(tokenJobs[i].tokenId, {
          f0: readWordBigInt(simulations[i].returnData, 0),
          f1: readWordBigInt(simulations[i].returnData, 1),
        });
      }
    });
    extraTicks = rawActivePositions.flatMap(p => [p.tickLower, p.tickUpper]);
    if (spotSlot !== center || extraTicks.some(t => !ticks.includes(t))) {
      center = spotSlot;
      continue; // Retry the entire snapshot. Only the requested tick indices survive.
    }
    const tickMap = new Map();
    tickRows.forEach((result, index) => {
      if (!hasWords(result, 4)) return;
      tickMap.set(ticks[index], {
        liquidityGross: readWordBigInt(result.returnData, 0),
        liquidityNet: readWordSigned(result.returnData, 1),
        feeGrowthOutside0: readWordBigInt(result.returnData, 2),
        feeGrowthOutside1: readWordBigInt(result.returnData, 3),
      });
    });
    const globalsOk = hasWords(pool[4], 1) && hasWords(pool[5], 1);
    snapshot = {
      pool, blockNumber, spotTick, spotSlot, rawActivePositions, staticCollectMap, tickMap, globalsOk,
      snapshotComplete: globalsOk && tickMap.size === ticks.length,
    };
    break;
  }
  if (!snapshot) throw new Error("V3 snapshot moved during refresh");
  const { pool, blockNumber, spotTick, spotSlot, rawActivePositions, staticCollectMap, tickMap,
    globalsOk, snapshotComplete } = snapshot;
  const word = (i, index = 0) => readWordBigInt(pool[i].returnData, index);

  const ethUsd = sqrtPriceToFloat(word(0, 0), 18, 6);
  const gldPerEth = sqrtPriceToFloat(word(1, 0), 18, 18);
  const sqrtPriceX96 = word(2, 0);
  const hoojaPerGld = sqrtPriceToFloat(sqrtPriceX96, 18, 18);
  const gldUsd = gldPerEth > 0 ? ethUsd / gldPerEth : 0;
  const hoojaUsd = hoojaPerGld > 0 ? gldUsd / hoojaPerGld : 0;

  const poolLiquidity = word(3, 0);
  const feeGrowthGlobal0 = globalsOk ? word(4) : null;
  const feeGrowthGlobal1 = globalsOk ? word(5) : null;

  const totalSupply = Number(word(6, 0)) / 1e18;
  const deadSupply = Number(word(7, 0)) / 1e18;
  const circulatingSupply = Math.max(0, totalSupply - deadSupply);
  const circulatingMcapUsd = circulatingSupply * hoojaUsd;
  const fdvUsd = totalSupply * hoojaUsd;

  const lpGld = Number(word(8, 0)) / 1e18;
  const lpHooja = Number(word(9, 0)) / 1e18;
  const lpDepthUsd = lpGld * gldUsd + lpHooja * hoojaUsd;

  // Parse per-wallet loose balances & NFPM NFT counts
  const primarySummary = {
    side: "primary",
    label: "Your Maker Wallet",
    wallets: cleanPrimary,
    looseHooja: 0,
    looseGld: 0,
    looseEth: 0,
    nfpmTotalCount: 0,
  };
  const partnerSummary = {
    side: "partner",
    label: partnerLabel || "Partner Maker",
    wallets: cleanPartners,
    configured: cleanPartners.length > 0,
    looseHooja: 0,
    looseGld: 0,
    looseEth: 0,
    nfpmTotalCount: 0,
  };

  trackedWallets.forEach((wallet, i) => {
    const base = 10 + i * 4;
    const bucket = wallet.side === "primary" ? primarySummary : partnerSummary;
    bucket.looseHooja += Number(word(base)) / 1e18;
    bucket.looseGld += Number(word(base + 1)) / 1e18;
    bucket.looseEth += Number(word(base + 2)) / 1e18;
    bucket.nfpmTotalCount += Number(word(base + 3));
  });

  // Enrich each active position with exact V3 token amounts, USD values, pool share, and uncollected fees
  const enriched = rawActivePositions.map((p) => {
    const sqrtA = getSqrtRatioAtTick(p.tickLower);
    const sqrtB = getSqrtRatioAtTick(p.tickUpper);
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtPriceX96, sqrtA, sqrtB, p.liquidity);

    const gldAmount = Number(amount0) / 1e18;
    const hoojaAmount = Number(amount1) / 1e18;
    const gldValueUsd = gldAmount * gldUsd;
    const hoojaValueUsd = hoojaAmount * hoojaUsd;
    const positionUsd = gldValueUsd + hoojaValueUsd;

    // Uncollected fees: use static NFPM.collect simulation if available, else Multicall3 feeGrowthInside math
    let fee0Wei = p.tokensOwed0;
    let fee1Wei = p.tokensOwed1;
    const sim = staticCollectMap.get(p.tokenId);
    if (sim) {
      fee0Wei = sim.f0;
      fee1Wei = sim.f1;
    } else if (globalsOk && tickMap.has(p.tickLower) && tickMap.has(p.tickUpper)) {
      const lo = tickMap.get(p.tickLower);
      const hi = tickMap.get(p.tickUpper);
      const below0 = spotTick >= p.tickLower ? lo.feeGrowthOutside0 : sub256(feeGrowthGlobal0, lo.feeGrowthOutside0);
      const below1 = spotTick >= p.tickLower ? lo.feeGrowthOutside1 : sub256(feeGrowthGlobal1, lo.feeGrowthOutside1);
      const above0 = spotTick < p.tickUpper ? hi.feeGrowthOutside0 : sub256(feeGrowthGlobal0, hi.feeGrowthOutside0);
      const above1 = spotTick < p.tickUpper ? hi.feeGrowthOutside1 : sub256(feeGrowthGlobal1, hi.feeGrowthOutside1);
      const inside0 = sub256(sub256(feeGrowthGlobal0, below0), above0);
      const inside1 = sub256(sub256(feeGrowthGlobal1, below1), above1);
      fee0Wei = p.tokensOwed0 + (sub256(inside0, p.feeGrowthInside0Last) * p.liquidity) / Q128;
      fee1Wei = p.tokensOwed1 + (sub256(inside1, p.feeGrowthInside1Last) * p.liquidity) / Q128;
    }

    const feeGld = Number(fee0Wei) / 1e18;
    const feeHooja = Number(fee1Wei) / 1e18;
    const feesUsd = feeGld * gldUsd + feeHooja * hoojaUsd;
    const totalUsd = positionUsd + feesUsd;

    // Band price & MCap endpoints (lower tick = higher HOOJA USD price!)
    const priceHighUsd = tickToHoojaUsd(p.tickLower, gldUsd);
    const priceLowUsd = tickToHoojaUsd(p.tickUpper, gldUsd);
    const mcapHighUsd = priceHighUsd * circulatingSupply;
    const mcapLowUsd = priceLowUsd * circulatingSupply;
    const fdvHighUsd = priceHighUsd * totalSupply;
    const fdvLowUsd = priceLowUsd * totalSupply;

    // Status & conversion progress
    let status = "IN_RANGE";
    let statusLabel = "IN RANGE — FILLING";
    let statusTone = "active";
    let fillPct = 0;
    let fillCaption = "";
    let distFromSpotPct = 0;

    if (spotTick >= p.tickUpper) {
      // Current tick >= tickUpper => current HOOJA price <= band's low price => Band is ABOVE spot MCap
      status = "ABOVE_SPOT";
      statusLabel = "SELL HOOJA Rung";
      statusTone = "sell";
      fillPct = 0;
      distFromSpotPct = hoojaUsd > 0 ? ((priceLowUsd / hoojaUsd) - 1) * 100 : 0;
      fillCaption = `0.0% converted · 100% HOOJA armed (+${distFromSpotPct.toFixed(1)}% to entry)`;
    } else if (spotTick < p.tickLower) {
      // Current tick < tickLower => current HOOJA price > band's high price => Band is BELOW spot MCap
      status = "BELOW_SPOT";
      statusLabel = "BUY HOOJA Cushion";
      statusTone = "buy";
      fillPct = 0;
      distFromSpotPct = hoojaUsd > 0 ? ((priceHighUsd / hoojaUsd) - 1) * 100 : 0;
      fillCaption = `0.0% converted · 100% GLD cushion (${distFromSpotPct.toFixed(1)}% to entry)`;
    } else {
      // Spot is inside [tickLower, tickUpper)
      status = "IN_RANGE";
      statusLabel = "IN RANGE — FILLING";
      statusTone = "active";
      const gldPct = positionUsd > 0 ? (gldValueUsd / positionUsd) * 100 : 50;
      const hoojaPct = Math.max(0, 100 - gldPct);
      fillPct = Math.max(2, Math.min(98, gldPct));
      fillCaption = `${gldPct.toFixed(1)}% GLD · ${hoojaPct.toFixed(1)}% HOOJA (Live Filling)`;
    }

    const liqFloat = Number(p.liquidity);
    const poolLiqFloat = Number(poolLiquidity);
    const isInRange = status === "IN_RANGE";
    const activePoolSharePct = isInRange && poolLiqFloat > 0 ? Math.min(100, (liqFloat / poolLiqFloat) * 100) : 0;
    const entryActiveSharePct = poolLiqFloat > 0 ? (liqFloat / (poolLiqFloat + liqFloat)) * 100 : 100;
    const tvlSharePct = lpDepthUsd > 0 ? (positionUsd / lpDepthUsd) * 100 : 0;

    const peerRankNum = cleanPartners.indexOf(p.addr) + 1;
    const peerShortTag = cleanPartners.length > 1 && peerRankNum > 0 ? `#${peerRankNum + 1}` : "";
    return {
      tokenId: p.tokenId,
      owner: p.addr,
      peerTag: peerShortTag,
      side: p.side,
      sideLabel:
        p.side === "primary"
          ? "YOUR RUNG (HOST #1)"
          : `${(partnerLabel || "CO-MAKER").toUpperCase()}${peerShortTag} RUNG`,
      fee: p.fee,
      feePctLabel: `${(p.fee / 10000).toFixed(2)}%`,
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      tickWidth: p.tickUpper - p.tickLower,
      liquidityStr: p.liquidity.toString(),
      gldAmount,
      hoojaAmount,
      gldValueUsd,
      hoojaValueUsd,
      positionUsd,
      feeGld,
      feeHooja,
      feesUsd,
      totalUsd,
      priceLowUsd,
      priceHighUsd,
      mcapLowUsd,
      mcapHighUsd,
      fdvLowUsd,
      fdvHighUsd,
      status,
      statusLabel,
      statusTone,
      fillPct,
      fillCaption,
      distFromSpotPct,
      activePoolSharePct,
      entryActiveSharePct,
      tvlSharePct,
      hasOverlap: false,
      overlapWith: [],
    };
  });

  // Sort from Highest MCap (lowest tick) down to Lowest MCap (highest tick)
  enriched.sort((a, b) => a.tickLower - b.tickLower || a.tickUpper - b.tickUpper || a.tokenId - b.tokenId);

  // Detect any tick overlaps across all active rungs
  const overlaps = [];
  for (let i = 0; i < enriched.length; i++) {
    for (let j = i + 1; j < enriched.length; j++) {
      const a = enriched[i];
      const b = enriched[j];
      const ovLo = Math.max(a.tickLower, b.tickLower);
      const ovHi = Math.min(a.tickUpper, b.tickUpper);
      if (ovLo < ovHi) {
        a.hasOverlap = true;
        b.hasOverlap = true;
        a.overlapWith.push(b.tokenId);
        b.overlapWith.push(a.tokenId);
        overlaps.push({
          aId: a.tokenId,
          bId: b.tokenId,
          aSide: a.side,
          bSide: b.side,
          tickLower: ovLo,
          tickUpper: ovHi,
        });
      }
    }
  }

  function finalizeSide(meta, list) {
    const lpPositionUsd = list.reduce((s, p) => s + p.positionUsd, 0);
    const lpFeesUsd = list.reduce((s, p) => s + p.feesUsd, 0);
    const lpTotalUsd = lpPositionUsd + lpFeesUsd;
    const lpHooja = list.reduce((s, p) => s + p.hoojaAmount + p.feeHooja, 0);
    const lpGld = list.reduce((s, p) => s + p.gldAmount + p.feeGld, 0);
    const looseHoojaUsd = meta.looseHooja * hoojaUsd;
    const looseGldUsd = meta.looseGld * gldUsd;
    const looseEthUsd = meta.looseEth * ethUsd;
    return {
      ...meta,
      looseHoojaUsd,
      looseGldUsd,
      looseEthUsd,
      activeLpCount: list.length,
      lpPositionUsd,
      lpFeesUsd,
      lpTotalUsd,
      lpHooja,
      lpGld,
      totalMakerCapitalUsd: lpTotalUsd + looseHoojaUsd + looseGldUsd + looseEthUsd,
      positions: list,
    };
  }

  const primaryPositions = enriched.filter((p) => p.side === "primary");
  const partnerPositions = enriched.filter((p) => p.side === "partner");

  const primary = finalizeSide(primarySummary, primaryPositions);
  const partner = finalizeSide(partnerSummary, partnerPositions);

  const elasticCohort = snapshotComplete ? computeElasticCohortGrid({
    spotTick,
    spotSlot,
    poolLiquidity,
    tickMap,
    rawActivePositions,
    cleanPrimary,
    cleanPartners,
    gldUsd,
    circulatingSupply,
  }) : null;

  return {
    isDemo: false,
    snapshotComplete,
    blockNumber,
    status: snapshotComplete ? "LIVE" : "UNKNOWN",
    primaryKey: cleanPrimary.slice().sort().join(","),
    fetchedAt: Date.now(),
    spot: {
      tick: spotTick,
      hoojaUsd,
      gldUsd,
      ethUsd,
      hoojaPerGld,
      circulatingSupply,
      totalSupply,
      circulatingMcapUsd,
      fdvUsd,
      lpGld,
      lpHooja,
      lpDepthUsd,
      poolLiquidityStr: poolLiquidity.toString(),
    },
    primary,
    partner,
    elasticCohort,
    allRungs: enriched,
    overlaps,
    combinedLpUsd: primary.lpTotalUsd + partner.lpTotalUsd,
    combinedFeesUsd: primary.lpFeesUsd + partner.lpFeesUsd,
    combinedRungCount: enriched.length,
  };
}

/**
 * Reconstruct exact 200t Micro-Slot Liquidity Grid & Revision 3.2 Elastic 1-to-6 Cohort Caps
 */
export function computeElasticCohortGrid({
  spotTick,
  spotSlot = Math.floor(spotTick / 200) * 200,
  poolLiquidity,
  tickMap,
  rawActivePositions,
  cleanPrimary,
  cleanPartners,
  gldUsd,
  circulatingSupply,
}) {
  const poolLiqMap = new Map();
  poolLiqMap.set(spotSlot, poolLiquidity > 0n ? poolLiquidity : 0n);

  let curUp = poolLiquidity;
  for (let m = 1; m <= 17; m++) {
    const boundary = spotSlot + m * 200;
    const net = tickMap.get(boundary)?.liquidityNet ?? 0n;
    curUp = curUp + net;
    poolLiqMap.set(boundary, curUp > 0n ? curUp : 0n);
  }
  let curDn = poolLiquidity;
  for (let m = 0; m >= -16; m--) {
    const boundary = spotSlot + m * 200;
    const net = tickMap.get(boundary)?.liquidityNet ?? 0n;
    curDn = curDn - net;
    poolLiqMap.set(boundary - 200, curDn > 0n ? curDn : 0n);
  }

  const primarySet = new Set(cleanPrimary);
  const configured = new Set([...cleanPrimary, ...cleanPartners]);
  const live = new Set(rawActivePositions.filter((p) => p.liquidity > 0n).map((p) => p.addr));
  const configuredCount = configured.size;
  const liveLpWalletCount = live.size;
  const activePeers = [...live].filter((w) => !primarySet.has(w)).length;
  const bufferSlots = [];

  // Keep the integer numerators and denominators until the worst weight has
  // been selected by cross multiplication. Round only for display.
  function exposure(slots, capPct) {
    let bestNum = 0n;
    let bestDen = 1n;
    for (let k = 0; k < 3; k++) {
      let num = 0n;
      let den = 0n;
      for (const s of slots) {
        const weight = s.weights[k];
        num += s.cohortL * weight;
        den += s.extL * weight;
      }
      if (num * bestDen > bestNum * den) {
        bestNum = num;
        bestDen = den;
      }
    }
    const ratioPct = bestDen === 0n ? Infinity : Number(bestNum * 100n) / Number(bestDen);
    return { ratioPct, overCap: bestNum * 100n > bestDen * BigInt(capPct) };
  }

  const makeSide = (side, slotCaps, zoneCaps, gridCap) => {
    const slots = [];
    for (let m = 1; m <= 17 && slots.length < 16; m++) {
      const sLo = spotSlot + (side === "SELL" ? -m : m) * 200;
      const sHi = sLo + 200;
      const eligible = side === "SELL"
        ? sHi <= spotTick && spotTick - sHi >= 200
        : sLo >= spotTick && sLo - spotTick >= 200;
      if (!eligible) {
        bufferSlots.push({ side, tickLower: sLo, tickUpper: sHi, status: "INELIGIBLE_BUFFER" });
        continue;
      }
      const j = slots.length + 1;
      const zone = j <= 3 ? 1 : j <= 8 ? 2 : 3;
      const covering = rawActivePositions.filter((p) => p.liquidity > 0n && p.tickLower <= sLo && p.tickUpper >= sHi);
      const cohortL = covering.reduce((sum, p) => sum + p.liquidity, 0n);
      const poolL = poolLiqMap.get(sLo) ?? 0n;
      const extL = poolL > cohortL ? poolL - cohortL : 0n;
      const a = getSqrtRatioAtTick(sLo);
      const b = getSqrtRatioAtTick(sHi);
      const wSellQ96 = b - a;
      const wBuyQ96 = ((wSellQ96 << 192n) / b) / a;
      const raw = { cohortL, extL, weights: [1n, wSellQ96, wBuyQ96] };
      const capPct = slotCaps[zone - 1];
      const { ratioPct, overCap } = exposure([raw], capPct);
      slots.push({
        ...raw, side, j, zone, tickLower: sLo, tickUpper: sHi, status: "ELIGIBLE",
        alphaSlot: capPct / 100, ratioPct, overCap, utilPct: ratioPct * 100 / capPct,
        maxWallets: (side === "SELL" ? [2, 2, 3] : [2, 3, 3])[zone - 1],
        walletCount: new Set(covering.map((p) => p.addr)).size,
        hasYours: covering.some((p) => primarySet.has(p.addr)),
        hasPeers: covering.some((p) => !primarySet.has(p.addr)),
        cohortLStr: cohortL.toString(), extLStr: extL.toString(),
        mcapHighUsd: tickToHoojaUsd(sLo, gldUsd) * circulatingSupply,
        mcapLowUsd: tickToHoojaUsd(sHi, gldUsd) * circulatingSupply,
      });
    }
    const zones = zoneCaps.map((capPct, index) => ({
      capPct, ...exposure(slots.filter((s) => s.zone === index + 1), capPct),
    }));
    const grid = exposure(slots, gridCap);
    // The presentation model stays JSON-compatible, without raw BigInts.
    const cells = slots.map(({ cohortL, extL, weights, ...cell }) => cell);
    return { cells, zones, grid, gridCap };
  };

  const sell = makeSide("SELL", [30, 42, 75], [20, 30, 45], 25);
  const buy = makeSide("BUY", [45, 65, 100], [35, 50, 75], 45);
  return {
    configuredCount, liveLpWalletCount, activePeers, bufferSlots,
    activeN: liveLpWalletCount, maxBands: configuredCount * 6,
    hostRank: 0, hostHoldoffSec: 0,
    sellGridRatioPct: sell.grid.ratioPct, sellGridCapPct: sell.gridCap, sellGridOverCap: sell.grid.overCap,
    sellZ1RatioPct: sell.zones[0].ratioPct, sellZ2RatioPct: sell.zones[1].ratioPct, sellZ3RatioPct: sell.zones[2].ratioPct,
    buyGridRatioPct: buy.grid.ratioPct, buyGridCapPct: buy.gridCap, buyGridOverCap: buy.grid.overCap,
    buyZ1RatioPct: buy.zones[0].ratioPct, buyZ2RatioPct: buy.zones[1].ratioPct, buyZ3RatioPct: buy.zones[2].ratioPct,
    sellZones: sell.zones, buyZones: buy.zones,
    sellSlots: sell.cells, buySlots: buy.cells,
  };
}

/**
 * Synthetic Demo V3 Coordinated Ladder (zero real addresses — used only in Demo Mode)
 */
export function buildDemoV3Ladder(liveMarket) {
  const cleanPrimary = ["0xdemo1118"];
  const hoojaUsd = liveMarket?.hoojaUsd || 0.000235;
  const gldUsd = liveMarket?.gldUsd || 329;
  const ethUsd = liveMarket?.ethUsd || 1545;
  const circ = liveMarket?.circulatingSupply || 1_793_602_400;
  const tot = liveMarket?.totalSupply || 1_998_000_000;
  const spotTick = Math.round(Math.log(gldUsd / hoojaUsd) / Math.log(1.0001) / 200) * 200;

  const mkPos = (tokenId, side, sideLabel, tlOff, tuOff, gldAmt, hoojaAmt, feeHooja = 0) => {
    const tickLower = spotTick + tlOff;
    const tickUpper = spotTick + tuOff;
    const priceHighUsd = tickToHoojaUsd(tickLower, gldUsd);
    const priceLowUsd = tickToHoojaUsd(tickUpper, gldUsd);
    const gldValueUsd = gldAmt * gldUsd;
    const hoojaValueUsd = hoojaAmt * hoojaUsd;
    const positionUsd = gldValueUsd + hoojaValueUsd;
    const feesUsd = feeHooja * hoojaUsd;
    const above = spotTick >= tickUpper;
    const below = spotTick < tickLower;
    return {
      tokenId,
      owner: side === "primary" ? "0xdemo000000000000000000000000000000001118" : "0xdemo000000000000000000000000000000002222",
      side,
      sideLabel,
      fee: 10000,
      feePctLabel: "1.00%",
      tickLower,
      tickUpper,
      tickWidth: tickUpper - tickLower,
      gldAmount: gldAmt,
      hoojaAmount: hoojaAmt,
      gldValueUsd,
      hoojaValueUsd,
      positionUsd,
      feeGld: 0,
      feeHooja,
      feesUsd,
      totalUsd: positionUsd + feesUsd,
      priceLowUsd,
      priceHighUsd,
      mcapLowUsd: priceLowUsd * circ,
      mcapHighUsd: priceHighUsd * circ,
      fdvLowUsd: priceLowUsd * tot,
      fdvHighUsd: priceHighUsd * tot,
      status: above ? "ABOVE_SPOT" : below ? "BELOW_SPOT" : "IN_RANGE",
      statusLabel: above ? "SELL HOOJA Rung" : below ? "BUY HOOJA Cushion" : "IN RANGE — FILLING",
      statusTone: above ? "sell" : below ? "buy" : "active",
      fillPct: 0,
      fillCaption: above ? "0.0% converted · 100% HOOJA armed" : "0.0% converted · 100% GLD cushion",
      distFromSpotPct: 0,
      activePoolSharePct: 0,
      entryActiveSharePct: 14.5,
      tvlSharePct: 2.1,
      hasOverlap: false,
      overlapWith: [],
    };
  };

  const p1 = mkPos(1900101, "partner", "PARTNER MAKER RUNG", -1800, -1400, 0, 500_000, 0);
  const y1 = mkPos(1900102, "primary", "YOUR RUNG (HOST #1)", -1200, -800, 0, 630_000, 940);
  const p2 = mkPos(1900103, "partner", "PARTNER MAKER RUNG", -800, -400, 0, 500_000, 0);
  const y2 = mkPos(1900104, "primary", "YOUR RUNG (HOST #1)", 800, 1200, 0.45, 0, 0);
  const allRungs = [p1, y1, p2, y2];

  const demoRawPos = [
    { addr: "0xdemo1118", tickLower: y1.tickLower, tickUpper: y1.tickUpper, liquidity: 4200000000000000000000n },
    { addr: "0xdemo1118", tickLower: y2.tickLower, tickUpper: y2.tickUpper, liquidity: 3600000000000000000000n },
    { addr: "0xdemo2222", tickLower: p1.tickLower, tickUpper: p1.tickUpper, liquidity: 3100000000000000000000n },
    { addr: "0xdemo2222", tickLower: p2.tickLower, tickUpper: p2.tickUpper, liquidity: 3100000000000000000000n },
  ];
  const elasticCohort = computeElasticCohortGrid({
    spotTick,
    spotSlot: spotTick,
    poolLiquidity: 45000000000000000000000n,
    tickMap: new Map(),
    rawActivePositions: demoRawPos,
    cleanPrimary,
    cleanPartners: ["0xdemo2222"],
    gldUsd,
    circulatingSupply: circ,
  });

  return {
    isDemo: true,
    primaryKey: cleanPrimary.slice().sort().join(","),
    fetchedAt: Date.now(),
    spot: {
      tick: spotTick,
      hoojaUsd,
      gldUsd,
      ethUsd,
      circulatingSupply: circ,
      totalSupply: tot,
      circulatingMcapUsd: circ * hoojaUsd,
      fdvUsd: tot * hoojaUsd,
      lpDepthUsd: liveMarket?.lpDepthUsd || 148_500,
    },
    primary: {
      side: "primary",
      label: "Your Maker Wallet",
      wallets: cleanPrimary,
      looseHooja: 3_535_500,
      looseHoojaUsd: 3_535_500 * hoojaUsd,
      looseGld: 0,
      looseGldUsd: 0,
      looseEth: 0.24,
      looseEthUsd: 0.24 * ethUsd,
      activeLpCount: 2,
      lpPositionUsd: y1.positionUsd + y2.positionUsd,
      lpFeesUsd: y1.feesUsd + y2.feesUsd,
      lpTotalUsd: y1.totalUsd + y2.totalUsd,
      lpHooja: y1.hoojaAmount + y1.feeHooja,
      lpGld: y2.gldAmount,
      totalMakerCapitalUsd: y1.totalUsd + y2.totalUsd + 3_535_500 * hoojaUsd + 0.24 * ethUsd,
      positions: [y1, y2],
    },
    partner: {
      side: "partner",
      label: "Partner Maker",
      configured: true,
      wallets: ["0xDemo...CoMaker"],
      looseHooja: 3_238_980,
      looseHoojaUsd: 3_238_980 * hoojaUsd,
      looseGld: 0,
      looseGldUsd: 0,
      looseEth: 0.00325,
      looseEthUsd: 0.00325 * ethUsd,
      activeLpCount: 2,
      lpPositionUsd: p1.positionUsd + p2.positionUsd,
      lpFeesUsd: 0,
      lpTotalUsd: p1.totalUsd + p2.totalUsd,
      lpHooja: p1.hoojaAmount + p2.hoojaAmount,
      lpGld: 0,
      totalMakerCapitalUsd: p1.totalUsd + p2.totalUsd + 3_238_980 * hoojaUsd + 0.00325 * ethUsd,
      positions: [p1, p2],
    },
    elasticCohort,
    allRungs,
    overlaps: [],
    combinedLpUsd: y1.totalUsd + y2.totalUsd + p1.totalUsd + p2.totalUsd,
    combinedFeesUsd: y1.feesUsd,
    combinedRungCount: 4,
  };
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtShortAddr(addr, privacy = false) {
  if (!addr) return "Not Set";
  if (privacy) return "0x••••…••••";
  if (addr.includes("...")) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function fmtMcapShort(v) {
  if (!Number.isFinite(v) || v <= 0) return "$0";
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtTokenExact(v, maxDec = 2) {
  if (!Number.isFinite(v)) return "0";
  return v.toLocaleString("en-US", {
    minimumFractionDigits: maxDec === 0 ? 0 : Math.min(2, maxDec),
    maximumFractionDigits: maxDec,
  });
}

/**
 * Flicker-free DOM Renderer for the Uniswap V3 Liquidity & Coordinated Maker Ladder
 */
export function renderCoordinatedV3Ladder(ladder, { privacyMode = false, partnerInputEl = null, partnerLabel = "Partner Maker" } = {}) {
  if (!ladder) return;
  const $ = (id) => document.getElementById(id);
  if (ladder.snapshotComplete === false) {
    for (const id of [
      "v3OverlapBadge", "v3PollStatus", "v3CombinedUsd", "v3CombinedSub", "v3SpotMcap", "v3SpotTick",
      "v3CombinedFees", "v3CombinedFeesSub", "v3PoolDepth", "v3PoolShareSub",
      "v3ElasticHeatmapContainer", "v3CorridorContainer", "v3WalletsGrid",
    ]) {
      const el = $(id);
      if (el) el.textContent = id === "v3PollStatus" ? "UNKNOWN · Incomplete V3 snapshot" : "UNKNOWN";
    }
    return;
  }

  const dispUsd = (v) => (privacyMode ? "••••" : fmtUsd(v));
  const dispQty = (v, dec = 2) => (privacyMode ? "••••" : fmtTokenExact(v, dec));
  const dispHoojaCompact = (v) => (privacyMode ? "••••" : fmtHooja(v, true));

  // 1. Update Header Overlap Badge & Live Poll Timestamp
  const overlapEl = $("v3OverlapBadge");
  if (overlapEl) {
    if (ladder.overlaps.length === 0) {
      overlapEl.className = "v3-overlap-badge clean";
      overlapEl.textContent =
        ladder.allRungs.length > 0
          ? "✓ 0 Overlaps — Clean Interleaved Ladder"
          : "✓ 0 Overlaps — Waiting for Active Rungs";
    } else {
      const pairTxt = ladder.overlaps
        .slice(0, 2)
        .map((o) => `#${o.aId}×#${o.bId} [${o.tickLower},${o.tickUpper}]`)
        .join(", ");
      overlapEl.className = "v3-overlap-badge warn";
      overlapEl.textContent = `⚠ ${ladder.overlaps.length} Tick Overlap${ladder.overlaps.length > 1 ? "s" : ""}: ${pairTxt}`;
    }
  }

  const pollEl = $("v3PollStatus");
  if (pollEl) {
    const tStr = new Date(ladder.fetchedAt).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    });
    pollEl.textContent = ladder.isDemo ? `● DEMO LADDER` : `● 5s MULTICALL LIVE · ${tStr}`;
  }

  // Sync Partner input placeholder/value ONLY when user isn't editing it
  if (partnerInputEl && document.activeElement !== partnerInputEl && !ladder.isDemo) {
    const curPartner = ladder.partner.wallets.join(", ");
    if (!privacyMode && partnerInputEl.dataset.syncedAddr !== curPartner) {
      partnerInputEl.value = curPartner;
      partnerInputEl.dataset.syncedAddr = curPartner;
    }
  }

  // 2. Headline Summary KPIs
  const elCombUsd = $("v3CombinedUsd");
  if (elCombUsd) elCombUsd.textContent = dispUsd(ladder.combinedLpUsd);
  const elCombSub = $("v3CombinedSub");
  if (elCombSub) {
    elCombSub.textContent = `${dispUsd(ladder.primary.lpTotalUsd)} yours (${ladder.primary.activeLpCount}) · ${dispUsd(ladder.partner.lpTotalUsd)} ${partnerLabel || "Partner"} (${ladder.partner.activeLpCount})`;
  }

  const elSpotMcap = $("v3SpotMcap");
  if (elSpotMcap) elSpotMcap.textContent = `${fmtMcapShort(ladder.spot.circulatingMcapUsd)} Circ`;
  const elSpotTick = $("v3SpotTick");
  if (elSpotTick) elSpotTick.textContent = `Tick ${ladder.spot.tick.toLocaleString()} · $${ladder.spot.hoojaUsd.toFixed(6)}`;

  const elFees = $("v3CombinedFees");
  if (elFees) elFees.textContent = dispUsd(ladder.combinedFeesUsd);
  const elFeesSub = $("v3CombinedFeesSub");
  if (elFeesSub) {
    const yourFeeH = ladder.primary.positions.reduce((s, p) => s + p.feeHooja, 0);
    const yourFeeG = ladder.primary.positions.reduce((s, p) => s + p.feeGld, 0);
    elFeesSub.textContent =
      privacyMode
        ? "1.00% V3 fee tier"
        : `+${fmtHooja(yourFeeH, true)} HOOJA · +${yourFeeG.toFixed(5)} GLD (yours)`;
  }

  const elPoolDepth = $("v3PoolDepth");
  if (elPoolDepth) elPoolDepth.textContent = fmtUsd(ladder.spot.lpDepthUsd);
  const elPoolShare = $("v3PoolShareSub");
  if (elPoolShare) {
    const combTvlPct = ladder.spot.lpDepthUsd > 0 ? (ladder.combinedLpUsd / ladder.spot.lpDepthUsd) * 100 : 0;
    elPoolShare.textContent = privacyMode ? "GLD / HOOJA 1.00%" : `${combTvlPct.toFixed(2)}% of total pool TVL`;
  }

  // 3. Render Elastic 1-to-6 Cohort Micro-Slot Heatmap (200t Slots & Host Priority)
  const heatmapBox = $("v3ElasticHeatmapContainer");
  if (heatmapBox) {
    heatmapBox.innerHTML = buildElasticHeatmapHtml(ladder);
  }

  // 4. Render Visual Price / Market-Cap Corridor Ladder
  const corridorBox = $("v3CorridorContainer");
  if (corridorBox) {
    corridorBox.innerHTML = buildCorridorHtml(ladder, { privacyMode, dispUsd, dispHoojaCompact });
  }

  // 5. Render Full-Width Uniswap Pool Baseline Bar + Side-by-Side Maker Cards (Your LP & Co-Makers' LP)
  const walletsBox = $("v3WalletsGrid");
  if (walletsBox) {
    walletsBox.innerHTML =
      buildUniswapPoolBarHtml(ladder, { privacyMode, dispUsd, dispQty, dispHoojaCompact }) +
      buildMakerSideCardHtml(ladder.primary, { isPartner: false, privacyMode, dispUsd, dispQty, dispHoojaCompact }) +
      buildMakerSideCardHtml(ladder.partner, { isPartner: true, privacyMode, dispUsd, dispQty, dispHoojaCompact });
  }
}

function computeUniswapBaseline(ladder) {
  const sumPos = (positions, key) => (positions || []).reduce((s, p) => s + (Number(p[key]) || 0), 0);
  const sumActiveShare = (positions) =>
    (positions || []).reduce((s, p) => s + (p.status === "IN_RANGE" ? Number(p.activePoolSharePct) || 0 : 0), 0);

  const spot = ladder.spot || {};
  const yourPos = ladder.primary?.positions || [];
  const partnerPos = ladder.partner?.positions || [];

  const extGld = Math.max(0, (spot.lpGld || 0) - sumPos(yourPos, "gldAmount") - sumPos(partnerPos, "gldAmount"));
  const extHooja = Math.max(0, (spot.lpHooja || 0) - sumPos(yourPos, "hoojaAmount") - sumPos(partnerPos, "hoojaAmount"));
  const extUsd = Math.max(0, (spot.lpDepthUsd || 0) - (ladder.primary?.lpTotalUsd || 0) - (ladder.partner?.lpTotalUsd || 0));
  const extTvlPct = spot.lpDepthUsd > 0 ? Math.min(100, (extUsd / spot.lpDepthUsd) * 100) : 0;

  const yourActivePct = Math.min(100, Math.max(0, sumActiveShare(yourPos)));
  const partnerActivePct = Math.min(100 - yourActivePct, Math.max(0, sumActiveShare(partnerPos)));
  const extActivePct = Math.max(0, 100 - yourActivePct - partnerActivePct);

  return { extGld, extHooja, extUsd, extTvlPct, yourActivePct, partnerActivePct, extActivePct };
}

function buildUniswapPoolBarHtml(ladder, { privacyMode, dispUsd, dispQty, dispHoojaCompact }) {
  const u = computeUniswapBaseline(ladder);
  const poolAddr = CONTRACTS.POOL_GLD_HOOJA;
  const partnerName = escapeHtml(ladder.partner?.label || "Co-Maker");
  return `
    <div class="v3-uni-bar">
      <div class="v3-uni-bar-head">
        <div class="v3-uni-bar-title-group">
          <span class="v3-uni-dot"></span>
          <span class="v3-uni-kicker mono">UNISWAP V3 PROTOCOL / EXTERNAL POOL LP POSITIONS</span>
          <span class="v3-uni-pill mono">FULL-RANGE BASELINE · IN RANGE</span>
        </div>
        <a href="${LINKS.explorerAddr(poolAddr)}" target="_blank" rel="noopener" class="v3-wallet-addr mono">Pool ${poolAddr.slice(0, 6)}…${poolAddr.slice(-4)} ↗</a>
      </div>

      <div class="v3-uni-metrics">
        <div class="v3-uni-stat">
          <span class="v3-cell-lbl">Uniswap / External TVL</span>
          <strong class="mono">${dispUsd(u.extUsd)} <span class="v3-uni-sub">(${u.extTvlPct.toFixed(1)}% of pool)</span></strong>
        </div>
        <div class="v3-uni-stat">
          <span class="v3-cell-lbl">Pooled GLD (token0)</span>
          <strong class="mono">${dispQty(u.extGld, 3)} GLD</strong>
        </div>
        <div class="v3-uni-stat">
          <span class="v3-cell-lbl">Pooled HOOJA (token1)</span>
          <strong class="mono">${dispHoojaCompact(u.extHooja)} HOOJA</strong>
        </div>
        <div class="v3-uni-stat">
          <span class="v3-cell-lbl">Active Spot Fee Split (1.00%)</span>
          <strong class="mono">
            <span class="v3-uni-accent">${u.extActivePct.toFixed(1)}% Uni</span> ·
            <span class="acid">${u.yourActivePct.toFixed(1)}% You</span> ·
            <span class="blue">${u.partnerActivePct.toFixed(1)}% ${partnerName}</span>
          </strong>
        </div>
      </div>

      <div class="v3-uni-split-track" title="Active spot fee-share split: Uniswap Baseline ${u.extActivePct.toFixed(1)}% | Your Rungs ${u.yourActivePct.toFixed(1)}% | ${partnerName} ${u.partnerActivePct.toFixed(1)}%">
        <div class="v3-uni-seg-uni" style="width:${u.extActivePct.toFixed(2)}%"></div>
        <div class="v3-uni-seg-yours" style="width:${u.yourActivePct.toFixed(2)}%"></div>
        <div class="v3-uni-seg-partner" style="width:${u.partnerActivePct.toFixed(2)}%"></div>
      </div>
    </div>
  `;
}

function buildElasticHeatmapHtml(ladder) {
  const ec = ladder.elasticCohort;
  if (!ec) return "";
  const pct = (value) => (Number.isFinite(value) ? `${value.toFixed(1)}%` : "∞ (saturated)");
  return `${ec.configuredCount} CONFIGURED · ${ec.liveLpWalletCount} LIVE LP WALLETS · ${ec.activePeers} ACTIVE PEERS · SELL ${pct(ec.sellGridRatioPct)} / ${pct(ec.sellGridCapPct)} · BUY ${pct(ec.buyGridRatioPct)} / ${pct(ec.buyGridCapPct)}`;
}

function buildCorridorHtml(ladder, { privacyMode, dispUsd, dispHoojaCompact }) {
  const { allRungs, spot } = ladder;
  const spotTick = spot.tick;

  // Spectrum coordinate space: Right = Highest MCap (Lowest Tick), Left = Lowest MCap (Highest Tick)
  const tickValues = [spotTick, ...allRungs.flatMap((r) => [r.tickLower, r.tickUpper])];
  const minTick = Math.min(...tickValues) - 400;
  const maxTick = Math.max(...tickValues) + 400;
  const span = Math.max(800, maxTick - minTick);

  // Convert tick -> horizontal % (higher tick = lower MCap = closer to 0% left; lower tick = higher MCap = closer to 100% right)
  const tickToLeftPct = (t) => ((maxTick - t) / span) * 100;

  const spotX = Math.max(1, Math.min(99, tickToLeftPct(spotTick)));
  const spotTagStyle = spotX < 10 ? ' style="left:0;transform:translateX(0)"' : spotX > 90 ? ' style="left:100%;transform:translateX(-100%)"' : "";
  const lowAxisMcap = fmtMcapShort(tickToHoojaUsd(maxTick, spot.gldUsd) * spot.circulatingSupply);
  const highAxisMcap = fmtMcapShort(tickToHoojaUsd(minTick, spot.gldUsd) * spot.circulatingSupply);

  const spectrumBars = allRungs
    .map((r) => {
      const left = Math.max(0, Math.min(98.5, tickToLeftPct(r.tickUpper)));
      const right = Math.max(left + 1.4, Math.min(100, tickToLeftPct(r.tickLower)));
      const width = Math.max(1.4, right - left);
      const cls = `v3-spec-band ${r.side === "primary" ? "yours" : "partner"} ${r.hasOverlap ? "overlap" : ""} ${r.status === "IN_RANGE" ? "in-range" : ""}`;
      const title = `${r.sideLabel} #${r.tokenId}: ${fmtMcapShort(r.mcapLowUsd)} – ${fmtMcapShort(r.mcapHighUsd)} Circ MCap (Ticks [${r.tickLower}, ${r.tickUpper}])`;
      return `
        <div class="${cls}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${escapeHtml(title)}">
          <span class="v3-spec-lbl">#${r.tokenId}</span>
        </div>
      `;
    })
    .join("");

  const spotMarkerHtml = `
    <div class="v3-ladder-spot-row">
      <div class="v3-spot-pill">★ CURRENT SPOT MCAP</div>
      <div class="v3-spot-metrics">
        <strong>${fmtMcapShort(spot.circulatingMcapUsd)} Circ MCap</strong>
        <span class="mono">$${spot.hoojaUsd.toFixed(6)} / HOOJA</span>
        <span class="mono">Tick ${spotTick.toLocaleString()}</span>
        <span class="mono hide-sm">${spot.hoojaPerGld ? Math.round(spot.hoojaPerGld).toLocaleString() : "—"} HOOJA / GLD</span>
      </div>
      <div class="v3-spot-guide">▲ SELL RUNGS ABOVE &nbsp;·&nbsp; ▼ BUY CUSHIONS BELOW</div>
    </div>
  `;

  const ec = ladder.elasticCohort;
  const ecLegendPill = ec
    ? `<span class="mono" style="color:${ec.sellGridOverCap || ec.buyGridOverCap ? "var(--red)" : "var(--muted)"};font-size:10.5px">N=${ec.liveLpWalletCount}/${ec.configuredCount} LIVE · SELL ${Number.isFinite(ec.sellGridRatioPct) ? `${ec.sellGridRatioPct.toFixed(1)}%` : "∞"}/25%</span>`
    : "";
  const partnerLegendTxt = `${escapeHtml(ladder.partner.label)}${ladder.partner.wallets.length > 1 ? ` · ${ladder.partner.wallets.length} Peers` : ""} Rungs (${ladder.partner.activeLpCount})`;
  const headerHtml = `
      <div class="v3-corridor-head">
        <span class="v3-corridor-title">VISUAL MARKET-CAP &amp; TICK CORRIDOR (SORTED HIGHEST MCAP → LOWEST MCAP)</span>
        <div class="v3-legend">
          <span><i class="dot-yours"></i>Your Rungs (${ladder.primary.activeLpCount})</span>
          <span><i class="dot-partner"></i>${partnerLegendTxt}</span>
          <span><i class="dot-spot"></i>Spot (${fmtMcapShort(spot.circulatingMcapUsd)})</span>
          ${ecLegendPill}
        </div>
      </div>
  `;

  if (!allRungs.length) {
    return `
      <div class="v3-corridor-box">
        ${headerHtml}
        ${spotMarkerHtml}
        <div class="chart-empty" style="padding:18px">No active GLD/HOOJA Uniswap V3 rungs currently deployed for the selected wallet(s).</div>
      </div>
    `;
  }

  const rowsHtml = [];
  let spotInserted = false;

  for (const r of allRungs) {
    if (!spotInserted && spotTick < r.tickLower) {
      rowsHtml.push(spotMarkerHtml);
      spotInserted = true;
    }

    const ownerCls = r.side === "primary" ? "yours" : "partner";
    const statusCls = r.statusTone === "sell" ? "st-sell" : r.statusTone === "buy" ? "st-buy" : "st-active";
    const holdingsSummary =
      r.gldAmount > 0.000001 && r.hoojaAmount > 0.01
        ? `${dispHoojaCompact(r.hoojaAmount)} HOOJA + ${privacyMode ? "••••" : r.gldAmount.toFixed(4)} GLD`
        : r.hoojaAmount > 0.01
        ? `${dispHoojaCompact(r.hoojaAmount)} HOOJA`
        : `${privacyMode ? "••••" : r.gldAmount.toFixed(6)} GLD`;

    rowsHtml.push(`
      <div class="v3-rung-row ${ownerCls} ${r.status === "IN_RANGE" ? "is-in-range" : ""} ${r.hasOverlap ? "is-overlap" : ""}">
        <div class="v3-rung-owner">
          <span class="v3-owner-chip ${ownerCls}">${escapeHtml(r.sideLabel)}</span>
          <a href="${LINKS.explorerNfpm(r.tokenId)}" target="_blank" rel="noopener" class="v3-nft-link mono">#${r.tokenId} ↗</a>
        </div>
        <div class="v3-rung-band">
          <strong class="v3-mcap-range">${fmtMcapShort(r.mcapLowUsd)} – ${fmtMcapShort(r.mcapHighUsd)} <span class="v3-mcap-tag">Circ MCap</span></strong>
          <span class="mono v3-tick-sub">$${r.priceLowUsd.toFixed(6)} – $${r.priceHighUsd.toFixed(6)} · Ticks [${r.tickLower.toLocaleString()}, ${r.tickUpper.toLocaleString()}]</span>
        </div>
        <div class="v3-rung-status">
          <span class="v3-status-badge ${statusCls}">${escapeHtml(r.statusLabel)}</span>
          ${r.hasOverlap ? `<span class="v3-status-badge st-warn">OVERLAP #${r.overlapWith.join(",#")}</span>` : ""}
        </div>
        <div class="v3-rung-holdings mono">
          <strong>${dispUsd(r.totalUsd)}</strong>
          <span>${holdingsSummary}</span>
        </div>
      </div>
    `);

    if (!spotInserted && spotTick >= r.tickLower && spotTick < r.tickUpper) {
      rowsHtml.push(spotMarkerHtml);
      spotInserted = true;
    }
  }

  if (!spotInserted) {
    rowsHtml.push(spotMarkerHtml);
  }

  const u = computeUniswapBaseline(ladder);
  const uniRailHtml = `
      <div class="v3-uni-rail" title="Uniswap Protocol / External Full-Range LP covers the entire price curve above your and co-maker concentrated rungs">
        <div class="v3-uni-rail-left mono">
          <span class="v3-uni-dot"></span>
          <strong>UNISWAP FULL-RANGE LP</strong>
          <span>${dispUsd(u.extUsd)} (${u.extTvlPct.toFixed(1)}% TVL)</span>
        </div>
        <div class="v3-uni-rail-right mono">
          <span>${privacyMode ? "••••" : `${u.extGld.toFixed(2)} GLD`} + ${dispHoojaCompact(u.extHooja)} HOOJA</span>
          <strong class="v3-uni-accent">${u.extActivePct.toFixed(1)}% Active Spot Fees</strong>
        </div>
      </div>
  `;

  return `
    <div class="v3-corridor-box">
      ${headerHtml}

      <!-- Proportional Spectrum Strip (Left = Lower MCap / Dip Cushions -> Right = Higher MCap / Sell Ladder) -->
      <div class="v3-spectrum-wrap">
        <div class="v3-spectrum-axis">
          <span>◄ LOWER MCAP (${lowAxisMcap} · Tick ${maxTick.toLocaleString()}) · BUY CUSHIONS</span>
          <span>SELL LADDER · HIGHER MCAP (${highAxisMcap} · Tick ${minTick.toLocaleString()}) ►</span>
        </div>
        ${uniRailHtml}
        <div class="v3-spectrum-track">
          ${spectrumBars}
          <div class="v3-spectrum-spot" style="left:${spotX.toFixed(2)}%" title="Current Spot: ${fmtMcapShort(spot.circulatingMcapUsd)} (Tick ${spotTick})">
            <span class="v3-spectrum-spot-tag"${spotTagStyle}>★ SPOT ${fmtMcapShort(spot.circulatingMcapUsd)}</span>
          </div>
        </div>
      </div>

      <!-- Sorted Interleaved Ladder Stack (Highest MCap at top -> Lowest MCap at bottom) -->
      <div class="v3-ladder-stack">
        ${rowsHtml.join("")}
      </div>
    </div>
  `;
}

function buildMakerSideCardHtml(sideData, { isPartner, privacyMode, dispUsd, dispQty, dispHoojaCompact }) {
  const themeCls = isPartner ? "partner-col" : "yours-col";
  const primaryAddr = sideData.wallets[0] || "";
  const addrHtml =
    sideData.wallets.length > 1
      ? sideData.wallets
          .map((w, i) => {
            const label = isPartner ? `#${i + 2} ${fmtShortAddr(w, privacyMode)}` : fmtShortAddr(w, privacyMode);
            return !privacyMode && !w.toLowerCase().startsWith("0xdemo")
              ? `<a href="${LINKS.explorerAddr(w)}" target="_blank" rel="noopener" class="v3-wallet-addr mono">${escapeHtml(label)} ↗</a>`
              : `<span class="v3-wallet-addr mono">${escapeHtml(label)}</span>`;
          })
          .join(" ")
      : primaryAddr && !primaryAddr.toLowerCase().startsWith("0xdemo") && !privacyMode
      ? `<a href="${LINKS.explorerAddr(primaryAddr)}" target="_blank" rel="noopener" class="v3-wallet-addr mono">${escapeHtml(fmtShortAddr(primaryAddr, false))} ↗</a>`
      : `<span class="v3-wallet-addr mono">${escapeHtml(fmtShortAddr(primaryAddr, privacyMode))}</span>`;

  if (isPartner && !sideData.configured) {
    return `
      <div class="v3-maker-col ${themeCls}">
        <div class="v3-maker-head">
          <div>
            <span class="v3-col-kicker">${escapeHtml(sideData.label.toUpperCase())}</span>
            <h3 class="v3-col-title">CO-MAKER WALLET NOT SET</h3>
          </div>
        </div>
        <div class="chart-empty" style="padding:28px 18px">
          Paste a partner / co-maker Robinhood Chain wallet address in the bar above (or set <code>PARTNER_WALLET</code> in local <code>.env</code>) to monitor their loose balances &amp; live V3 rungs every 5 seconds.
        </div>
      </div>
    `;
  }

  const posCardsHtml = sideData.positions.length
    ? sideData.positions
        .map((p) => {
          const statusCls = p.statusTone === "sell" ? "st-sell" : p.statusTone === "buy" ? "st-buy" : "st-active";
          const shareText =
            p.status === "IN_RANGE"
              ? `${p.activePoolSharePct.toFixed(2)}% Active L (${p.tvlSharePct.toFixed(2)}% TVL)`
              : `0% Active · ${p.entryActiveSharePct.toFixed(1)}% L on entry (${p.tvlSharePct.toFixed(2)}% TVL)`;

          const hasFees = p.feeGld > 0 || p.feeHooja > 0;
          const feesDetail = privacyMode
            ? hasFees
              ? "Accruing 1% fees"
              : "0 accrued"
            : hasFees
            ? `+${fmtTokenExact(p.feeHooja, 2)} HOOJA · +${p.feeGld.toFixed(6)} GLD (${fmtUsd(p.feesUsd)})`
            : `0.00 HOOJA · 0.000000 GLD ($0.00)`;

          return `
            <article class="v3-pos-card ${isPartner ? "partner" : "yours"} ${p.status === "IN_RANGE" ? "in-range" : ""}">
              <div class="v3-pos-top">
                <div class="v3-pos-id-group">
                  <a href="${LINKS.explorerNfpm(p.tokenId)}" target="_blank" rel="noopener" class="v3-pos-id mono">V3 NFT #${p.tokenId} ↗</a>
                  <span class="v3-fee-pill mono">${p.feePctLabel}</span>
                  ${isPartner && p.peerTag ? `<span class="v3-fee-pill mono">PEER ${escapeHtml(p.peerTag)} · ${escapeHtml(fmtShortAddr(p.owner, privacyMode))}</span>` : ""}
                </div>
                <div class="v3-pos-badges">
                  <span class="v3-status-badge ${statusCls}">${escapeHtml(p.statusLabel)}</span>
                  <strong class="v3-pos-usd mono">${dispUsd(p.totalUsd)}</strong>
                </div>
              </div>

              <div class="v3-pos-band-grid">
                <div class="v3-band-cell">
                  <span class="v3-cell-lbl">Band Circ MCap</span>
                  <strong class="v3-cell-val">${fmtMcapShort(p.mcapLowUsd)} – ${fmtMcapShort(p.mcapHighUsd)}</strong>
                  <span class="v3-cell-sub mono">${fmtMcapShort(p.fdvLowUsd)} – ${fmtMcapShort(p.fdvHighUsd)} FDV</span>
                </div>
                <div class="v3-band-cell">
                  <span class="v3-cell-lbl">HOOJA USD Range</span>
                  <strong class="v3-cell-val mono">$${p.priceLowUsd.toFixed(6)} – $${p.priceHighUsd.toFixed(6)}</strong>
                  <span class="v3-cell-sub mono">Ticks [${p.tickLower.toLocaleString()}, ${p.tickUpper.toLocaleString()}]</span>
                </div>
              </div>

              <div class="v3-fill-wrap">
                <div class="v3-fill-meta mono">
                  <span>CONVERSION / FILL STATUS</span>
                  <span>${escapeHtml(p.fillCaption)}</span>
                </div>
                <div class="v3-fill-track">
                  <div class="v3-fill-bar ${p.statusTone}" style="width:${p.status === "IN_RANGE" ? p.fillPct.toFixed(1) : "100"}%"></div>
                </div>
              </div>

              <div class="v3-pos-amounts">
                <div class="v3-amt-box">
                  <span class="v3-cell-lbl">In Position: GLD (token0)</span>
                  <strong class="mono">${dispQty(p.gldAmount, 6)} GLD</strong>
                  <span class="v3-cell-sub mono">${dispUsd(p.gldValueUsd)}</span>
                </div>
                <div class="v3-amt-box">
                  <span class="v3-cell-lbl">In Position: HOOJA (token1)</span>
                  <strong class="mono">${dispQty(p.hoojaAmount, 2)} HOOJA</strong>
                  <span class="v3-cell-sub mono">${dispUsd(p.hoojaValueUsd)}</span>
                </div>
              </div>

              <div class="v3-pos-foot mono">
                <div><span class="v3-foot-lbl">Pool Share:</span> <strong>${escapeHtml(shareText)}</strong></div>
                <div class="${hasFees ? "v3-fees-hi" : ""}"><span class="v3-foot-lbl">Uncollected 1% Fees:</span> <strong>${escapeHtml(feesDetail)}</strong></div>
              </div>
            </article>
          `;
        })
        .join("")
    : `<div class="v3-empty-positions">
         <strong>0 Active GLD/HOOJA V3 Positions</strong>
         <span>Loose wallet balances above (${dispHoojaCompact(sideData.looseHooja)} HOOJA · ${privacyMode ? "••••" : sideData.looseEth.toFixed(5)} ETH) are live — new V3 rungs appear here automatically within 5 seconds of minting!</span>
       </div>`;

  return `
    <div class="v3-maker-col ${themeCls}">
      <div class="v3-maker-head">
        <div class="v3-maker-title-wrap">
          <span class="v3-col-kicker">${isPartner ? "COORDINATED CO-MAKER" : "PRIMARY PORTFOLIO MAKER"}</span>
          <div class="v3-col-name-row">
            <h3 class="v3-col-title">${escapeHtml(sideData.label.toUpperCase())}</h3>
            ${addrHtml}
          </div>
        </div>
        <div class="v3-active-count-pill mono">
          ${sideData.activeLpCount} ACTIVE LP${sideData.activeLpCount === 1 ? "" : "S"} · ${dispUsd(sideData.lpTotalUsd)}
        </div>
      </div>

      <!-- Loose Wallet + Deployed V3 LP Summary Strip -->
      <div class="v3-wallet-strip">
        <div class="v3-ws-item highlight">
          <span class="v3-cell-lbl">V3 LP Deployed</span>
          <strong class="mono">${dispUsd(sideData.lpTotalUsd)}</strong>
          <span class="v3-cell-sub mono">${sideData.activeLpCount} active · +${dispUsd(sideData.lpFeesUsd)} fees</span>
        </div>
        <div class="v3-ws-item">
          <span class="v3-cell-lbl">Loose $HOOJA</span>
          <strong class="mono">${dispHoojaCompact(sideData.looseHooja)}</strong>
          <span class="v3-cell-sub mono">${dispUsd(sideData.looseHoojaUsd)} ready</span>
        </div>
        <div class="v3-ws-item">
          <span class="v3-cell-lbl">Loose GLD</span>
          <strong class="mono">${dispQty(sideData.looseGld, 4)} GLD</strong>
          <span class="v3-cell-sub mono">${dispUsd(sideData.looseGldUsd)}</span>
        </div>
        <div class="v3-ws-item">
          <span class="v3-cell-lbl">ETH Gas</span>
          <strong class="mono">${privacyMode ? "••••" : sideData.looseEth.toFixed(5)} ETH</strong>
          <span class="v3-cell-sub mono">${dispUsd(sideData.looseEthUsd)}</span>
        </div>
      </div>

      <div class="v3-pos-list">
        ${posCardsHtml}
      </div>
    </div>
  `;
}
