/**
 * Hooja Community Portfolio & P&L Dashboard — Chain & Ecosystem Configuration
 * 100% public on-chain constants for Robinhood Chain Mainnet (Chain ID 4663).
 */

export const CHAIN = {
  id: 4663,
  hexId: "0x1237",
  name: "Robinhood Chain",
  explorerUrl: "https://robinhoodchain.blockscout.com",
  blocksPerSecond: 8.5,
};

export const PUBLIC_RPCS = [
  {
    id: "robinhood-official",
    label: "Robinhood Official RPC (Recommended)",
    url: "https://rpc.mainnet.chain.robinhood.com",
    maxLogSpan: 9_500_000,
    concurrency: 3,
  },
  {
    id: "drpc-public",
    label: "dRPC Public (Calls / Fallback)",
    url: "https://robinhood.drpc.org",
    maxLogSpan: 100,
    concurrency: 2,
    note: "Free tier limits eth_getLogs to 100 blocks; use Official RPC or Local Node for full history scans.",
  },
];

export const CONTRACTS = {
  HOOJA_V2: "0xc9e9cb5b982fa6f268766f12af55343675c9dc70",
  HOOJA_V1: "0x64459a5592723ffbaceaff5799f4a9edac579c6c",
  HOOJA_NFT: "0xbb97f3f1547382bdfa97a26767f67ffe81b9336c",
  ANVIL_MARKET: "0x5cee69b0b5c8c002614e8ba688cff528462f9f7e",
  ANVIL_STAKING: "0x3ddf01c1e982be8da6f51617cf48361da1e57497",
  DEAD: "0x000000000000000000000000000000000000dead",
  ZERO: "0x0000000000000000000000000000000000000000",

  // Core tokens on Robinhood Chain (4663)
  WETH: "0x0bd7d308f8e1639fab988df18a8011f41eacad73",
  GLD: "0xc9a981fee1f9dec688bb123ccdecc63d0debfc4e",
  USDG: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",

  // Core Uniswap V3 pricing pools & periphery contracts
  POOL_GLD_HOOJA: "0xaffd7b62c51da32b60da178d6646ae982d83d891", // token0=GLD(18), token1=HOOJA(18), fee=10000 (1.00%), tickSpacing=200
  POOL_WETH_GLD: "0x26250ba84465454bc731f710e46f1f32b167d66b",  // token0=WETH(18), token1=GLD(18)
  POOL_WETH_USDG: "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca", // token0=WETH(18), token1=USDG(6)
  NFPM: "0x73991a25c818bf1f1128deaab1492d45638de0d3",           // Uniswap V3 NonfungiblePositionManager (ERC721Enumerable)
  MULTICALL3: "0xca11bde05977b3631167028862be2a173976ca11",     // Canonical Multicall3

  // Additional known USDG/GLD and WETH/GLD V3 pools for zero-RPC-overhead price decoding
  USDG_GLD_POOLS: [
    "0x9896af2f6fed9939acc87637b973b6484e6619d8",
    "0x17e5bd3ab5f33fbe2e1dc40d6580be42c86e38ad",
    "0xba2f1ed4ceb2169d538d1e614d847e83c5a55913",
    "0xc9dc17b3fa4d12022e980b1e8ed118d29c58f2a8",
  ],
  WETH_GLD_POOLS: [
    "0x26250ba84465454bc731f710e46f1f32b167d66b",
    "0x98996e833ea35ec17c3645ca7b6dd40d188564c4",
    "0x3f82cba4969c75f7b2f0dce9af3ac8a44c107099",
    "0x0d7a91a9a56752363fe786d160311828bc256bdc",
  ],

  // Known ERC-4337 paymaster / gas fee collectors (excluded from token cost basis)
  GAS_PAYMASTERS: [
    "0x7d8eb2", // prefix match for Robinhood smart-account USDG paymaster
  ],

  // Known marketplace / protocol contracts
  SEADROP: "0x00005ea00ac477b1030ce78506496e8c2de24bf5",
  SEAPORT_16: "0x0000000000000068f116a894984e2db1123eb395",
};

// Exact verified genesis blocks so scanners skip >127M empty blocks
export const GENESIS_BLOCKS = {
  HOOJA_NFT: 127_360_000,   // First mint @ 127,361,665
  HOOJA_V2: 127_600_000,    // Genesis mint @ 127,610,104
  ANVIL: 127_360_000,
  STAKING: 127_360_000,
};

export const TOPICS = {
  TRANSFER: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  SWAP_V3: "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67",
  WETH_DEPOSIT: "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c",
  WETH_WITHDRAWAL: "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65",
  STAKING_CLAIMED: "0x56a43be8", // prefix of Claimed event topic on ANVIL_STAKING
};

export const SELECTORS = {
  balanceOf: "70a08231",
  totalSupply: "18160ddd",
  ownerOf: "6352211e",
  tokenURI: "c87b56dd",
  slot0: "3850c7bd",
  liquidity: "1a686502",
  feeGrowthGlobal0X128: "f3058399",
  feeGrowthGlobal1X128: "46141319",
  ticks: "f30dba93",
  token0: "0dfe1681",
  token1: "d21220a7",
  decimals: "313ce567",
  // Uniswap V3 NonfungiblePositionManager & Multicall3
  tokenOfOwnerByIndex: "2f745c59",
  positions: "99fbab88",
  collect: "fc6f7865",
  aggregate3: "82ad56cb",
  getEthBalance: "4d2301cc",
  // Anvil Market (0x5cee69...)
  quoteSellNFT: "77accfcb",
  quoteRandomBuy: "f3ca5d4d",
  quoteSpecificBuy: "58548636",
  // Anvil Soft-Staking (0x3ddf01...)
  activationOf: "0d5ea213",
  pendingRewards: "7dcb2abf",
  activate: "4578f5f0",
  claim: "379607f5",
  claimMany: "925489a8",
};

export const STAKING_TIERS = [
  { id: 0, name: "Apprentice", short: "APPRENTICE", weight: 1.0, feeHooja: 80_000, color: "#9FE870" },
  { id: 1, name: "Striker", short: "STRIKER", weight: 1.25, feeHooja: 176_000, color: "#5FB0FF" },
  { id: 2, name: "Smith", short: "SMITH", weight: 1.6, feeHooja: 360_000, color: "#B88CFF" },
  { id: 3, name: "Forgemaster", short: "FORGEMASTER", weight: 2.0, feeHooja: 720_000, color: "#EC38BC" },
  { id: 4, name: "Anvil Lord", short: "ANVIL LORD", weight: 3.33, feeHooja: 1_920_000, color: "#F5C542" },
];

export const RARITY_TIERS = {
  Mythic: { color: "#FF8AD8", bg: "rgba(255, 138, 216, 0.16)", border: "rgba(255, 138, 216, 0.48)", order: 0 },
  Legendary: { color: "#F5C542", bg: "rgba(245, 197, 66, 0.16)", border: "rgba(245, 197, 66, 0.48)", order: 1 },
  Epic: { color: "#B88CFF", bg: "rgba(184, 140, 255, 0.16)", border: "rgba(184, 140, 255, 0.48)", order: 2 },
  Rare: { color: "#5FB0FF", bg: "rgba(95, 176, 255, 0.16)", border: "rgba(95, 176, 255, 0.48)", order: 3 },
  Uncommon: { color: "#C5F53A", bg: "rgba(197, 245, 58, 0.14)", border: "rgba(197, 245, 58, 0.42)", order: 4 },
  Common: { color: "#D9D2C3", bg: "rgba(217, 210, 195, 0.10)", border: "rgba(217, 210, 195, 0.24)", order: 5 },
};

// Clean, trusted IPFS gateways only (zero blocked/sketchy domains)
export const IPFS_META_CID = "QmQgUfvek7aN4tBxCai3VqrRPWrWPjzg6PxBYNDX1TmkKd";
export const IPFS_GATEWAYS = [
  "https://gateway.pinata.cloud/ipfs/",
  "https://ipfs.io/ipfs/",
  "https://dweb.link/ipfs/",
];

// Bundled local WebP artwork for community showcase & instant zero-latency rendering
export const BUNDLED_HOOJAS = new Set([1118, 2351, 2579, 3091, 2754, 1586, 2868, 1468, 2632, 1901]);

export const LINKS = {
  hoojaSite: "https://hooja.fun",
  anvilMarket: "https://anvil.clutch.market/market/0x5CEE69B0b5c8c002614e8BA688cff528462f9F7E",
  openseaCollection: "https://opensea.io/collection/hooja",
  openseaItem: (id) => `https://opensea.io/item/robinhood/${CONTRACTS.HOOJA_NFT}/${id}`,
  dexscreener: `https://dexscreener.com/robinhood/${CONTRACTS.HOOJA_V2}`,
  explorerTx: (hash) => `${CHAIN.explorerUrl}/tx/${hash}`,
  explorerAddr: (addr) => `${CHAIN.explorerUrl}/address/${addr}`,
  explorerNfpm: (id) => `${CHAIN.explorerUrl}/token/${CONTRACTS.NFPM}/instance/${id}`,
};

export const STORAGE_KEYS = {
  SETTINGS: "hooja_dash_settings_v1",
  CACHE_PREFIX: "hooja_dash_cache_v1_",
  NFT_OVERRIDES: "hooja_dash_nft_overrides_v1",
  PRIZED_NFT: "hooja_dash_prized_nft_v1",
  LAST_WALLET: "hooja_dash_last_wallet_v1",
  PARTNER_CONFIG: "hooja_dash_partner_v1",
};
