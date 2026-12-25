# HOOJA — Community Portfolio & P&L Dashboard

An open-source, 100% read-only, client-side **Portfolio, P&L, Anvil Soft-Staking Rewards, and NFT Rarity Dashboard** for the **Hooja** ecosystem on **Robinhood Chain Mainnet (`Chain ID 4663`)**.

**[Launch Live Web App →](https://aurous37-lang.github.io/HoojaDashboard/)**

![Hooja Community Portfolio & P&L Dashboard Preview](./assets/demo-preview.jpg)

Built for the Hood — host it statically on **GitHub Pages / Vercel / Netlify** with zero backend, or run the included zero-dependency local server with your own Robinhood Chain Nitro RPC node.

---

## Features

- **Combined Ecosystem P&L:** Unified tracking of `$HOOJA` Token P&L + Hooja NFT Vault P&L + Anvil Soft-Staking Rewards, with airtight cash-flow accounting (zero double-counting) and an automatic **House Money** badge when realized sales exceed your token cost basis.
- **Exact On-Chain Historical USD Pricing (No Archive Node Required):**
  - Decodes direct `USDG` swaps, `USDG/GLD`, `WETH/GLD`, `WETH/USDG`, and `GLD/HOOJA` Uniswap V3 pools, SeaDrop mints, Seaport/OpenSea purchases, Anvil Vault swaps, and ERC-4337 smart-account (`EntryPoint`) bundles.
  - Derives historical `ETH/USD`, `GLD/USD`, and `$HOOJA/USD` directly from nearest on-chain Uniswap V3 `Swap` event `sqrtPriceX96` values—working on any standard full node or public RPC.
- **Anvil Soft-Staking Vault (`0x3ddf01c1e982be8da6f51617cf48361da1e57497`):**
  - Tracks all claimed soft-staking rewards (`$HOOJA` quantity, historical USD value at claim, and live USD value).
  - Queries live `activationOf(tokenId)` and `pendingRewards(tokenId)` for every Hooja NFT you hold, showing active tiers (`Apprentice 1.00x`, `Striker 1.25x`, `Smith 1.60x`, `Forgemaster 2.00x`, `Anvil Lord 3.33x`), total stream weight, activation burn cost, and token recoup %.
- **Hooja NFT Vault & Offline 3,333-Collection Rarity (`0xbb97f3f1547382bdfa97a26767f67ffe81b9336c`):**
  - Built-in static catalog (`data/hooja-rarity.json`) with official rarity tiers (`Mythic` through `Common`), collection ranks (`#1–#3,333`), and trait rarity percentages across all 5 trait categories (`Background`, `Hood`, `Quiver`, `Arrows`, `Eyes`).
  - Live on-chain Anvil Vault valuation (`quoteSellNFT()` instant floor & `quoteRandomBuy()`), optional live **OpenSea Floor** via your own browser-stored OpenSea API key, or a custom floor / top-offer USD toggle.
  - Per-NFT manual cost-basis override (saved only in your browser's `localStorage`) for OTC or transferred Hoojas.
- **Multi-Wallet Support & Fast Cached Refreshes:** Paste one or multiple comma-separated wallets. Scanned block cursors are cached locally in your browser so repeat refreshes finish in under a second.
- **1-Click Shareable "Hood P&L Flex Card" PNG Exporter:** Generates a crisp `1200×630` PNG card showcasing your chosen Prized Hooja and P&L breakdown, complete with a **Privacy Mode (`% ROI` only)** toggle.
- **100% Privacy-First:** Zero wallet signing, zero private keys, zero telemetry, zero external backend. Optional RPC URLs and API keys live strictly in your browser's `localStorage` with a 1-click **Clear Saved Keys & Cache** button.

---

## Quick Start

### Option 1: Instant Static Hosting (GitHub Pages / Vercel / Netlify)
No build step or `npm install` required! Simply push this repository to GitHub and enable **Settings → Pages → Deploy from branch (`main`, root `/`)**.

Users can also pass a wallet directly in the URL hash without modifying any files:
```
https://<your-username>.github.io/<repo-name>/#wallet=0xYourWalletAddress
```

### Option 2: Local Self-Hosting (with Optional Local Node RPC Proxy)
Requires **Node.js 18+** (zero `npm` packages needed).

1. *(Optional)* Copy `.env.example` to `.env` and set `LOCAL_RPC_TARGET` to your local Robinhood Chain Nitro RPC endpoint (e.g., `http://127.0.0.1:8547`).
2. Double-click **`Start Hooja Dashboard.cmd`** (Windows) or run:
   ```bash
   node server.cjs
   ```
3. Open `http://127.0.0.1:18790` in your browser. If a local Robinhood Chain node is detected, the dashboard automatically enables the CORS-free `/api/local-rpc` proxy for zero-rate-limit scanning!

---

## Verified On-Chain Contracts (Robinhood Chain — `4663`)

| Component | Address |
| :--- | :--- |
| **`$HOOJA` Token (v2)** | `0xC9E9Cb5b982fa6F268766F12Af55343675c9dc70` |
| **Hooja ERC-721 NFTs** | `0xbb97f3f1547382bdfa97a26767f67ffe81b9336c` |
| **Anvil Market / Vault** | `0x5CEE69B0b5c8c002614e8BA688cff528462f9F7E` |
| **Anvil Soft-Staking** | `0x3ddf01c1e982be8da6f51617cf48361da1e57497` |
| **Uniswap V3 `GLD / HOOJA`** | `0xaFFD7b62C51Da32B60dA178D6646Ae982D83D891` |
| **Uniswap V3 `WETH / GLD`** | `0x26250ba84465454bc731f710e46f1f32b167d66b` |
| **Uniswap V3 `WETH / USDG`** | `0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca` |

---

## License

MIT — Free for the entire Hooja community to fork, customize, and deploy.
