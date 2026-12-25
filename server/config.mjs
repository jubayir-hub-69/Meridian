import "dotenv/config";

function envStr(key, fallback = "") {
  const value = process.env[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
}

function envInt(key, fallback) {
  const raw = process.env[key];
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallback;
}

export const config = Object.freeze({
  // Server
  port: envInt("PORT", 4020),
  corsOrigin: envStr("CORS_ORIGIN", "http://localhost:3000,http://localhost:5173,http://127.0.0.1:3000"),

  // Stellar Testnet network endpoints
  network: envStr("STELLAR_NETWORK", "testnet"),
  networkPassphrase: envStr(
    "STELLAR_NETWORK_PASSPHRASE",
    "Test SDF Network ; September 2015"
  ),
  sorobanRpcUrl: envStr("SOROBAN_RPC_URL", "https://soroban-testnet.stellar.org"),
  horizonUrl: envStr("HORIZON_URL", "https://horizon-testnet.stellar.org"),

  // Official Circle Testnet USDC, EURC & Native XLM SACs
  usdcIssuer: envStr(
    "USDC_ISSUER",
    "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
  ),
  usdcSac: envStr(
    "USDC_SAC",
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
  ),
  eurcIssuer: envStr(
    "EURC_ISSUER",
    "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO"
  ),
  eurcSac: envStr(
    "EURC_SAC",
    "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ"
  ),
  xlmSac: envStr(
    "XLM_SAC",
    "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
  ),

  // Canonical OpenZeppelin v0.8.0 Smart Account & Verifiers on Stellar Testnet
  ozSmartAccountWasmHash: envStr(
    "OZ_SMART_ACCOUNT_WASM_HASH",
    "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1"
  ),
  ozWebauthnVerifier: envStr(
    "OZ_WEBAUTHN_VERIFIER",
    "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F"
  ),
  ozEd25519Verifier: envStr(
    "OZ_ED25519_VERIFIER",
    "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4"
  ),

  // Deployed Meridian Phase 1 & 2 Testnet Contracts
  mldsaVerifierId: envStr(
    "MLDSA_VERIFIER_ID",
    "CBJI2UDUCRGFBML2O6ACQ46D2SDXKNVRHGJX5OCV4NQN5U257WX7RYMI"
  ),
  agentPolicyId: envStr(
    "AGENT_POLICY_ID",
    "CB36H7NE3TKMRPZUGEBJ65B2HZWW772I2UTIT7RNFUEM3TWAZKAPGOQ5"
  ),
  invoiceRouterId: envStr(
    "INVOICE_ROUTER_ID",
    "CDBFKNKNJ67WTGQJ6MDD4HFZGIO3HSVTEHYZCR7C334U2XIT2HZICUPH"
  ),
  oracleGuardId: envStr(
    "ORACLE_GUARD_ID",
    "CASLGWYLFW4ENR6CW4TFHHNRVQ76YX4JTF7EH4QV2BKUTTEFY3D36FQA"
  ),
  defiRouterId: envStr(
    "DEFI_ROUTER_ID",
    "CDZUMBFKN4UOVQ36TQNEATOY76BOGGJ3MSNGBUXADK6Q7KYJO5MGWVU3"
  ),
  defiRouterParityId: envStr(
    "DEFI_ROUTER_PARITY_ID",
    "CBYJB3D5YC6E6YVS2CFQMJN3X66VLM7UM4E7KZINKBTUIZVAUU3OYU6W"
  ),

  // Live Stellar Testnet Oracles
  reflectorCexOracle: envStr(
    "REFLECTOR_CEX_ORACLE",
    "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
  ),
  reflectorFxOracle: envStr(
    "REFLECTOR_FX_ORACLE",
    "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W"
  ),
  redstoneOracle: envStr(
    "REDSTONE_ORACLE",
    "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"
  ),
  chainlinkProxy: envStr(
    "CHAINLINK_PROXY",
    "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4"
  ),

  // Live Stellar Testnet DeFi Protocols
  xoxnoController: envStr(
    "XOXNO_CONTROLLER",
    "CCXRWJ6SIU2WPFEGLFGJVITPL57QAYIMIO6OAM2NBGNDQSSCK2FFV3F3"
  ),
  xoxnoPositionNft: envStr(
    "XOXNO_POSITION_NFT",
    "CDVN5JU675MEDPVRPCYC45AHFC275UH57WEU5OTFE4WFGZBNN7HTLPSY"
  ),
  xoxnoApiUrl: envStr("XOXNO_API_URL", "https://testnet-api.xoxno.com"),
  soroswapRouter: envStr(
    "SOROSWAP_ROUTER",
    "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD"
  ),
  soroswapFactory: envStr(
    "SOROSWAP_FACTORY",
    "CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY"
  ),
  paritySoroswapRouter: envStr(
    "PARITY_SOROSWAP_ROUTER",
    "CDE2FCG46ETQEBIKRJBEQJRPST2VODGBNUKPRWMXEDYWG6GGVFZDLASA"
  ),
  parityUsdcEurcPair: envStr(
    "PARITY_USDC_EURC_PAIR",
    "CDAVONSW4NUYDZNBQJ5XD73ZROXGSVM34A7ZKKBAOQIJAK4X5UISTPOR"
  ),
  publicUsdcEurcPair: envStr(
    "PUBLIC_USDC_EURC_PAIR",
    "CDA3ZNR4KV2PDF7L7H2XBEOSFGUXUAAAJ2IKLNUSSOGOF33Z4YWMJPXI"
  ),

  // Relayer & x402 Facilitator (OZ_API_KEY is server-side only; NEVER expose!)
  ozApiKey: envStr("OZ_API_KEY", ""),
  ozChannelsUrl: envStr(
    "OZ_CHANNELS_URL",
    "https://channels.openzeppelin.com/testnet"
  ),
  x402FacilitatorUrl: envStr(
    "X402_FACILITATOR_URL",
    "https://channels.openzeppelin.com/x402/testnet"
  ),
  x402FallbackFacilitatorUrl: envStr(
    "X402_FALLBACK_FACILITATOR_URL",
    "https://testnet.agentsmith.xyz/facilitator"
  ),
  x402MerchantAddress: envStr("X402_MERCHANT_ADDRESS", ""),

  // Server-side Testnet fee-sponsor / deployer secret (NEVER expose or log!)
  deployerSecret: envStr("TESTNET_DEPLOYER_SECRET", ""),
});

/**
 * Returns a sanitized copy of config safe to expose in diagnostics or logs.
 * Secrets are strictly redacted to booleans.
 */
export function getPublicConfig() {
  const { ozApiKey, deployerSecret, ...safe } = config;
  return {
    ...safe,
    ozApiKeyConfigured: Boolean(ozApiKey),
    deployerSecretConfigured: Boolean(deployerSecret),
  };
}

/**
 * Contract ID allowlist enforced by the server-side gasless relayer.
 */
export function getRelayerAllowedContracts() {
  return new Set(
    [
      config.mldsaVerifierId,
      config.agentPolicyId,
      config.invoiceRouterId,
      config.oracleGuardId,
      config.defiRouterId,
      config.defiRouterParityId,
      config.usdcSac,
      config.eurcSac,
      config.xlmSac,
      config.ozWebauthnVerifier,
      config.ozEd25519Verifier,
      config.xoxnoController,
      config.xoxnoPositionNft,
      config.soroswapRouter,
      config.paritySoroswapRouter,
    ].filter(Boolean)
  );
}

export default config;
