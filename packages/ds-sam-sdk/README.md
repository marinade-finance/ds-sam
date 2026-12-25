# ds-sam-sdk

SDK for Marinade's DS-SAM - max yield - auction evaluation tool.

## SDK Configuration

```typescript
{
  // Fetch source data from APIs or from local files
  inputsSource: 'APIS' | 'FILES'
  // Directory where to write/read input data (optional)
  inputsCacheDirPath?: string
  // Whether to cache input data (optional)
  cacheInputs?: boolean

  // Base URL of the API to get validators info from
  validatorsApiBaseUrl: string
  // Base URL of the API to get bonds from
  bondsApiBaseUrl: string
  // Base URL of the API to get TVL info from
  tvlInfoApiBaseUrl: string
  // Base URL of the API to get blacklist from
  blacklistApiBaseUrl: string
  // Base URL of the API to get snapshots from
  snapshotsApiBaseUrl: string
  // Base URL of the scoring API
  scoringApiBaseUrl: string

  // How many epochs in the past to fetch rewards for
  rewardsEpochsCount: number
  // How many epochs in the past to validators uptimes for
  validatorsUptimeEpochsCount: number
  // Threshold of minimal validator uptime to be eligible (e.g. 0.8 for 80%)
  validatorsUptimeThresholdDec: number
  // Validators client version definition to be eligible
  validatorsClientVersionSemverExpr: string
  // Max effective commission of a validator to be eligible
  validatorsMaxEffectiveCommissionDec: number

  // How many historical bids to consider when deciding how much to charge for
  // the BidTooLowPenalty
  bidTooLowPenaltyHistoryEpochs: number

  // Cap of Marinade stake share in a single country
  maxMarinadeStakeConcentrationPerCountryDec: number
  // Cap of Marinade stake share with a single ASO
  maxMarinadeStakeConcentrationPerAsoDec: number
  // Cap of global stake share in a single country
  maxNetworkStakeConcentrationPerCountryDec: number
  // Cap of global stake share with a single ASO
  maxNetworkStakeConcentrationPerAsoDec: number
  // Cap of Marinade stake share on a single validator
  maxMarinadeTvlSharePerValidatorDec: number

  // The minimal bond balance to have to get and retain any stake
  minBondBalanceSol: number
  // Bond at or below this is no bond: one stake account's floor (1 SOL + rent) fund_settlement never takes
  noBondBalanceSol: number

  // Minimum commission a validator can set on bonds.
  // Prevents validators from setting excessively negative commissions.
  // This is expected to be a negative value, allowing a validator to share
  // additional rewards beyond 100%, but protecting against accidental overcommitment.
  minimalCommission: number

  // Multiplier for bond balance requirements when calculating stake caps constraints.
  // We assume some bond balance for the stake is required and multiply the calculated bond requirement
  // by this factor must be in interval [1.0, 2.0].
  bondObligationSafetyMult: number

  // Validator vote accounts to collect debug info for
  debugVoteAccounts: string[]

  // Whether and how verbose to print logs during auction processing
  logVerbosity: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
}
```

## Rerunning without a fetch

`DsSamSDK.prepareAuctionData()` returns the pre-evaluation `AuctionData`, the same data `auction()` builds before
`new Auction(...)`. A consumer can rerun the auction from it (e.g. with edited inputs) without fetching or
re-aggregating. `evaluate()` mutates its inputs, so clone the data first if you keep the original around.
`structuredClone` throws on the `Decimal` values in `validators[].epochStats`; drop that field, which `Auction` never
reads, or clone it with `new Decimal(value)`.

## Eligibility helpers

`computeSamEligibilityThresholds`, `samIneligibilityGate`, `samIneligibilityGates`, `samPmpeThreshold` and
`isBackstopEligible` (exported from the package root and from `./eligibility`) expose the SAM eligibility rule as pure
functions, so a consumer can recompute a single validator's eligibility (e.g. after an override) with the SDK's own
logic.

`AuctionValidator.samIneligibilityGate` carries the gate that refused the validator, `'revShareBelowFloor'` when no
gate fired but `revShare.totalPmpe` is below `samPmpeThreshold`, and `null` when eligible. `samIneligibilityGates`
lists every gate that refuses the validator, in gate order, and is empty when none fired.

The `pendingCommissionRaise` gate refuses a validator whose inflation commission is about to rise above
`validatorsMaxEffectiveCommissionDec`. A raise reaches rewards two epochs after it is made, so the gate reads the higher
of the vote account's current rate and its rate at the last epoch boundary, capped by the in-bond commission, and
compares it with the rate the auction prices. Lowering the commission after the boundary does not clear the gate until
the raise has been applied. Pricing and penalties keep using the effective rate, and once the raise is effective the
gate no longer fires.

The `vatIneligible` gate refuses a validator that the chain refused at the last epoch boundary (validators-api
`epoch_stats[].vat_admitted: false`) and that is still below the VAT minimum in the running epoch (`vat_eligible:
false`). When the verdict is unknown the validator is not cut, and a warning and `AuctionData.unknownVatVerdict` list
the staked validators below the VAT minimum it leaves in. `null` never refuses a validator. `vatRejectionReason` keeps
the first SIMD-0357 check that fails.

## Browser-safe entry

`dist/src/engine.js` re-exports `Auction`, `AuctionConstraints`, `Debug`, `buildAuctionConstraintsConfig`, the
eligibility helpers and `LogVerbosity`, without `sdk.ts`'s `fs`/`axios` data provider. Import it by its deep path,
e.g. `@marinade.finance/ds-sam-sdk/dist/src/engine.js`.