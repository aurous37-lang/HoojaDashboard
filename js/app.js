/**
 * Hooja Community Portfolio & P&L Dashboard — Main Application Controller
 */

import {
  PUBLIC_RPCS,
  RARITY_TIERS,
  STAKING_TIERS,
  LINKS,
  STORAGE_KEYS,
  BUNDLED_HOOJAS,
} from "./config.js";
import { RpcClient, detectLocalProxy } from "./rpc.js";
import {
  normalizeWallets,
  fetchLiveMarket,
  fetchOpenSeaStats,
  loadRarityCatalog,
  resolveHoojaImageUrl,
  scanPortfolio,
  computeMetrics,
  buildDemoPortfolio,
  clearWalletCaches,
} from "./engine.js";
import {
  fmtUsd,
  fmtHooja,
  fmtPct,
  renderTokenTimelineChart,
  renderStakingChart,
  renderAllocationRing,
} from "./charts.js";
import { renderFlexCardCanvas } from "./flexcard.js";
import {
  fetchCoordinatedV3Ladder,
  buildDemoV3Ladder,
  renderCoordinatedV3Ladder,
} from "./v3ladder.js";

const $ = (id) => document.getElementById(id);

const state = {
  localProxy: { available: false, localRpc: false, proxyUrl: null, partnerWallet: null, partnerLabel: "Partner Maker" },
  settings: loadSettings(),
  partnerConfig: loadJson(STORAGE_KEYS.PARTNER_CONFIG, { walletOverride: null, labelOverride: null, cleared: false }),
  nftOverrides: loadJson(STORAGE_KEYS.NFT_OVERRIDES, {}),
  prizedNftId: loadJson(STORAGE_KEYS.PRIZED_NFT, null),
  rarityCatalog: null,
  liveMarket: null,
  openSeaStats: null,
  portfolio: null,
  v3Ladder: null,
  scanGen: 0,
  privacyMode: false,
  nftValMode: "anvil_sell",
  nftSort: "prized",
  ledgerFilter: "ALL",
  ledgerSearch: "",
  ledgerShowAll: false,
  scanAbort: null,
  editingCostTokenId: null,
};

function getPrimaryKey(wallets) {
  return normalizeWallets(wallets).slice().sort().join(",");
}

function clearV3Ladder() {
  state.v3Ladder = null;
  for (const id of [
    "v3OverlapBadge", "v3PollStatus", "v3CombinedUsd", "v3CombinedSub", "v3SpotMcap", "v3SpotTick",
    "v3CombinedFees", "v3CombinedFeesSub", "v3PoolDepth", "v3PoolShareSub",
    "v3CorridorContainer", "v3WalletsGrid",
  ]) {
    const el = $(id);
    if (el) el.textContent = "";
  }
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

function loadSettings() {
  const saved = loadJson(STORAGE_KEYS.SETTINGS, {});
  return {
    rpcMode: saved.rpcMode || "auto", // 'auto' | 'local' | url | 'custom'
    customRpcUrl: saved.customRpcUrl || "",
    openseaKey: saved.openseaKey || "",
    explorerKey: saved.explorerKey || "",
    customNftFloor: saved.customNftFloor || "",
  };
}

function saveSettings() {
  saveJson(STORAGE_KEYS.SETTINGS, state.settings);
}

function getActiveRpcConfig() {
  const s = state.settings;
  if ((s.rpcMode === "local" || s.rpcMode === "auto") && state.localProxy.localRpc) {
    return {
      url: state.localProxy.proxyUrl,
      historyLogsUrl: state.localProxy.publicProxyUrl || PUBLIC_RPCS[0].url,
      historyMaxLogSpan: 9_500_000,
      label: "Local Node + Fast Index (4663)",
      isLocal: true,
      maxLogSpan: 60_000,
      concurrency: 8,
    };
  }
  if (s.rpcMode === "custom" && s.customRpcUrl) {
    const isLoc = /127\.0\.0\.1|localhost/i.test(s.customRpcUrl);
    return {
      url: s.customRpcUrl,
      historyLogsUrl: isLoc ? (state.localProxy.publicProxyUrl || PUBLIC_RPCS[0].url) : null,
      historyMaxLogSpan: 9_500_000,
      label: "Custom RPC",
      isLocal: isLoc,
      maxLogSpan: isLoc ? 60_000 : 4_000_000,
      concurrency: isLoc ? 6 : 4,
    };
  }
  const match = PUBLIC_RPCS.find((p) => p.url === s.rpcMode) || PUBLIC_RPCS[0];
  return {
    url: match.url,
    label: match.label.replace(/ \(Recommended\)/, ""),
    isLocal: false,
    maxLogSpan: match.maxLogSpan,
    concurrency: match.concurrency,
  };
}

function makeRpc() {
  const cfg = getActiveRpcConfig();
  return new RpcClient(cfg.url, cfg);
}

function updateRpcBadge() {
  const cfg = getActiveRpcConfig();
  const badge = $("rpcBadge");
  $("rpcBadgeText").textContent = cfg.label;
  badge.classList.toggle("local-active", cfg.isLocal);
}

/**
 * Display helper respecting Privacy Mode
 */
function dispUsd(v, signed = false) {
  if (state.privacyMode) return "••••";
  return fmtUsd(v, signed);
}

function dispHooja(v, compact = false) {
  if (state.privacyMode) return "••••";
  return fmtHooja(v, compact);
}

function updateMarketTicker(m) {
  if (!m) return;
  $("tickPrice").textContent = `$${m.hoojaUsd.toFixed(6)}`;
  $("tickMcap").textContent = fmtUsd(m.circulatingMcapUsd);
  $("tickAnvil").textContent = fmtUsd(m.anvilSellUsd);
  $("tickLp").textContent = fmtUsd(m.lpDepthUsd);
  $("tickBurned").textContent = `${fmtHooja(m.totalBurned, true)} (${((m.totalBurned / 2e9) * 100).toFixed(1)}%)`;
  $("scanBlockInfo").textContent = `Block #${m.headBlock.toLocaleString()}`;
}

function setProgress(show, pct = 0, text = "", sub = "") {
  const panel = $("progressPanel");
  panel.hidden = !show;
  if (show) {
    $("progressFill").style.width = `${Math.max(2, Math.min(100, pct))}%`;
    if (text) $("progressText").textContent = text;
    if (sub) $("progressSub").textContent = sub;
  }
}

function showError(msg) {
  const el = $("errorBanner");
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
  } else {
    el.hidden = false;
    el.textContent = msg;
  }
}

/**
 * Pick the featured "Prized Hooja" for Hero & Flex Card
 * Priority: user's starred Hooja -> #1118 if held -> rarest held Hooja -> #1118 default mascot
 */
function pickPrizedNft(portfolio) {
  const held = portfolio?.heldNfts || [];
  if (state.prizedNftId) {
    const starred = held.find((n) => n.tokenId === Number(state.prizedNftId));
    if (starred) return starred;
  }
  const jester = held.find((n) => n.tokenId === 1118);
  if (jester) return jester;
  if (held.length) {
    return [...held].sort((a, b) => (a.rarity?.osRank ?? 9999) - (b.rarity?.osRank ?? 9999))[0];
  }
  return null;
}

/**
 * Recompute summary immediately when user toggles NFT valuation mode, edits manual cost overrides, or V3 LP updates
 */
function recomputeSummaryOnly() {
  if (!state.portfolio) return;
  const p = state.portfolio;
  const customFloor = Number($("customFloorInput").value || state.settings.customNftFloor || 0);
  const v3Primary =
    state.v3Ladder && state.v3Ladder.snapshotComplete !== false && Boolean(state.v3Ladder.isDemo) === Boolean(p.isDemo) &&
    (p.isDemo || state.v3Ladder.primaryKey === getPrimaryKey(p.wallets))
      ? state.v3Ladder.primary : null;
  p.summary = computeMetrics({
    events: p.events,
    heldNfts: p.heldNfts,
    soldNfts: p.soldNfts,
    liveMarket: p.liveMarket,
    liveHoojaBalance: p.summary.liveHoojaBalance,
    liveEthBalance: p.summary.liveEthBalance,
    totalPendingHooja: p.summary.pendingHooja,
    totalStakedCount: p.summary.totalStakedCount,
    totalStakedWeight: p.summary.totalStakedWeight,
    v3PrimarySummary: v3Primary,
    nftOverrides: state.nftOverrides,
    nftValuationMode: state.nftValMode,
    customNftFloorUsd: customFloor > 0 ? customFloor : null,
    openSeaStats: state.openSeaStats,
  });
}

function recomputeAndRender() {
  if (!state.portfolio) return;
  recomputeSummaryOnly();
  renderDashboard();
}

function getActivePartnerConfig() {
  const hash = parseHashParams();
  const pc = state.partnerConfig || {};
  const raw =
    hash.partner ||
    (pc.cleared ? "" : pc.walletOverride !== null && pc.walletOverride !== undefined ? pc.walletOverride : state.localProxy.partnerWallet || "");
  const label = (pc.labelOverride || state.localProxy.partnerLabel || "Partner Maker").trim() || "Partner Maker";
  const wallets = normalizeWallets(raw).slice(0, 5);
  return { wallets, wallet: wallets.join(", "), label };
}

/**
 * Lightweight flicker-free update of Hero & Token KPI text nodes + Allocation Donut during 5s V3 Multicall polls
 */
function updateSummaryBindingsOnly() {
  const p = state.portfolio;
  if (!p) return;
  const s = p.summary;

  const isHouseMoney = s.soldUsd > s.boughtUsd && s.boughtUsd > 0;
  $("houseMoneyPill").hidden = !isHouseMoney;

  const pnlEl = $("heroCombinedPnl");
  pnlEl.textContent = state.privacyMode ? fmtPct(s.combinedRoiPct, true) : fmtUsd(s.combinedPnlUsd, true);
  pnlEl.className = `hero-big-val ${s.combinedPnlUsd >= 0 ? "pos" : "neg"}`;

  const roiEl = $("heroCombinedRoi");
  roiEl.textContent = state.privacyMode ? "PRIVACY ON" : `${fmtPct(s.combinedRoiPct, true)} ROI`;
  roiEl.className = `hero-roi-badge ${s.combinedPnlUsd >= 0 ? "" : "neg-badge"}`;

  if (s.netCashExtractedUsd > 0) {
    $("heroFormulaMain").innerHTML = `Net Worth (<strong id="heroNetWorth">${dispUsd(s.totalNetWorthUsd)}</strong>) + Net Cash Extracted (<strong id="heroNetOutOfPocket">${dispUsd(s.netCashExtractedUsd)}</strong>) · <span style="color:var(--acid)">$0 Out-of-Pocket</span>`;
  } else {
    $("heroFormulaMain").innerHTML = `Net Worth (<strong id="heroNetWorth">${dispUsd(s.totalNetWorthUsd)}</strong>) − Net Out-of-Pocket (<strong id="heroNetOutOfPocket">${dispUsd(s.netOutOfPocketUsd)}</strong>)`;
  }

  const htPnl = $("heroTokenPnl");
  htPnl.textContent = state.privacyMode ? fmtPct(s.tokenRoiPct, true) : fmtUsd(s.tokenTotalPnlUsd, true);
  htPnl.className = `sk-val ${s.tokenTotalPnlUsd >= 0 ? "pos" : "neg"}`;

  $("heroV3Lp").textContent = dispUsd(s.v3LpTotalUsd || 0);
  $("heroV3LpNote").textContent =
    s.v3LpCount > 0
      ? `${s.v3LpCount} rung${s.v3LpCount > 1 ? "s" : ""} · ${dispHooja(s.v3LpHooja, true)} HOOJA + ${state.privacyMode ? "••••" : s.v3LpGld.toFixed(3)} GLD`
      : "0 active rungs";

  if (state.privacyMode) {
    $("allocationRingBox").innerHTML = `<div class="donut-box"><div style="padding:28px 18px;text-align:center;font-family:var(--font-mono);font-size:11.5px;color:var(--muted)">ALLOCATION HIDDEN<br/>IN PRIVACY MODE</div></div>`;
  } else {
    renderAllocationRing($("allocationRingBox"), s);
  }

  $("tokBal").textContent = `${dispHooja(s.liveHoojaBalance, true)} HOOJA`;
  $("tokBalUsd").textContent =
    s.v3LpTotalUsd > 0
      ? `${dispUsd(s.currentHoojaUsd)} loose + ${dispUsd(s.v3LpTotalUsd)} V3 LP`
      : `${dispUsd(s.currentHoojaUsd)} live`;

  const trEl = $("tokRealizedPnl");
  trEl.textContent = dispUsd(s.tokenRealizedPnlUsd, true);
  trEl.className = `kpi-val ${s.tokenRealizedPnlUsd >= 0 ? "pos" : "neg"}`;
  $("tokUnrealizedPnl").textContent = `Unrealized: ${dispUsd(s.tokenUnrealizedPnlUsd, true)}`;

  const tnEl = $("tokNetPnl");
  tnEl.textContent = state.privacyMode ? fmtPct(s.tokenRoiPct, true) : fmtUsd(s.tokenTotalPnlUsd, true);
  tnEl.className = `kpi-val ${s.tokenTotalPnlUsd >= 0 ? "pos" : "neg"}`;
  $("tokNetRoi").textContent = `${fmtPct(s.tokenRoiPct, true)} ROI`;
}

/**
 * Render all dashboard panels from state.portfolio
 */
function renderDashboard() {
  const p = state.portfolio;
  if (!p) return;

  $("welcomeStage").hidden = true;
  $("dashboardContent").hidden = false;
  $("demoBanner").hidden = !p.isDemo;
  $("btnOpenFlex").disabled = false;

  const s = p.summary;

  // 1. HERO COMBINED P&L BANNER + SUMMARY KPIs & ALLOCATION DONUT
  const wLabel =
    p.wallets.length === 1
      ? `${p.wallets[0].slice(0, 6)}…${p.wallets[0].slice(-4)}`
      : `${p.wallets.length} Wallets Combined`;
  $("activeWalletChip").textContent = wLabel;

  updateSummaryBindingsOnly();

  $("heroPeakCapital").textContent = dispUsd(s.peakNetCapitalUsd);
  $("heroRealizedSales").textContent = dispUsd(s.totalRealizedProceedsUsd);
  $("heroCapitalIn").textContent = dispUsd(s.totalGrossBuyVolumeUsd ?? s.totalCapitalInvestedUsd);
  $("heroTokenNote").textContent = `${s.buyCount} buys · ${s.sellCount} sells`;

  const hnPnl = $("heroNftPnl");
  hnPnl.textContent = state.privacyMode ? fmtPct(s.nftRoiPct, true) : fmtUsd(s.nftTotalPnlUsd, true);
  hnPnl.className = `sk-val ${s.nftTotalPnlUsd >= 0 ? "pos" : "neg"}`;
  $("heroNftNote").textContent = `${s.heldNftCount} held · ${s.activeNftSourceLabel}`;

  $("heroStakingClaimed").textContent = `${fmtHooja(s.claimedHooja, true)} HOOJA`;
  $("heroStakingNote").textContent = state.privacyMode ? `${s.claimCount} claims` : `${fmtUsd(s.claimedLiveUsd)} live (${fmtUsd(s.claimedHistUsd)} @ claim)`;

  $("heroPending").textContent = `${fmtHooja(s.pendingHooja, true)} HOOJA`;
  $("heroPendingNote").textContent = state.privacyMode ? `${s.totalStakedWeight.toFixed(2)}x weight` : `${fmtUsd(s.pendingUsd)} ready now`;

  // Prized Mascot Card in Hero
  const prized = pickPrizedNft(p);
  const prizedId = prized ? prized.tokenId : 1118;
  $("prizedTag").textContent = prizedId === 1118 ? "★ PRIZED JESTER #1118" : `★ PRIZED HOOJA #${prizedId}`;
  $("prizedTitle").textContent = `Hooja #${prizedId}`;
  const r = prized?.rarity;
  $("prizedSub").textContent = r?.osRank
    ? `${r.tier} · Rank #${r.osRank} / 3,333`
    : prized
    ? `Staked: ${prized.staked ? prized.tierName : "No"}`
    : "Community Mascot · #371";
  resolveHoojaImageUrl(prizedId).then((src) => {
    $("prizedMascotImg").src = src;
  });

  // 2. $HOOJA TOKEN P&L
  $("tokBoughtUsd").textContent = dispUsd(s.boughtUsd);
  $("tokBoughtQty").textContent = `${dispHooja(s.boughtHooja, true)} HOOJA (${s.buyCount} buys)`;
  $("tokAvgEntry").textContent = s.avgBuyPrice > 0 ? `$${s.avgBuyPrice.toFixed(6)}` : "—";
  $("tokAvgFdv").textContent = s.avgBuyFdv > 0 ? `${fmtUsd(s.avgBuyFdv)} avg FDV` : "No buys";
  $("tokSoldUsd").textContent = dispUsd(s.soldUsd);
  $("tokSoldQty").textContent = `${dispHooja(s.soldHooja, true)} HOOJA (${s.sellCount} sells)`;

  renderTokenTimelineChart($("tokenTimelineChart"), s.timeline);

  // 3. ANVIL SOFT-STAKING REWARDS
  $("stkClaimedHooja").textContent = `${fmtHooja(s.claimedHooja)} HOOJA`;
  $("stkClaimedUsd").textContent = state.privacyMode
    ? `${s.claimCount} on-chain claims`
    : `${fmtUsd(s.claimedLiveUsd)} live · ${fmtUsd(s.claimedHistUsd)} @ claim`;
  $("stkPendingHooja").textContent = `${fmtHooja(s.pendingHooja)} HOOJA`;
  $("stkPendingUsd").textContent = state.privacyMode ? "Streaming live" : `${fmtUsd(s.pendingUsd)} ready to claim`;
  $("stkCountWeight").textContent = `${s.totalStakedCount} / ${s.heldNftCount} (${s.totalStakedWeight.toFixed(2)}x)`;
  $("stkClaimsMeta").textContent = `${s.claimCount} claims · ${s.stakeActCount} tier activations`;
  $("stkBurnHooja").textContent = `${fmtHooja(s.stakeBurnHooja, true)} HOOJA`;
  const recoupStr = s.stakingTokenRecoupPct != null ? `${s.stakingTokenRecoupPct.toFixed(1)}% token recouped` : "No burn fees";
  $("stkRecoupSub").textContent = state.privacyMode
    ? recoupStr
    : `${recoupStr} · ${fmtUsd(s.stakeBurnHistUsd)} burn + ${fmtUsd(s.stakeEthFeeUsd)} ETH`;

  // Staking Tier Breakdown Chips
  const tierCounts = new Map();
  for (const n of p.heldNfts) {
    if (n.staked) {
      tierCounts.set(n.tierId, (tierCounts.get(n.tierId) || 0) + 1);
    }
  }
  const tierHtml = [];
  for (const t of [...STAKING_TIERS].reverse()) {
    const cnt = tierCounts.get(t.id) || 0;
    if (cnt > 0) {
      tierHtml.push(
        `<span class="tier-pill" style="border-color:${t.color}66;color:${t.color}"><span>${cnt}×</span> ${t.short} <span>(${t.weight.toFixed(2)}x)</span></span>`
      );
    }
  }
  const unstaked = s.heldNftCount - s.totalStakedCount;
  if (unstaked > 0) {
    tierHtml.push(`<span class="tier-pill" style="color:var(--muted)">${unstaked}× UNSTAKED</span>`);
  }
  if (!tierHtml.length) {
    tierHtml.push(`<span class="tier-pill" style="color:var(--muted)">No staked Hoojas in this wallet</span>`);
  }
  $("stkTierBreakdown").innerHTML = tierHtml.join("");

  renderStakingChart($("stakingChart"), s.stakingTimeline, s.pendingHooja);

  // 4. HOOJA NFT VAULT & RARITY
  $("btnModeOS").textContent = s.osFloorUsd ? `OpenSea (${fmtUsd(s.osFloorUsd)})` : "OpenSea Floor";
  $("btnModeOS").title = s.osFloorUsd
    ? `Live OpenSea Floor: ${fmtUsd(s.osFloorUsd)}`
    : "Add an optional OpenSea API key in Settings to fetch live OpenSea floor";

  $("nftHeldCount").textContent = String(s.heldNftCount);
  $("nftValuationLabel").textContent = s.activeNftSourceLabel;
  $("nftCostBasis").textContent = dispUsd(s.heldNftCostUsd);
  $("nftAvgCost").textContent = s.heldNftCount ? `Avg ${dispUsd(s.heldNftCostUsd / s.heldNftCount)} / Hooja` : "—";
  $("nftCurrentVal").textContent = dispUsd(s.heldNftValueUsd);
  $("nftPerUnitVal").textContent = `${fmtUsd(s.activeNftPriceUsd)} / Hooja`;

  const nrEl = $("nftRealizedPnl");
  nrEl.textContent = dispUsd(s.nftRealizedPnlUsd, true);
  nrEl.className = `kpi-val ${s.nftRealizedPnlUsd >= 0 ? "pos" : "neg"}`;
  $("nftSoldCountSub").textContent = `${s.soldNftCount} sold`;

  const ntEl = $("nftTotalPnl");
  ntEl.textContent = state.privacyMode ? fmtPct(s.nftRoiPct, true) : fmtUsd(s.nftTotalPnlUsd, true);
  ntEl.className = `kpi-val ${s.nftTotalPnlUsd >= 0 ? "pos" : "neg"}`;
  $("nftTotalRoi").textContent = `${fmtPct(s.nftRoiPct, true)} ROI`;

  renderNftGallery(p.heldNfts, prizedId);
  renderSoldNfts(p.soldNfts);

  // 5. LEDGER
  renderLedger(p.events);

  // 6. UNISWAP V3 LIQUIDITY & COORDINATED MAKER LADDER
  if (state.v3Ladder) {
    renderCoordinatedV3Ladder(state.v3Ladder, {
      privacyMode: state.privacyMode,
      partnerInputEl: $("partnerWalletInput"),
      partnerLabel: getActivePartnerConfig().label,
    });
  }
}

function renderNftGallery(nfts, prizedId) {
  const grid = $("nftGrid");
  if (!nfts.length) {
    grid.innerHTML = `<div class="chart-empty" style="grid-column:1/-1">No Hooja NFTs currently held in this wallet. <a href="${LINKS.anvilMarket}" target="_blank" rel="noopener">Browse the Anvil Vault ↗</a></div>`;
    return;
  }

  const sorted = [...nfts].sort((a, b) => {
    if (state.nftSort === "prized") {
      if (a.tokenId === prizedId) return -1;
      if (b.tokenId === prizedId) return 1;
      return (a.rarity?.osRank ?? 9999) - (b.rarity?.osRank ?? 9999);
    }
    if (state.nftSort === "rarity") return (a.rarity?.osRank ?? 9999) - (b.rarity?.osRank ?? 9999);
    if (state.nftSort === "pnl") return b.unrealizedPnlUsd - a.unrealizedPnlUsd;
    if (state.nftSort === "tier") return (b.weight || 0) - (a.weight || 0) || a.tokenId - b.tokenId;
    return a.tokenId - b.tokenId;
  });

  grid.innerHTML = sorted
    .map((n) => {
      const r = n.rarity;
      const tierName = r?.tier || "Common";
      const tm = RARITY_TIERS[tierName] || RARITY_TIERS.Common;
      const isPrized = n.tokenId === prizedId;
      const imgInit = BUNDLED_HOOJAS.has(n.tokenId) ? `./assets/hoojas/hooja-${n.tokenId}.webp` : `./assets/hoojas/hooja-1118.webp`;
      const pnlClass = n.unrealizedPnlUsd >= 0 ? "pos" : "neg";

      const traitsHtml = (r?.traits || [])
        .map((tr) => {
          const trm = RARITY_TIERS[tr.tier] || RARITY_TIERS.Common;
          const pctStr = tr.pct != null ? `${tr.pct.toFixed(1)}%` : "";
          return `<span class="trait-chip" style="border-color:${trm.border}"><span class="trait-cat">${tr.label}:</span><span class="trait-val">${escapeHtml(tr.value)}</span>${pctStr ? `<span class="trait-pct" style="color:${trm.color}">${pctStr}</span>` : ""}</span>`;
        })
        .join("");

      const stakeRibbon = n.staked
        ? `<div class="nft-stake-ribbon" style="border-color:${n.tierColor}66"><span style="color:${n.tierColor};font-weight:700">⚡ ${n.tierName.toUpperCase()} (${n.weight.toFixed(2)}x)</span><span class="acid">+${fmtHooja(n.pendingHooja)}</span></div>`
        : `<div class="nft-stake-ribbon"><span style="color:var(--muted)">NOT STAKED</span><a href="https://hooja.fun/trade/staking" target="_blank" rel="noopener">Stake ↗</a></div>`;

      return `
        <article class="nft-card ${isPrized ? "is-prized" : ""}">
          <div class="nft-art-wrap">
            <img src="${imgInit}" data-hooja-img="${n.tokenId}" alt="Hooja #${n.tokenId}" loading="lazy" />
            <button type="button" class="nft-star-btn ${isPrized ? "starred" : ""}" data-star-id="${n.tokenId}" title="Feature as Prized Hooja on Hero &amp; Flex Card">
              ${isPrized ? "★ PRIZED" : "☆ Star"}
            </button>
            <span class="nft-rank-badge" style="color:${tm.color};background:rgba(9,12,13,0.82);border-color:${tm.border}">
              ${r?.osRank ? `#${r.osRank} / 3,333` : tierName}
            </span>
            ${stakeRibbon}
          </div>
          <div class="nft-body">
            <div class="nft-title-row">
              <a href="${LINKS.openseaItem(n.tokenId)}" target="_blank" rel="noopener" class="nft-name" style="color:var(--bone)">Hooja #${n.tokenId}</a>
              <span class="tier-chip" style="color:${tm.color};background:${tm.bg};border-color:${tm.border}">${tierName}</span>
            </div>
            <div class="trait-grid">${traitsHtml || `<span class="trait-chip">Metadata loading…</span>`}</div>
            <div class="nft-fin">
              <div class="nf-col">
                <span class="nf-lbl">Cost ${n.isCostOverridden ? "*" : ""}<button type="button" class="edit-cost-btn" data-edit-cost="${n.tokenId}" title="Edit cost basis">✎</button></span>
                <span class="nf-val">${dispUsd(n.effectiveCostUsd)}</span>
              </div>
              <div class="nf-col">
                <span class="nf-lbl">Value</span>
                <span class="nf-val">${dispUsd(n.currentValueUsd)}</span>
              </div>
              <div class="nf-col">
                <span class="nf-lbl">P&amp;L</span>
                <span class="nf-val ${pnlClass}">${state.privacyMode ? (n.unrealizedPnlPct != null ? fmtPct(n.unrealizedPnlPct) : "FREE") : fmtUsd(n.unrealizedPnlUsd, true)}</span>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  // Lazy-resolve IPFS images for non-bundled Hoojas
  for (const n of sorted) {
    if (!BUNDLED_HOOJAS.has(n.tokenId)) {
      resolveHoojaImageUrl(n.tokenId).then((url) => {
        const img = grid.querySelector(`img[data-hooja-img="${n.tokenId}"]`);
        if (img) img.src = url;
      });
    }
  }
}

function renderSoldNfts(soldNfts) {
  const box = $("soldNftsBox");
  if (!soldNfts || !soldNfts.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $("soldNftsSummary").textContent = `Sold / Transferred Out Hoojas (${soldNfts.length})`;
  $("soldNftsTable").innerHTML = `
    <table class="ledger-table" style="margin-top:10px">
      <thead><tr><th>Hooja</th><th>Date</th><th>Source</th><th class="num">Cost</th><th class="num">Proceeds</th><th class="num">Realized P&amp;L</th><th>Tx</th></tr></thead>
      <tbody>
        ${soldNfts
          .map(
            (s) => `
          <tr>
            <td><strong>Hooja #${s.tokenId}</strong></td>
            <td class="mono">${new Date(s.soldAt * 1000).toLocaleDateString()}</td>
            <td>${escapeHtml(s.soldSource || "Sale")}</td>
            <td class="num">${dispUsd(s.acquiredCostUsd)}</td>
            <td class="num">${dispUsd(s.soldProceedsUsd)}</td>
            <td class="num ${s.realizedPnlUsd >= 0 ? "pos" : "neg"}">${dispUsd(s.realizedPnlUsd, true)}</td>
            <td class="mono"><a href="${LINKS.explorerTx(s.soldTx)}" target="_blank" rel="noopener">${s.soldTx.slice(0, 10)}… ↗</a></td>
          </tr>`
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function renderLedger(events) {
  const counts = { ALL: events.length, TOKEN_BUY: 0, TOKEN_SELL: 0, STAKE_CLAIM: 0, STAKE_ACTIVATE: 0, NFT: 0 };
  for (const e of events) {
    if (e.category === "TOKEN_BUY") counts.TOKEN_BUY++;
    else if (e.category === "TOKEN_SELL") counts.TOKEN_SELL++;
    else if (e.category === "STAKE_CLAIM") counts.STAKE_CLAIM++;
    else if (e.category === "STAKE_ACTIVATE") counts.STAKE_ACTIVATE++;
    else if (/NFT/.test(e.category)) counts.NFT++;
  }
  $("cntAll").textContent = counts.ALL;
  $("cntBuy").textContent = counts.TOKEN_BUY;
  $("cntSell").textContent = counts.TOKEN_SELL;
  $("cntClaim").textContent = counts.STAKE_CLAIM;
  $("cntAct").textContent = counts.STAKE_ACTIVATE;
  $("cntNft").textContent = counts.NFT;

  const q = state.ledgerSearch.trim().toLowerCase();
  const filtered = [...events]
    .reverse()
    .filter((e) => {
      if (state.ledgerFilter === "NFT") {
        if (!/NFT/.test(e.category)) return false;
      } else if (state.ledgerFilter !== "ALL" && e.category !== state.ledgerFilter) {
        return false;
      }
      if (q) {
        const hay = `${e.txHash} ${e.category} ${e.priceNote || ""} ${(e.nftTransfers || []).map((n) => "#" + n.tokenId).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

  const limit = state.ledgerShowAll ? filtered.length : 40;
  const shown = filtered.slice(0, limit);

  const BADGE_MAP = {
    TOKEN_BUY: ["BUY $HOOJA", "tb-buy"],
    TOKEN_SELL: ["SELL $HOOJA", "tb-sell"],
    STAKE_CLAIM: ["STAKING CLAIM", "tb-claim"],
    STAKE_ACTIVATE: ["STAKE TIER", "tb-act"],
    NFT_BUY: ["NFT ACQUIRE", "tb-nft"],
    NFT_SELL: ["NFT SALE", "tb-nft"],
    ANVIL_NFT_BUY: ["ANVIL BUY NFT", "tb-nft"],
    ANVIL_NFT_SELL: ["ANVIL SELL NFT", "tb-nft"],
    TRANSFER_IN: ["TRANSFER IN", "tb-xfer"],
    TRANSFER_OUT: ["TRANSFER OUT", "tb-xfer"],
  };

  $("ledgerBody").innerHTML = shown
    .map((e) => {
      const [lbl, cls] = BADGE_MAP[e.category] || [e.category, "tb-xfer"];
      const dt = new Date(e.timestamp * 1000).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });

      let assetStr = "";
      if (e.nftTransfers && e.nftTransfers.length) {
        assetStr = e.nftTransfers.map((n) => `${n.dir === "IN" ? "+" : "-"}Hooja #${n.tokenId}`).join(", ");
      } else if (e.hoojaIn > 0) {
        assetStr = `<span class="pos">+${dispHooja(e.hoojaIn)} HOOJA</span>`;
      } else if (e.hoojaOut > 0) {
        assetStr = `<span class="neg">-${dispHooja(e.hoojaOut)} HOOJA</span>`;
      }

      return `
        <tr>
          <td class="mono">${dt}</td>
          <td><span class="type-badge ${cls}">${lbl}</span></td>
          <td class="num">${assetStr}</td>
          <td class="num">${dispUsd(e.usdValue)}</td>
          <td style="color:var(--parchment);opacity:0.82">${escapeHtml(e.priceNote || "—")}</td>
          <td class="mono"><a href="${LINKS.explorerTx(e.txHash)}" target="_blank" rel="noopener">${e.txHash.slice(0, 10)}… ↗</a></td>
        </tr>
      `;
    })
    .join("");

  $("ledgerCountInfo").textContent = `Showing ${shown.length} of ${filtered.length} transactions`;
  $("btnLoadMoreLedger").hidden = filtered.length <= limit;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let _scanBusy = false;
let _v3Busy = false;

/**
 * Silent or manual 5-second Multicall3 refresh of the Uniswap V3 Liquidity & Coordinated Maker Ladder
 */
async function refreshV3Ladder({ manual = false, primaryWalletsOverride = null } = {}) {
  if (_v3Busy || _scanBusy || (state.portfolio?.isDemo && !manual)) return;

  const activePrimary =
    primaryWalletsOverride ||
    (state.portfolio && !state.portfolio.isDemo && state.portfolio.wallets?.length
      ? state.portfolio.wallets
      : normalizeWallets($("walletInput")?.value || ""));
  const partnerCfg = getActivePartnerConfig();
  if (!activePrimary.length && !partnerCfg.wallet) return;
  const reqPrimaryKey = getPrimaryKey(activePrimary);
  const reqScanGen = state.scanGen;

  _v3Busy = true;
  const btn = $("btnRefreshV3");
  if (manual && btn) {
    btn.disabled = true;
    btn.textContent = "↻ Syncing...";
  }

  try {
    const rpc = makeRpc();
    const isDemoActive = Boolean(state.portfolio?.isDemo);
    const ladder = await fetchCoordinatedV3Ladder(rpc, {
      primaryWallets: isDemoActive ? [] : activePrimary,
      partnerWallet: partnerCfg.wallet,
      partnerWallets: partnerCfg.wallets,
      partnerLabel: partnerCfg.label,
    });
    if (isDemoActive) {
      if (manual) {
        const demoPartnerLadder = {
          ...ladder,
          isDemo: true,
          primary: state.v3Ladder?.primary || ladder.primary,
        };
        state.v3Ladder = demoPartnerLadder;
        renderCoordinatedV3Ladder(demoPartnerLadder, {
          privacyMode: state.privacyMode,
          partnerInputEl: $("partnerWalletInput"),
          partnerLabel: partnerCfg.label,
        });
      }
      return;
    }
    const currentPrimary = state.portfolio?.wallets || $("walletInput")?.value || "";
    if (reqScanGen !== state.scanGen || state.portfolio?.isDemo ||
        reqPrimaryKey !== getPrimaryKey(currentPrimary) || ladder.primaryKey !== reqPrimaryKey) return;
    state.v3Ladder = ladder;

    // Keep live spot prices & market ticker in sync on every 5s V3 Multicall3 poll
    if (state.liveMarket && ladder.snapshotComplete !== false) {
      const { tick, poolLiquidityStr, ...spotMarket } = ladder.spot;
      state.liveMarket = { ...state.liveMarket, ...spotMarket };
      updateMarketTicker(state.liveMarket);
    }

    renderCoordinatedV3Ladder(ladder, {
      privacyMode: state.privacyMode,
      partnerInputEl: $("partnerWalletInput"),
      partnerLabel: partnerCfg.label,
    });

    if (state.portfolio && !state.portfolio.isDemo) {
      state.portfolio.liveMarket = state.liveMarket || state.portfolio.liveMarket;
      recomputeSummaryOnly();
      updateSummaryBindingsOnly();
    }
  } catch (err) {
    if (manual) console.warn("V3 Maker Ladder refresh error:", err.message);
  } finally {
    _v3Busy = false;
    if (manual && btn) {
      btn.disabled = false;
      btn.textContent = "↻ Refresh LP";
    }
  }
}

/**
 * Run Live On-Chain Scan (supports both interactive progress scan and silent 15s live background sync)
 */
async function runScan(rawWalletInput, forceFullRescan = false, silentLiveSync = false) {
  const wallets = normalizeWallets(rawWalletInput);
  if (!wallets.length) {
    if (!silentLiveSync) {
      showError("Please enter a valid 42-character 0x... Robinhood Chain wallet address.");
    }
    return;
  }
  if (silentLiveSync && _scanBusy) return;
  const myScanGen = ++state.scanGen;
  const primaryKey = getPrimaryKey(wallets);
  if (state.v3Ladder && (state.v3Ladder.isDemo || state.v3Ladder.primaryKey !== primaryKey)) {
    clearV3Ladder();
  }

  if (!silentLiveSync) {
    showError("");
    if (state.scanAbort) state.scanAbort.abort();
  }
  state.scanAbort = new AbortController();
  const signal = state.scanAbort.signal;
  _scanBusy = true;

  saveJson(STORAGE_KEYS.LAST_WALLET, wallets.join(", "));
  $("walletInput").value = wallets.join(", ");
  $("btnClearWallet").hidden = false;

  if (!silentLiveSync) {
    $("btnScan").disabled = true;
    $("btnFullRescan").disabled = true;
    setProgress(true, 4, "Connecting to Robinhood Chain (4663)...", getActiveRpcConfig().label);
  }

  try {
    const rpc = makeRpc();
    const partnerCfg = getActivePartnerConfig();
    const [liveMarket, rarityCatalog, osStats, v3Ladder] = await Promise.all([
      fetchLiveMarket(rpc, signal),
      loadRarityCatalog(),
      state.settings.openseaKey ? fetchOpenSeaStats(state.settings.openseaKey, state.localProxy.available) : Promise.resolve(null),
      fetchCoordinatedV3Ladder(rpc, {
        primaryWallets: wallets,
        partnerWallet: partnerCfg.wallet,
        partnerWallets: partnerCfg.wallets,
        partnerLabel: partnerCfg.label,
        signal,
      }).catch((e) => {
        console.warn("V3 ladder scan warning:", e.message);
        return null;
      }),
    ]);
    if (myScanGen !== state.scanGen) return;

    const portfolio = await scanPortfolio({
      wallets,
      rpc,
      liveMarket,
      rarityCatalog,
      nftOverrides: state.nftOverrides,
      forceFullRescan,
      onProgress: (pct, msg) => {
        if (!silentLiveSync && myScanGen === state.scanGen) setProgress(true, pct, msg, `RPC calls: ${rpc.stats.calls}`);
      },
      signal,
    });

    if (myScanGen !== state.scanGen) return;
    state.liveMarket = liveMarket;
    state.rarityCatalog = rarityCatalog;
    state.openSeaStats = osStats;
    if (v3Ladder && !v3Ladder.isDemo && v3Ladder.primaryKey === primaryKey) state.v3Ladder = v3Ladder;
    else clearV3Ladder();
    state.portfolio = portfolio;
    updateMarketTicker(liveMarket);
    recomputeAndRender();
    const nowStr = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    $("scanBlockInfo").textContent = `● LIVE · Block #${liveMarket.headBlock.toLocaleString()} · Synced ${nowStr}`;
    if (!silentLiveSync) setProgress(false);
  } catch (err) {
    if (myScanGen !== state.scanGen) return;
    if (err.name !== "AbortError" && !silentLiveSync) {
      console.error(err);
      showError(`Scan failed: ${err.message}. Try switching RPC in Settings or clicking Retry.`);
    }
    if (!silentLiveSync) setProgress(false);
  } finally {
    if (myScanGen === state.scanGen) {
      _scanBusy = false;
      $("btnScan").disabled = false;
      $("btnFullRescan").disabled = false;
    }
  }
}

/**
 * Open & render Shareable Flex Card Modal
 */
async function openFlexModal() {
  if (!state.portfolio) return;
  const sel = $("flexNftSelect");
  const held = state.portfolio.heldNfts || [];
  const prized = pickPrizedNft(state.portfolio);
  const options = held.length
    ? held.map((n) => `<option value="${n.tokenId}">Hooja #${n.tokenId} (${n.rarity?.tier || "Common"}${n.rarity?.osRank ? " #" + n.rarity.osRank : ""})</option>`)
    : [`<option value="1118">Hooja #1118 (Community Mascot)</option>`];
  sel.innerHTML = options.join("");
  if (prized) sel.value = String(prized.tokenId);
  $("flexPrivacyCheck").checked = state.privacyMode;
  $("flexModalBackdrop").hidden = false;
  await redrawFlexCard();
}

async function redrawFlexCard() {
  if (!state.portfolio) return;
  const tid = Number($("flexNftSelect").value || 1118);
  const nft = (state.portfolio.heldNfts || []).find((n) => n.tokenId === tid) || null;
  const imgSrc = await resolveHoojaImageUrl(tid);
  await renderFlexCardCanvas($("flexCanvas"), {
    portfolio: state.portfolio,
    prizedNft: nft,
    prizedImgSrc: imgSrc,
    privacyMode: $("flexPrivacyCheck").checked,
  });
}

function exportLedgerCsv() {
  if (!state.portfolio) return;
  const rows = [["Date_UTC", "Block", "Category", "HOOJA_In", "HOOJA_Out", "USD_Value", "Pricing_Basis", "NFTs", "TxHash"]];
  for (const e of state.portfolio.events) {
    rows.push([
      new Date(e.timestamp * 1000).toISOString(),
      e.blockNumber,
      e.category,
      e.hoojaIn.toFixed(4),
      e.hoojaOut.toFixed(4),
      e.usdValue.toFixed(4),
      `"${(e.priceNote || "").replace(/"/g, '""')}"`,
      `"${(e.nftTransfers || []).map((n) => `${n.dir}#${n.tokenId}`).join(" ")}"`,
      e.txHash,
    ]);
  }
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `hooja-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

/**
 * Settings Drawer sync
 */
function openSettings() {
  const optLocal = $("optLocalRpc");
  optLocal.hidden = !state.localProxy.localRpc;
  const sel = $("rpcPresetSelect");
  if (state.settings.rpcMode === "auto") {
    sel.value = state.localProxy.localRpc ? "local" : PUBLIC_RPCS[0].url;
  } else {
    sel.value = state.settings.rpcMode;
  }
  $("customRpcGroup").hidden = sel.value !== "custom";
  $("customRpcInput").value = state.settings.customRpcUrl;
  $("openseaKeyInput").value = state.settings.openseaKey;
  $("explorerKeyInput").value = state.settings.explorerKey;
  $("defaultCustomFloor").value = state.settings.customNftFloor;

  $("settingsBackdrop").hidden = false;
  $("settingsDrawer").hidden = false;
}

function closeSettings() {
  $("settingsBackdrop").hidden = true;
  $("settingsDrawer").hidden = true;
}

/**
 * URL Hash Parser (e.g. #wallet=0x...&rpc=local) — keeps repo 100% generic while enabling 1-click local launch!
 */
function parseHashParams() {
  const h = (location.hash || "").replace(/^#/, "");
  const out = {};
  for (const part of h.split("&")) {
    const [k, v] = part.split("=");
    if (k && v) out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Wire UI Events & Initialize
 */
async function init() {
  // 1. Detect optional local proxy + load static rarity catalog in parallel
  const [proxyInfo, rarityCatalog] = await Promise.all([detectLocalProxy(), loadRarityCatalog()]);
  state.localProxy = proxyInfo;
  state.rarityCatalog = rarityCatalog;

  const hash = parseHashParams();
  if (hash.rpc === "local" && proxyInfo.localRpc) {
    state.settings.rpcMode = "local";
  }
  updateRpcBadge();

  // 2. Fetch live market ticker immediately on page load (read-only, 1s)
  try {
    const rpc = makeRpc();
    state.liveMarket = await fetchLiveMarket(rpc);
    updateMarketTicker(state.liveMarket);
  } catch (err) {
    console.warn("Live ticker init warning:", err.message);
  }

  // Wire form & buttons
  $("scanForm").addEventListener("submit", (e) => {
    e.preventDefault();
    runScan($("walletInput").value, false);
  });

  $("walletInput").addEventListener("input", () => {
    $("btnClearWallet").hidden = !$("walletInput").value.trim();
  });

  $("btnClearWallet").addEventListener("click", () => {
    $("walletInput").value = "";
    $("btnClearWallet").hidden = true;
    localStorage.removeItem(STORAGE_KEYS.LAST_WALLET);
    $("walletInput").focus();
  });

  $("btnFullRescan").addEventListener("click", () => {
    runScan($("walletInput").value, true);
  });

  const launchDemo = () => {
    ++state.scanGen;
    state.scanAbort?.abort();
    _scanBusy = false;
    $("btnScan").disabled = false;
    $("btnFullRescan").disabled = false;
    setProgress(false);
    showError("");
    state.v3Ladder = buildDemoV3Ladder(state.liveMarket);
    state.portfolio = buildDemoPortfolio(state.liveMarket, state.rarityCatalog);
    recomputeAndRender();
  };
  $("btnDemo").addEventListener("click", launchDemo);
  $("btnWelcomeDemo").addEventListener("click", launchDemo);
  $("btnFocusWallet").addEventListener("click", () => {
    $("walletInput").focus();
    $("walletInput").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  // Privacy toggle
  $("btnPrivacy").addEventListener("click", () => {
    state.privacyMode = !state.privacyMode;
    $("privacyIcon").textContent = state.privacyMode ? "🙈" : "👁";
    if ($("partnerWalletInput")) {
      $("partnerWalletInput").type = state.privacyMode ? "password" : "text";
    }
    if (state.portfolio) renderDashboard();
  });

  // Uniswap V3 Coordinated Maker Ladder controls
  const syncPartnerInputs = () => {
    const pCfg = getActivePartnerConfig();
    if ($("partnerLabelInput")) $("partnerLabelInput").value = pCfg.label;
    if ($("partnerWalletInput")) {
      $("partnerWalletInput").value = pCfg.wallet;
      $("partnerWalletInput").dataset.syncedAddr = pCfg.wallet;
    }
  };
  syncPartnerInputs();

  $("btnRefreshV3").addEventListener("click", () => {
    refreshV3Ladder({ manual: true });
  });

  $("partnerWalletForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const rawAddr = $("partnerWalletInput").value.trim();
    const rawLabel = $("partnerLabelInput").value.trim() || "Partner Maker";
    const parsedPeers = rawAddr ? normalizeWallets(rawAddr).slice(0, 5) : [];
    if (rawAddr && !parsedPeers.length) {
      showError("Invalid Partner / Co-Maker wallet address — expected 1 to 5 comma-separated 42-character 0x... Robinhood Chain addresses.");
      return;
    }
    showError("");
    const norm = parsedPeers.join(", ");
    state.partnerConfig = {
      walletOverride: norm,
      labelOverride: rawLabel,
      cleared: !norm,
    };
    saveJson(STORAGE_KEYS.PARTNER_CONFIG, state.partnerConfig);
    syncPartnerInputs();
    refreshV3Ladder({ manual: true });
  });

  $("btnResetPartner").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEYS.PARTNER_CONFIG);
    state.partnerConfig = { walletOverride: null, labelOverride: null, cleared: false };
    syncPartnerInputs();
    refreshV3Ladder({ manual: true });
  });

  // Settings Drawer
  $("btnOpenSettings").addEventListener("click", openSettings);
  $("btnCloseSettings").addEventListener("click", closeSettings);
  $("settingsBackdrop").addEventListener("click", closeSettings);
  $("rpcPresetSelect").addEventListener("change", (e) => {
    $("customRpcGroup").hidden = e.target.value !== "custom";
  });
  $("btnSaveSettings").addEventListener("click", async () => {
    state.settings.rpcMode = $("rpcPresetSelect").value;
    state.settings.customRpcUrl = $("customRpcInput").value.trim();
    state.settings.openseaKey = $("openseaKeyInput").value.trim();
    state.settings.explorerKey = $("explorerKeyInput").value.trim();
    state.settings.customNftFloor = $("defaultCustomFloor").value.trim();
    saveSettings();
    updateRpcBadge();
    closeSettings();
    if (state.settings.openseaKey) {
      state.openSeaStats = await fetchOpenSeaStats(state.settings.openseaKey, state.localProxy.available);
    } else {
      state.openSeaStats = null;
    }
    if (state.portfolio) recomputeAndRender();
  });

  $("btnClearKeys").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEYS.SETTINGS);
    localStorage.removeItem(STORAGE_KEYS.NFT_OVERRIDES);
    localStorage.removeItem(STORAGE_KEYS.PRIZED_NFT);
    localStorage.removeItem(STORAGE_KEYS.LAST_WALLET);
    localStorage.removeItem(STORAGE_KEYS.PARTNER_CONFIG);
    clearWalletCaches();
    state.settings = loadSettings();
    state.partnerConfig = { walletOverride: null, labelOverride: null, cleared: false };
    state.nftOverrides = {};
    state.prizedNftId = null;
    state.openSeaStats = null;
    updateRpcBadge();
    closeSettings();
    if (state.portfolio) recomputeAndRender();
  });

  // NFT Valuation Mode switcher
  $("nftValModeControl").addEventListener("click", async (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    const mode = btn.dataset.mode;
    if (mode === "opensea_floor" && !state.openSeaStats && !state.settings.openseaKey) {
      openSettings();
      $("openseaKeyInput").focus();
      return;
    }
    state.nftValMode = mode;
    [...$("nftValModeControl").querySelectorAll(".seg-btn")].forEach((b) => b.classList.toggle("active", b === btn));
    $("customFloorWrap").hidden = mode !== "custom";
    if (mode === "custom" && !$("customFloorInput").value) {
      $("customFloorInput").value = state.settings.customNftFloor || "172.52";
    }
    recomputeAndRender();
  });

  $("customFloorInput").addEventListener("input", () => {
    state.settings.customNftFloor = $("customFloorInput").value;
    saveSettings();
    recomputeAndRender();
  });

  $("nftSortSelect").addEventListener("change", (e) => {
    state.nftSort = e.target.value;
    if (state.portfolio) renderDashboard();
  });

  // NFT Card clicks (Star Prized / Edit Cost Basis)
  $("nftGrid").addEventListener("click", (e) => {
    const starBtn = e.target.closest("[data-star-id]");
    if (starBtn) {
      state.prizedNftId = Number(starBtn.dataset.starId);
      saveJson(STORAGE_KEYS.PRIZED_NFT, state.prizedNftId);
      renderDashboard();
      return;
    }
    const editBtn = e.target.closest("[data-edit-cost]");
    if (editBtn) {
      const tid = Number(editBtn.dataset.editCost);
      const nft = state.portfolio?.heldNfts?.find((n) => n.tokenId === tid);
      if (!nft) return;
      state.editingCostTokenId = tid;
      $("costModalTitle").textContent = `HOOJA #${tid} COST BASIS`;
      $("costModalDesc").textContent = `Verified on-chain acquisition cost: ${fmtUsd(nft.acquiredCostUsd)} (${nft.acquiredCostNote || nft.acquiredSource}). Override below if acquired OTC or transferred from another wallet.`;
      $("costOverrideInput").value = state.nftOverrides[String(tid)] ?? "";
      $("costModalBackdrop").hidden = false;
    }
  });

  // Cost Override Modal
  $("btnCloseCost").addEventListener("click", () => ($("costModalBackdrop").hidden = true));
  $("btnSaveCost").addEventListener("click", () => {
    const tid = String(state.editingCostTokenId);
    const val = $("costOverrideInput").value.trim();
    if (val === "") delete state.nftOverrides[tid];
    else state.nftOverrides[tid] = Number(val);
    saveJson(STORAGE_KEYS.NFT_OVERRIDES, state.nftOverrides);
    $("costModalBackdrop").hidden = true;
    recomputeAndRender();
  });
  $("btnResetCost").addEventListener("click", () => {
    delete state.nftOverrides[String(state.editingCostTokenId)];
    saveJson(STORAGE_KEYS.NFT_OVERRIDES, state.nftOverrides);
    $("costModalBackdrop").hidden = true;
    recomputeAndRender();
  });

  // Ledger filters
  $("ledgerFilters").addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (!pill) return;
    state.ledgerFilter = pill.dataset.cat;
    state.ledgerShowAll = false;
    [...$("ledgerFilters").querySelectorAll(".pill")].forEach((p) => p.classList.toggle("active", p === pill));
    if (state.portfolio) renderLedger(state.portfolio.events);
  });
  $("ledgerSearch").addEventListener("input", (e) => {
    state.ledgerSearch = e.target.value;
    if (state.portfolio) renderLedger(state.portfolio.events);
  });
  $("btnLoadMoreLedger").addEventListener("click", () => {
    state.ledgerShowAll = true;
    if (state.portfolio) renderLedger(state.portfolio.events);
  });
  $("btnExportCsv").addEventListener("click", exportLedgerCsv);

  // Flex Card Modal
  $("btnOpenFlex").addEventListener("click", openFlexModal);
  $("btnHeroFlex").addEventListener("click", openFlexModal);
  $("btnCloseFlex").addEventListener("click", () => ($("flexModalBackdrop").hidden = true));
  $("flexNftSelect").addEventListener("change", redrawFlexCard);
  $("flexPrivacyCheck").addEventListener("change", redrawFlexCard);
  $("btnDownloadFlex").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = $("flexCanvas").toDataURL("image/png");
    a.download = `hooja-pnl-card-${Date.now()}.png`;
    a.click();
  });
  $("btnCopyFlex").addEventListener("click", async () => {
    try {
      const blob = await new Promise((res) => $("flexCanvas").toBlob(res, "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      $("btnCopyFlex").textContent = "Copied!";
      setTimeout(() => ($("btnCopyFlex").textContent = "Copy Image"), 1800);
    } catch {
      $("btnCopyFlex").textContent = "Use Download ↓";
      setTimeout(() => ($("btnCopyFlex").textContent = "Copy Image"), 1800);
    }
  });

  // 3. Auto-scan live wallet immediately if provided via URL (#wallet= / ?wallet=), local launcher, or saved session
  const queryWallet = new URLSearchParams(location.search).get("wallet") || "";
  const savedWallet = loadJson(STORAGE_KEYS.LAST_WALLET, "");
  const initialWallet = hash.wallet || queryWallet || proxyInfo.launchWallet || savedWallet || "";

  if (initialWallet) {
    $("walletInput").value = initialWallet;
    $("btnClearWallet").hidden = false;
    runScan(initialWallet, false, false);
  }

  // Listen for hash navigation changes (#wallet=0x...)
  window.addEventListener("hashchange", () => {
    const nextHash = parseHashParams();
    if (nextHash.wallet) {
      runScan(nextHash.wallet, false, false);
    }
  });

  // 4. Live 15-second background sync + instant sync whenever you switch back to the tab!
  const triggerSilentSync = async () => {
    if (_scanBusy || document.hidden) return;
    if (state.portfolio && !state.portfolio.isDemo && state.portfolio.wallets?.length) {
      await runScan(state.portfolio.wallets.join(", "), false, true);
    } else {
      try {
        const rpc = makeRpc();
        state.liveMarket = await fetchLiveMarket(rpc);
        updateMarketTicker(state.liveMarket);
      } catch {}
    }
  };
  setInterval(triggerSilentSync, 15_000);
  // Dedicated 5-second Multicall3 auto-poll for the Uniswap V3 Liquidity & Coordinated Maker Ladder
  setInterval(() => {
    if (document.hidden) return;
    refreshV3Ladder({ manual: false });
  }, 5_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshV3Ladder({ manual: false });
      triggerSilentSync();
    }
  });
}

init();
