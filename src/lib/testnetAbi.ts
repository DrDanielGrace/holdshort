export const ERC20_MIN_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "event", name: "Transfer", inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }] },
] as const;
export const PRACTICE_ABI = [
  { type: "constructor", stateMutability: "nonpayable", inputs: [{ name: "attestor", type: "address" }, { name: "maxPositionUnitsRaw", type: "uint256" }] },
  { type: "function", name: "buy", stateMutability: "nonpayable", inputs: [{ name: "quote", type: "tuple", components: [
    { name: "orderId", type: "bytes32" }, { name: "wallet", type: "address" }, { name: "assetId", type: "bytes32" }, { name: "side", type: "uint8" },
    { name: "assetUnits", type: "uint256" }, { name: "usdcAmount", type: "uint256" }, { name: "referenceChainId", type: "uint256" }, { name: "referenceBlockNumber", type: "uint256" },
    { name: "referenceBlockHash", type: "bytes32" }, { name: "quoteNonce", type: "uint256" }, { name: "positionGeneration", type: "uint256" }, { name: "issuedAt", type: "uint64" }, { name: "expiresAt", type: "uint64" },
  ] }, { name: "signature", type: "bytes" }], outputs: [] },
  { type: "function", name: "sell", stateMutability: "nonpayable", inputs: [{ name: "quote", type: "tuple", components: [
    { name: "orderId", type: "bytes32" }, { name: "wallet", type: "address" }, { name: "assetId", type: "bytes32" }, { name: "side", type: "uint8" },
    { name: "assetUnits", type: "uint256" }, { name: "usdcAmount", type: "uint256" }, { name: "referenceChainId", type: "uint256" }, { name: "referenceBlockNumber", type: "uint256" },
    { name: "referenceBlockHash", type: "bytes32" }, { name: "quoteNonce", type: "uint256" }, { name: "positionGeneration", type: "uint256" }, { name: "issuedAt", type: "uint64" }, { name: "expiresAt", type: "uint64" },
  ] }, { name: "signature", type: "bytes" }], outputs: [] },
  { type: "function", name: "positions", stateMutability: "view", inputs: [{ type: "address" }, { type: "bytes32" }], outputs: [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }] },
  { type: "function", name: "positionGenerations", stateMutability: "view", inputs: [{ type: "address" }, { type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "usedOrderIds", stateMutability: "view", inputs: [{ type: "address" }, { type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "usedQuoteNonces", stateMutability: "view", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "reserveSurplus", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalOpenPrincipal", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "attestor", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "usdc", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "spcxcAssetId", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "maxPositionUnits", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "event", name: "TradeExecuted", inputs: [
    { name: "orderId", type: "bytes32", indexed: true }, { name: "wallet", type: "address", indexed: true }, { name: "assetId", type: "bytes32", indexed: true },
    { name: "side", type: "uint8", indexed: false }, { name: "assetUnits", type: "uint256", indexed: false }, { name: "usdcAmount", type: "uint256", indexed: false },
    { name: "quoteDigest", type: "bytes32", indexed: false }, { name: "positionGeneration", type: "uint256", indexed: false }, { name: "referenceBlockNumber", type: "uint256", indexed: false }, { name: "referenceBlockHash", type: "bytes32", indexed: false },
  ] },
] as const;
