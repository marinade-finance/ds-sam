import type { BlacklistAuctionDecision } from './blacklist/evaluate'
import type Decimal from 'decimal.js'

export const VAT_REJECTION_REASONS = ['no_bls_key', 'no_stake', 'low_balance', 'below_cutoff'] as const
export type VatRejectionReason = (typeof VAT_REJECTION_REASONS)[number]

export type AuctionResult = {
  auctionData: AuctionData
  winningTotalPmpe: number
}

export type AuctionData = Omit<AggregatedData, 'validators'> & {
  validators: AuctionValidator[]
}

export type StakeAmounts = {
  networkTotalSol: number
  marinadeSamTvlSol: number
  marinadeRemainingSamSol: number
}

export type AggregatedData = {
  epoch: number
  validators: AggregatedValidator[]
  rewards: Rewards
  slotParams: SlotParams
  stakeAmounts: StakeAmounts
  blacklist: Set<string>
  // Staked validators below the VAT minimum left in because the chain gave no verdict
  unknownVatVerdict: string[]
  // Set when `blacklistRules` decided the blacklist in this auction
  blacklistDecision?: BlacklistAuctionDecision
}

// The slot-time regime the inflation input was normalised to, and the epoch that regime belongs to.
export type SlotParams = {
  // Protocol nominal, drives per-epoch inflation magnitude — never a measurement.
  slotsPerYear: number
  epoch: number
}

export type EpochStats = {
  epoch: number
  totalActivatedStake: Decimal
  // totalActivatedStake of the previous epoch, the stake agave pays the Alpenglow vote reward on
  epochStake: Decimal | null
  marinadeActivatedStake: Decimal
  voteCredits: number | null
  voteRewardLamports: number | null
  leaderSlots: number
}

export type ValidatorAuctionStake = {
  externalActivatedSol: number
  marinadeSamTargetSol: number
}

export type SamIneligibilityGate =
  | 'blacklist'
  | 'clientVersion'
  | 'uptime'
  | 'unresolvedCommission'
  | 'pendingCommissionRaise'
  | 'vatIneligible'
  | 'noBond'
  | 'revShareBelowFloor'

export type AuctionValidator = AggregatedValidator & {
  revShare: RevShare
  bidTooLowPenalty: BidTooLowPenalty
  bondForcedUndelegation: BondForcedUndelegation
  samEligible: boolean
  samIneligibilityGate: SamIneligibilityGate | null
  // Failing gates in gate order. When not empty, the first is samIneligibilityGate
  samIneligibilityGates: Exclude<SamIneligibilityGate, 'revShareBelowFloor'>[]
  backstopEligible: boolean
  samBlocked: boolean
  auctionStake: ValidatorAuctionStake
  lastCapConstraint: AuctionConstraint | null
  stakePriority: number
  unstakePriority: number
  maxBondDelegation: number
  bondSamStakeCapSol: number
  unprotectedStakeCapSol: number
  unprotectedStakeSol: number
  minBondPmpe: number
  idealBondPmpe: number
  minUnprotectedReserve: number
  idealUnprotectedReserve: number
  // Infinity when marinadeActivatedStakeSol or expectedMaxEffBidPmpe is 0 (serializes to null in JSON).
  bondGoodForNEpochs: number
  bondSamHealth: number
}

export type AggregatedValidator = {
  voteAccount: string
  clientVersion: string
  voteCredits: number | null
  aso: string
  country: string
  bondBalanceSol: number | null
  claimableBondBalanceSol: number | null
  lastBondBalanceSol: number | null
  totalActivatedStakeSol: number
  marinadeActivatedStakeSol: number
  lastMarinadeActivatedStakeSol: number | null
  lastSamBlacklisted: boolean | null
  inflationCommissionDec: number | null
  mevCommissionDec: number | null
  blockRewardsCommissionDec: number | null
  bidCpmpe: number | null
  maxStakeWanted: number | null
  foundationStakeSol: number
  selfStakeSol: number
  // SIMD-0357: false only when the chain refused at the last boundary and still below minimum
  vatEligible?: boolean | null
  // The first SIMD-0357 check that fails; null when admitted, unknown or not one of these values
  vatRejectionReason?: VatRejectionReason | null
  epochStats: EpochStats[]
  auctions: AuctionHistoryStats[]
  values: AuctionValidatorValues
}

export type AuctionValidatorValues = {
  bondBalanceSol: number | null
  marinadeActivatedStakeSol: number
  marinadeLiquidStakeSol: number
  // finalized after the auction: max(0, marinadeSamTargetSol - marinadeLiquidStakeSol); consumed by the native delegation bot as its stake weight
  marinadeNativeTargetSol: number
  bondRiskFeeSol: number
  paidUndelegationSol: number
  samBlacklisted: boolean
  commissions: CommissionDetails
}

export type CommissionDetails = {
  // values used to calculate total PMPE
  inflationCommissionDec: number | null
  mevCommissionDec: number
  blockRewardsCommissionDec: number
  // detailed breakdown of commission settings
  inflationCommissionOnchainDec: number | null
  // Recorded because the two API fields have different derivations and have swapped fleet-wide unnoticed
  inflationCommissionOnchainSource?: 'effective' | 'advertised'
  inflationCommissionAdvertisedDec?: number | null
  inflationCommissionInBondDec: number | null
  inflationCommissionOverrideDec?: number
  mevCommissionOnchainDec: number | null
  mevCommissionInBondDec: number | null
  mevCommissionOverrideDec?: number
  // Absent until SIMD-0123 gives block revenue its own rate; optional so objects serialized before it still type-check
  blockRewardsCommissionOnchainDec?: number | null
  blockRewardsCommissionInBondDec: number | null
  blockRewardsCommissionOverrideDec?: number
  bidCpmpeInBondDec?: number | null
  bidCpmpeOverrideDec?: number
  minimalCommissionDec?: number
}

// Per-epoch auction history for a validator, derived from the scoring API.
// Lives here (not in the SDK data-provider) so it can back AuctionValidator's
// `auctions` field without the calc layer importing the SDK's IO module.
export type AuctionHistoryStats = {
  epoch: number
  winningTotalPmpe: number
  auctionEffectiveBidPmpe: number
  activatingStakePmpe: number
  effParticipatingBidPmpe: number
  bidPmpe: number
  totalPmpe: number
  bondObligationPmpe: number
  commissions: CommissionDetails
  marinadeActivatedStakeSol?: number
}

export type Rewards = {
  inflationPmpe: number
  mevPmpe: number
  blockPmpe: number
}

export type RevShare = {
  // total value that the validator shares with stakers
  totalPmpe: number
  // particles of totalPmpe per type
  inflationPmpe: number
  mevPmpe: number
  bidPmpe: number
  blockPmpe: number
  // what has already been shared on-chain via commissions
  onchainDistributedPmpe: number
  // assumption what the validator will share through bonds
  bondObligationPmpe: number
  // what is the PMPE to be charged directly from the bond as static bidding PMPE taken from bonds' CPMPE argument
  auctionEffectiveStaticBidPmpe: number
  auctionEffectiveBidPmpe: number
  // PMPE the validator pays for new activating stake it receives
  activatingStakePmpe: number
  bidTooLowPenaltyPmpe: number
  effParticipatingBidPmpe: number
  expectedMaxEffBidPmpe: number
  blacklistPenaltyPmpe: number
}

export type BidTooLowPenalty = {
  coef: number
  base: number
}

export type BondForcedUndelegation = {
  coef: number
  base: number
  value: number
}

export type AuctionConstraintsConfig = {
  totalCountryStakeCapSol: number
  totalAsoStakeCapSol: number
  marinadeCountryStakeCapSol: number
  marinadeAsoStakeCapSol: number
  marinadeValidatorStakeCapSol: number
  unprotectedValidatorStakeCapSol: number
  minBondBalanceSol: number
  minMaxStakeWanted: number
  minBondEpochs: number
  idealBondEpochs: number
  minUnprotectedStakeToDelegateSol: number
  unprotectedDelegatedStakeDec: number
  unprotectedFoundationStakeDec: number
  bondObligationSafetyMult: number
  bondSamHealthMult: number
}

export enum AuctionConstraintType {
  COUNTRY = 'COUNTRY',
  ASO = 'ASO',
  VALIDATOR = 'VALIDATOR',
  BOND = 'BOND',
  WANT = 'WANT',
  RISK = 'RISK',
}

export type AuctionConstraint = {
  constraintType: AuctionConstraintType
  constraintName: string
  totalStakeSol: number
  totalLeftToCapSol: number
  marinadeStakeSol: number
  marinadeLeftToCapSol: number
  validators: AuctionValidator[]
}
