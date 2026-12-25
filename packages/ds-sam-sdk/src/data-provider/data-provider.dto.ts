import type { CommissionDetails } from '@marinade.finance/ds-sam-calc'

export type RawScoredValidatorDto = {
  voteAccount: string
  revShare: {
    auctionEffectiveBidPmpe: number
    activatingStakePmpe: number
    bidPmpe: number
    inflationPmpe: number
    mevPmpe: number
    blockPmpe: number
    totalPmpe: number
    calcEffParticipatingBidPmpe: number
    bondObligationPmpe: number
    onchainDistributedPmpe: number
  }
  marinadeSamTargetSol: number
  values?: {
    bondBalanceSol?: number
    marinadeActivatedStakeSol?: number
    projectedUndelegation?: number
    paidUndelegationSol?: number
    samBlacklisted?: boolean
    commissions?: CommissionDetails
  }
  epoch: number
}

export type AuctionHistory = {
  epoch: number
  winningTotalPmpe: number
  validators: RawScoredValidatorDto[]
}

export type RawBlacklistResponseDto = string // csv

export type RawCurrentBlacklistRowDto = {
  vote_account: string
  code: string
  source: string
  auction_epoch: number | null
}
export type RawBlacklistExemptDto = {
  vote_account: string
  rule: string
  until_epoch: number | null
}
export type RawCurrentBlacklistDto = {
  rows: RawCurrentBlacklistRowDto[]
  exempt: RawBlacklistExemptDto[]
}

export type RawValidatorQualityDto = {
  vote_account: string
  blocks_produced: number | null
  blocks_with_sandwiches: number | null
  sandwich_rate_30d: number | null
  wide_sandwich_rate_30d: number | null
  slot_duration_median_ms: number | null
  // Other properties ignored
}
export type RawValidatorQualityResponseDto = {
  epoch: number
  validators: RawValidatorQualityDto[]
}

export type RawBlacklistRulesInputs = {
  auctionEpoch: number
  current: RawCurrentBlacklistDto
  // Keyed by epoch; an epoch the API had no rows for is an empty array
  quality: Record<string, RawValidatorQualityDto[]>
}

export type RawTvlResponseDto = {
  total_virtual_staked_sol: number
  marinade_native_stake_sol: number
  // Other properties ignored
}

export type RawBondDto = {
  pubkey: string
  vote_account: string
  authority: string
  cpmpe: string
  funded_amount: string
  effective_amount: string
  remaining_witdraw_request_amount: string
  remainining_settlement_claim_amount: string
  updated_at: string
  epoch: number
  max_stake_wanted: string
  inflation_commission_bps: string | null
  mev_commission_bps: string | null
  block_commission_bps: string | null
}
export type RawBondsResponseDto = {
  bonds: RawBondDto[]
}

export type RawValidatorMevInfoDto = {
  vote_account: string
  mev_commission_bps: number
  epoch: number
}
export type RawMevInfoResponseDto = {
  validators: RawValidatorMevInfoDto[]
}

export type RawRewardsRecordDto = [number, number] // [epoch, SOL]
export type RawSlotsPerYearRecordDto = [number, number] // [epoch, nominal slots per year]
export type RawRewardsResponseDto = {
  rewards_mev: RawRewardsRecordDto[]
  rewards_inflation_est: RawRewardsRecordDto[]
  rewards_block: RawRewardsRecordDto[]
  // Absent in artifacts archived before the API published the nominal.
  slots_per_year?: RawSlotsPerYearRecordDto[]
}

export type RawEpochStatDto = {
  epoch: number
  activated_stake: string
  marinade_stake: string
  marinade_native_stake: string
  version: string | null
  commission_advertised: number | null
  inflation_rewards_commission_bps?: number | null
  // null in an Alpenglow epoch, and when the collector has no data
  credits: number | null
  // null in a tower epoch; absent in older API responses
  vote_reward_lamports?: number | null
  // activated_stake of the previous epoch; null without it, absent in older API responses
  epoch_stake?: string | null
  // assigned leader slots, not produced blocks
  leader_slots?: number
  epoch_end_at: string | null
  // SIMD-0357 verdict at the last snapshot of the epoch; absent in older API responses
  vat_eligible?: boolean | null
  // SIMD-0357 verdict of the chain at the boundary ending the epoch; absent in older API responses
  vat_admitted?: boolean | null
  // Other properties ignored
}
export type RawValidatorDto = {
  identity: string
  vote_account: string
  activated_stake: string
  marinade_stake: string
  marinade_native_stake: string
  dc_country: string | null
  dc_asn: number | null
  dc_aso: string | null
  version: string | null
  // effective is measured from the epoch's distributed inflation rewards; advertised is the vote account's own u8
  commission_effective: number | null
  // The bps behind commission_effective, which rounds it up to a whole percent; absent in older API responses
  commission_effective_bps?: number | null
  commission_advertised: number | null
  inflation_rewards_commission_bps?: number | null
  credits: number | null
  epoch_stats: RawEpochStatDto[]
  foundation_stake: string
  self_stake: string
  // SIMD-0357 eligibility of the running epoch; absent in older API responses
  vat_eligible?: boolean | null
  // no_bls_key, no_stake, low_balance or below_cutoff; absent in older API responses
  vat_rejection_reason?: string | null
  // Other properties ignored
}
export type RawValidatorsResponseDto = {
  validators: RawValidatorDto[]
  // Other properties ignored
}

export type RawSourceData = {
  validators: RawValidatorsResponseDto
  mevInfo: RawMevInfoResponseDto
  bonds: RawBondsResponseDto
  tvlInfo: RawTvlResponseDto
  // Empty when `blacklistRules` decide the blacklist from `blacklistRulesInputs`
  blacklist: RawBlacklistResponseDto
  rewards: RawRewardsResponseDto
  auctions: RawScoredValidatorDto[]
  blacklistRulesInputs?: RawBlacklistRulesInputs
}

/** All override values are in decimal (0–1) scale, e.g. 5% = 0.05; cpmpe in SOL units */
export type SourceDataOverrides = {
  inflationCommissionsDec: Map<string, number | undefined>
  mevCommissionsDec: Map<string, number | undefined>
  blockRewardsCommissionsDec: Map<string, number | undefined>
  cpmpesDec: Map<string, number | undefined>
}
