/**
 * Shareable 1200x630 "Hood P&L Flex Card" PNG Exporter
 * Renders the user's chosen Prized Hooja (defaults to #1118 Jester or their starred/rarest held Hooja)
 * along with Combined / Token / NFT / Staking P&L — with a 1-click Privacy Mode (% only vs $ + %).
 */

import { fmtUsd, fmtHooja, fmtPct } from "./charts.js";
import { RARITY_TIERS } from "./config.js";

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function renderFlexCardCanvas(canvas, { portfolio, prizedNft, prizedImgSrc, privacyMode = false }) {
  const W = 1200;
  const H = 630;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const { summary, liveMarket } = portfolio;

  // 1. Background — deep obsidian forest with subtle magenta (#1118) + acid lime radial glows
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, "#0A0D0E");
  bgGrad.addColorStop(0.55, "#101619");
  bgGrad.addColorStop(1, "#16111B");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle tactical grid
  ctx.strokeStyle = "rgba(255,255,255,0.035)";
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 48) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let y = 0; y < H; y += 48) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }

  // Glow orbs
  const g1 = ctx.createRadialGradient(240, 315, 20, 240, 315, 310);
  g1.addColorStop(0, "rgba(236, 56, 188, 0.32)");
  g1.addColorStop(1, "rgba(236, 56, 188, 0)");
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, 600, H);

  const g2 = ctx.createRadialGradient(980, 120, 10, 980, 120, 360);
  g2.addColorStop(0, "rgba(197, 245, 58, 0.22)");
  g2.addColorStop(1, "rgba(197, 245, 58, 0)");
  ctx.fillStyle = g2;
  ctx.fillRect(500, 0, 700, 500);

  // Outer card frame
  roundRect(ctx, 20, 20, W - 40, H - 40, 28);
  ctx.strokeStyle = "rgba(197, 245, 58, 0.35)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 2. Left showcase: Prized Hooja Artwork (#1118 or selected)
  const artX = 56;
  const artY = 66;
  const artSize = 376;

  // Magenta + lime glowing border around portrait
  ctx.save();
  roundRect(ctx, artX - 4, artY - 4, artSize + 8, artSize + 8, 28);
  const borderGrad = ctx.createLinearGradient(artX, artY, artX + artSize, artY + artSize);
  borderGrad.addColorStop(0, "#EC38BC");
  borderGrad.addColorStop(0.5, "#C5F53A");
  borderGrad.addColorStop(1, "#5FB0FF");
  ctx.fillStyle = borderGrad;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRect(ctx, artX, artY, artSize, artSize, 24);
  ctx.clip();
  try {
    const img = await loadImage(prizedImgSrc || "./assets/hoojas/hooja-1118.webp");
    ctx.drawImage(img, artX, artY, artSize, artSize);
  } catch {
    ctx.fillStyle = "#1B2226";
    ctx.fillRect(artX, artY, artSize, artSize);
  }
  ctx.restore();

  // Prized Hooja Badge pill underneath art
  const tid = prizedNft?.tokenId ?? 1118;
  const rarity = prizedNft?.rarity;
  const tier = rarity?.tier || "Rare";
  const tierMeta = RARITY_TIERS[tier] || RARITY_TIERS.Common;

  roundRect(ctx, artX, artY + artSize + 18, artSize, 96, 18);
  ctx.fillStyle = "rgba(17, 22, 25, 0.9)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = "#F5F2EB";
  ctx.font = "700 28px 'DM Sans', sans-serif";
  ctx.fillText(`HOOJA #${tid}`, artX + 20, artY + artSize + 58);

  // Rarity pill on right side of badge
  const pillText = rarity?.osRank ? `${tier.toUpperCase()} · #${rarity.osRank}` : tier.toUpperCase();
  ctx.font = "700 13px 'JetBrains Mono', monospace";
  const pillW = ctx.measureText(pillText).width + 24;
  roundRect(ctx, artX + artSize - pillW - 18, artY + artSize + 34, pillW, 30, 15);
  ctx.fillStyle = tierMeta.bg;
  ctx.fill();
  ctx.strokeStyle = tierMeta.border;
  ctx.stroke();
  ctx.fillStyle = tierMeta.color;
  ctx.fillText(pillText, artX + artSize - pillW - 6, artY + artSize + 54);

  // Staking tier / subtitle
  ctx.fillStyle = "#9BA5A0";
  ctx.font = "600 14px 'JetBrains Mono', monospace";
  const stakeLabel = prizedNft?.staked
    ? `ANVIL STAKED · ${prizedNft.tierName.toUpperCase()} (${prizedNft.weight.toFixed(2)}x)`
    : `${summary.heldNftCount} HOOJAS HELD · ${summary.totalStakedCount} STAKED`;
  ctx.fillText(stakeLabel, artX + 20, artY + artSize + 92);

  // 3. Right Side: Brand Header + Hero Combined P&L + 4 Metric Tiles
  const rx = 472;
  const rw = W - rx - 52;

  ctx.fillStyle = "#C5F53A";
  ctx.font = "700 14px 'JetBrains Mono', monospace";
  ctx.fillText("FOR THE HOOD · ROBINHOOD CHAIN (4663)", rx, 86);

  ctx.fillStyle = "#F5F2EB";
  ctx.font = "400 56px 'Road Rage', Impact, sans-serif";
  ctx.fillText("HOOJA ECOSYSTEM P&L", rx, 140);

  // Hero P&L Box
  roundRect(ctx, rx, 162, rw, 156, 22);
  ctx.fillStyle = "rgba(17, 22, 25, 0.92)";
  ctx.fill();
  const isPos = summary.combinedPnlUsd >= 0;
  ctx.strokeStyle = isPos ? "rgba(197, 245, 58, 0.45)" : "rgba(255, 90, 110, 0.45)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#9BA5A0";
  ctx.font = "700 13px 'JetBrains Mono', monospace";
  const heroLbl =
    (summary.v3LpTotalUsd || 0) > 0
      ? "COMBINED ECOSYSTEM P&L (TOKEN + V3 LP + NFTS + STAKING)"
      : "COMBINED ECOSYSTEM P&L (TOKEN + NFTS + STAKING)";
  ctx.fillText(heroLbl, rx + 26, 196);

  ctx.fillStyle = isPos ? "#C5F53A" : "#FF5A6E";
  ctx.font = "800 62px 'DM Sans', sans-serif";
  const heroVal = privacyMode ? fmtPct(summary.combinedRoiPct, true) : fmtUsd(summary.combinedPnlUsd, true);
  ctx.fillText(heroVal, rx + 26, 266);

  // Secondary ROI / Net Worth pill
  const subText = privacyMode
    ? "PRIVACY MODE · VERIFIED ON-CHAIN"
    : `${fmtPct(summary.combinedRoiPct, true)} ROI  ·  NET WORTH ${fmtUsd(summary.totalNetWorthUsd)}`;
  ctx.fillStyle = "#E2D3AC";
  ctx.font = "600 16px 'JetBrains Mono', monospace";
  ctx.fillText(subText, rx + 26, 300);

  // 4 Breakdown Tiles (2x2)
  const tiles = [
    {
      kicker: "$HOOJA TOKEN P&L",
      val: privacyMode ? fmtPct(summary.tokenRoiPct, true) : fmtUsd(summary.tokenTotalPnlUsd, true),
      sub: privacyMode ? `${summary.buyCount} buys · ${summary.sellCount} sells` : `Avg Entry ${fmtUsd(summary.avgBuyFdv)} FDV`,
      color: summary.tokenTotalPnlUsd >= 0 ? "#C5F53A" : "#FF5A6E",
    },
    {
      kicker: `HOOJA NFT VAULT (${summary.heldNftCount})`,
      val: privacyMode ? fmtPct(summary.nftRoiPct, true) : fmtUsd(summary.nftTotalPnlUsd, true),
      sub: `${summary.activeNftSourceLabel}`,
      color: summary.nftTotalPnlUsd >= 0 ? "#EC38BC" : "#FF5A6E",
    },
    {
      kicker: "ANVIL STAKING CLAIMED",
      val: `${fmtHooja(summary.claimedHooja, true)} HOOJA`,
      sub: privacyMode ? `${summary.claimCount} claims · ${summary.totalStakedWeight.toFixed(2)}x weight` : `${fmtUsd(summary.claimedLiveUsd)} live · +${fmtHooja(summary.pendingHooja, true)} pending`,
      color: "#F5C542",
    },
    {
      kicker: "LIVE $HOOJA MARKET",
      val: fmtUsd(liveMarket.circulatingMcapUsd),
      sub: `$${liveMarket.hoojaUsd.toFixed(6)} · Anvil Sell ${fmtUsd(liveMarket.anvilSellUsd)}`,
      color: "#5FB0FF",
    },
  ];

  const gap = 16;
  const tw = (rw - gap) / 2;
  const th = 104;
  tiles.forEach((t, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = rx + col * (tw + gap);
    const ty = 338 + row * (th + gap);

    roundRect(ctx, tx, ty, tw, th, 16);
    ctx.fillStyle = "rgba(20, 26, 30, 0.9)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = "#8F9894";
    ctx.font = "700 11px 'JetBrains Mono', monospace";
    ctx.fillText(t.kicker, tx + 18, ty + 28);

    ctx.fillStyle = t.color;
    ctx.font = "800 28px 'DM Sans', sans-serif";
    ctx.fillText(t.val, tx + 18, ty + 64);

    ctx.fillStyle = "#B7BFA8";
    ctx.font = "500 12.5px 'DM Sans', sans-serif";
    ctx.fillText(t.sub, tx + 18, ty + 88);
  });

  // Footer watermark
  const dateStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  ctx.fillStyle = "rgba(226, 211, 172, 0.52)";
  ctx.font = "600 12px 'JetBrains Mono', monospace";
  ctx.fillText(`HOOJA COMMUNITY DASHBOARD  ·  ON-CHAIN VERIFIED ${dateStr.toUpperCase()}`, rx, H - 36);
}
