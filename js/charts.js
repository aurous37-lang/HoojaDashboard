/**
 * Crisp zero-dependency interactive SVG charts for Hooja Community Dashboard
 * Matches hooja.fun obsidian / acid-lime (#C5F53A) / #1118 jester magenta (#EC38BC) aesthetic.
 */

export function fmtUsd(v, signed = false) {
  if (!Number.isFinite(v)) return "$0.00";
  const sign = v < 0 ? "-" : signed && v > 0 ? "+" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 100_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtHooja(v, compact = false) {
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (compact) {
    if (abs >= 1_000_000_000) return `${sign}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1_000_000) return `${sign}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 10_000) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  }
  return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

export function fmtPct(v, signed = true) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

function fmtShortDate(ts) {
  return new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * Interactive SVG Cumulative Token P&L vs Cost Basis Timeline
 */
export function renderTokenTimelineChart(container, timeline) {
  if (!container) return;
  if (!timeline || timeline.length < 2) {
    container.innerHTML = `<div class="chart-empty">No $HOOJA trading history found yet for this wallet.</div>`;
    return;
  }

  const W = 720;
  const H = 250;
  const pad = { top: 22, right: 20, bottom: 34, left: 64 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const tMin = timeline[0].timestamp;
  const tMax = Math.max(tMin + 60, timeline[timeline.length - 1].timestamp);

  // Series: netTokenPnl (acid lime / crimson) & cumInvested (dashed bone) & cumProceeds (magenta)
  const vals = timeline.flatMap((p) => [p.netTokenPnl, p.cumInvested, p.cumProceeds, 0]);
  let yMin = Math.min(...vals);
  let yMax = Math.max(...vals);
  if (yMax - yMin < 10) {
    yMax += 10;
    yMin -= 10;
  }
  const margin = (yMax - yMin) * 0.1;
  yMin -= margin;
  yMax += margin;

  const xOf = (ts) => pad.left + ((ts - tMin) / (tMax - tMin)) * plotW;
  const yOf = (v) => pad.top + (1 - (v - yMin) / (yMax - yMin)) * plotH;

  const zeroY = yOf(0);
  const pnlPts = timeline.map((p) => `${xOf(p.timestamp).toFixed(1)},${yOf(p.netTokenPnl).toFixed(1)}`).join(" ");
  const invPts = timeline.map((p) => `${xOf(p.timestamp).toFixed(1)},${yOf(p.cumInvested).toFixed(1)}`).join(" ");
  const procPts = timeline.map((p) => `${xOf(p.timestamp).toFixed(1)},${yOf(p.cumProceeds).toFixed(1)}`).join(" ");

  const areaPts = `${xOf(timeline[0].timestamp).toFixed(1)},${zeroY.toFixed(1)} ${pnlPts} ${xOf(timeline[timeline.length - 1].timestamp).toFixed(1)},${zeroY.toFixed(1)}`;

  const lastPnl = timeline[timeline.length - 1].netTokenPnl;
  const pnlColor = lastPnl >= 0 ? "#C5F53A" : "#FF5A6E";

  // Horizontal grid lines (4 ticks)
  const ticks = 4;
  let gridSvg = "";
  for (let i = 0; i <= ticks; i++) {
    const v = yMin + ((yMax - yMin) * i) / ticks;
    const y = yOf(v);
    gridSvg += `
      <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      <text x="${pad.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#8F9894" font-family="JetBrains Mono, monospace" font-size="10.5">${fmtUsd(v)}</text>
    `;
  }

  // X-axis date labels (5 ticks)
  let xLabels = "";
  for (let i = 0; i <= 4; i++) {
    const ts = tMin + ((tMax - tMin) * i) / 4;
    const x = xOf(ts);
    xLabels += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#8F9894" font-family="JetBrains Mono, monospace" font-size="10.5">${fmtShortDate(ts)}</text>`;
  }

  // Interactive hover dots (sample up to 48 points so DOM stays snappy)
  const step = Math.max(1, Math.floor(timeline.length / 48));
  const sampled = timeline.filter((_, idx) => idx % step === 0 || idx === timeline.length - 1);
  const dotsSvg = sampled
    .map((p, idx) => {
      const cx = xOf(p.timestamp).toFixed(1);
      const cy = yOf(p.netTokenPnl).toFixed(1);
      return `<circle class="chart-dot" data-idx="${idx}" cx="${cx}" cy="${cy}" r="4.5" fill="${pnlColor}" stroke="#0A0D0E" stroke-width="2" opacity="0"/>`;
    })
    .join("");

  container.innerHTML = `
    <div class="chart-wrap">
      <div class="chart-legend">
        <span><i style="background:${pnlColor}"></i>Net Token P&amp;L</span>
        <span><i style="background:#EC38BC"></i>Realized Sales</span>
        <span><i style="background:rgba(226,211,172,0.55)"></i>Cum. Invested</span>
      </div>
      <div class="chart-tooltip" hidden></div>
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Token P&L timeline chart">
        <defs>
          <linearGradient id="pnlGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${pnlColor}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${pnlColor}" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        ${gridSvg}
        <line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${W - pad.right}" y2="${zeroY.toFixed(1)}" stroke="rgba(255,255,255,0.22)" stroke-dasharray="4 4" stroke-width="1"/>
        <polygon points="${areaPts}" fill="url(#pnlGrad)"/>
        <polyline points="${invPts}" fill="none" stroke="rgba(226,211,172,0.42)" stroke-width="1.6" stroke-dasharray="4 4"/>
        <polyline points="${procPts}" fill="none" stroke="#EC38BC" stroke-width="1.8" opacity="0.88"/>
        <polyline points="${pnlPts}" fill="none" stroke="${pnlColor}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
        ${xLabels}
        <line class="chart-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${H - pad.bottom}" stroke="rgba(197,245,58,0.45)" stroke-dasharray="3 3" visibility="hidden"/>
        ${dotsSvg}
      </svg>
    </div>
  `;

  const svg = container.querySelector(".chart-svg");
  const tip = container.querySelector(".chart-tooltip");
  const crosshair = container.querySelector(".chart-crosshair");
  const dots = [...container.querySelectorAll(".chart-dot")];

  svg.addEventListener("mousemove", (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ((ev.clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestDist = Infinity;
    sampled.forEach((p, idx) => {
      const d = Math.abs(xOf(p.timestamp) - mx);
      if (d < bestDist) {
        bestDist = d;
        best = idx;
      }
    });
    const pt = sampled[best];
    const cx = xOf(pt.timestamp);
    crosshair.setAttribute("x1", cx);
    crosshair.setAttribute("x2", cx);
    crosshair.setAttribute("visibility", "visible");
    dots.forEach((d, i) => d.setAttribute("opacity", i === best ? "1" : "0"));

    tip.hidden = false;
    tip.innerHTML = `
      <div class="tip-date">${new Date(pt.timestamp * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>
      <div class="tip-row"><span>Token P&amp;L</span><strong class="${pt.netTokenPnl >= 0 ? "pos" : "neg"}">${fmtUsd(pt.netTokenPnl, true)}</strong></div>
      <div class="tip-row"><span>Realized</span><strong style="color:#EC38BC">${fmtUsd(pt.cumProceeds)}</strong></div>
      <div class="tip-row"><span>Invested</span><strong>${fmtUsd(pt.cumInvested)}</strong></div>
      <div class="tip-row"><span>Bag</span><strong>${fmtHooja(pt.holdingsHooja, true)} HOOJA</strong></div>
    `;
    const leftPct = (cx / W) * 100;
    tip.style.left = leftPct > 68 ? `calc(${leftPct}% - 176px)` : `calc(${leftPct}% + 14px)`;
  });

  svg.addEventListener("mouseleave", () => {
    tip.hidden = true;
    crosshair.setAttribute("visibility", "hidden");
    dots.forEach((d) => d.setAttribute("opacity", "0"));
  });
}

/**
 * Cumulative Anvil Soft-Staking Rewards Claim Chart
 */
export function renderStakingChart(container, stakingTimeline, pendingHooja) {
  if (!container) return;
  if (!stakingTimeline || !stakingTimeline.length) {
    container.innerHTML = `<div class="chart-empty">No Anvil Soft-Staking claims recorded on-chain yet.</div>`;
    return;
  }

  const pts = [...stakingTimeline];
  const totalCum = pts[pts.length - 1].cumHooja + (pendingHooja || 0);
  if (pendingHooja > 0) {
    pts.push({
      timestamp: Math.floor(Date.now() / 1000),
      amount: pendingHooja,
      cumHooja: totalCum,
      isPending: true,
    });
  }

  const W = 560;
  const H = 200;
  const pad = { top: 20, right: 18, bottom: 30, left: 60 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const tMin = pts[0].timestamp;
  const tMax = Math.max(tMin + 3600, pts[pts.length - 1].timestamp);
  const yMax = Math.max(1000, totalCum * 1.12);

  const xOf = (ts) => pad.left + ((ts - tMin) / (tMax - tMin)) * plotW;
  const yOf = (v) => pad.top + (1 - v / yMax) * plotH;

  const linePts = pts.map((p) => `${xOf(p.timestamp).toFixed(1)},${yOf(p.cumHooja).toFixed(1)}`).join(" ");
  const areaPts = `${xOf(pts[0].timestamp).toFixed(1)},${yOf(0).toFixed(1)} ${linePts} ${xOf(pts[pts.length - 1].timestamp).toFixed(1)},${yOf(0).toFixed(1)}`;

  // Per-claim spike bars
  const maxClaim = Math.max(...pts.map((p) => p.amount), 1);
  const bars = pts
    .map((p) => {
      const x = xOf(p.timestamp);
      const bh = (p.amount / maxClaim) * (plotH * 0.45);
      const y = yOf(0) - bh;
      const fill = p.isPending ? "#F5C542" : "rgba(236, 56, 188, 0.55)";
      return `<rect x="${(x - 3).toFixed(1)}" y="${y.toFixed(1)}" width="6" height="${Math.max(2, bh).toFixed(1)}" rx="2" fill="${fill}"/>`;
    })
    .join("");

  let grid = "";
  for (let i = 0; i <= 3; i++) {
    const v = (yMax * i) / 3;
    const y = yOf(v);
    grid += `
      <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)"/>
      <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#8F9894" font-family="JetBrains Mono, monospace" font-size="10">${fmtHooja(v, true)}</text>
    `;
  }

  let xLabels = "";
  for (let i = 0; i <= 3; i++) {
    const ts = tMin + ((tMax - tMin) * i) / 3;
    xLabels += `<text x="${xOf(ts).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#8F9894" font-family="JetBrains Mono, monospace" font-size="10">${fmtShortDate(ts)}</text>`;
  }

  container.innerHTML = `
    <div class="chart-wrap">
      <div class="chart-legend">
        <span><i style="background:#C5F53A"></i>Cumulative Claimed ($HOOJA)</span>
        <span><i style="background:#EC38BC"></i>Individual Claims</span>
        ${pendingHooja > 0 ? `<span><i style="background:#F5C542"></i>Pending Live</span>` : ""}
      </div>
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Anvil soft-staking claims chart">
        <defs>
          <linearGradient id="stkGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#C5F53A" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="#C5F53A" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        ${grid}
        <polygon points="${areaPts}" fill="url(#stkGrad)"/>
        ${bars}
        <polyline points="${linePts}" fill="none" stroke="#C5F53A" stroke-width="2.4" stroke-linejoin="round"/>
        ${xLabels}
      </svg>
    </div>
  `;
}

/**
 * Ecosystem Net Worth Donut Ring (Token vs NFTs vs Pending Staking)
 */
export function renderAllocationRing(container, summary) {
  if (!container) return;
  const total = Math.max(0.01, summary.totalNetWorthUsd);
  const segs = [
    { label: "Hooja NFTs", val: summary.heldNftValueUsd, color: "#EC38BC" },
    { label: "$HOOJA Bag", val: summary.currentHoojaUsd, color: "#C5F53A" },
    { label: "Uniswap V3 LPs", val: summary.v3LpTotalUsd || 0, color: "#5FB0FF" },
    { label: "Pending Rewards", val: summary.pendingUsd, color: "#F5C542" },
  ].filter((s) => s.val > 0);

  const R = 52;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const circles = segs
    .map((s) => {
      const len = (s.val / total) * C;
      const el = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${s.color}" stroke-width="14" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 70 70)"/>`;
      offset += len;
      return el;
    })
    .join("");

  container.innerHTML = `
    <div class="donut-box">
      <svg viewBox="0 0 140 140" width="136" height="136" aria-label="Portfolio allocation">
        <circle cx="70" cy="70" r="${R}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="14"/>
        ${circles}
        <text x="70" y="66" text-anchor="middle" fill="#8F9894" font-family="JetBrains Mono, monospace" font-size="9" letter-spacing="1.2">NET WORTH</text>
        <text x="70" y="84" text-anchor="middle" fill="#F5F2EB" font-family="DM Sans, sans-serif" font-weight="700" font-size="14">${fmtUsd(summary.totalNetWorthUsd)}</text>
      </svg>
      <div class="donut-legend">
        ${segs
          .map(
            (s) => `
          <div class="donut-row">
            <span class="dot" style="background:${s.color}"></span>
            <span class="lbl">${s.label}</span>
            <strong>${((s.val / total) * 100).toFixed(1)}%</strong>
          </div>`
          )
          .join("")}
      </div>
    </div>
  `;
}
