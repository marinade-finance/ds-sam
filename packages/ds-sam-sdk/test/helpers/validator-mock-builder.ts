import Decimal from 'decimal.js'

import type { RawBondDto, RawValidatorDto, RawValidatorMevInfoDto } from '../../src'
import type { RawScoredValidatorDto } from '../../src/data-provider/data-provider.dto'

const infiniteGenerator = function* (prefix: string, padding: number) {
  for (let i = 0; ; i++) {
    yield `${prefix}${i.toString().padStart(padding, '0')}`
  }
}
export const generateVoteAccounts = (label = '') => infiniteGenerator(`vote-acc-${label}-`, 10)
export const generateIdentities = () => infiniteGenerator('identity-', 10)

// Fixed anchor, never `Date.now()`, so mock epoch_end_at stays snapshot-stable.
const EPOCH_END_ANCHOR_MS = Date.parse('2026-01-01T00:00:00.000Z')
// Off the 48h nominal on purpose, so nothing can pass by assuming a fixed epoch length.
const MOCK_EPOCH_DURATION_SECONDS = 50.6 * 3600

export type BondDataType = {
  stakeWanted: number
  cpmpe: number
  balance: number
  bondInflationCommission?: number | null
  bondMevCommission?: number | null
  bondBlockCommission?: number | null
}

export class ValidatorMockBuilder {
  private inflationCommission = 0
  private inflationCommissionSources: { effective: number | null; advertised: number | null } | null = null
  private commissionEffectiveBps: number | null = null
  private closedEpochInflationCommission?: number | null
  private closedEpochInflationRewardsCommissionBps?: number
  private inflationRewardsCommissionBps?: number
  private mevCommission: number | null = null
  private isBlacklisted = false
  private credits: (number | null)[] = []
  private voteRewards: (number | null)[] = []
  private leaderSlots = 0
  private nativeStake = 0
  private liquidStake = 0
  private externalStake = 0
  private version = '4.1.0'
  // undefined leaves the key out, as an older API response does
  private vatEligible: boolean | null | undefined = null
  private closedEpochVatEligible: boolean | null | undefined = null
  private lastEpochVatAdmitted: boolean | null | undefined = undefined
  // How many epochs back the newest closed epoch is; 2 leaves the last epoch open
  private newestClosedEpochAgo = 1
  private vatRejectionReason: string | null | undefined = undefined
  private bond: BondDataType | null = null
  private country: string | null = null
  private aso: string | null = null
  private auctionEntries: {
    epoch: number
    marinadeSamTargetSol: number
    totalPmpe: number
    bondObligationPmpe: number
    onchainDistributedPmpe: number
  }[] = []
  private auctionOnlyFlag = false

  constructor(
    public readonly voteAccount: string,
    public readonly identity: string,
  ) {}

  withEligibleDefaults(): this {
    this.inflationCommission = 5
    this.mevCommission = 80
    this.isBlacklisted = false
    this.credits = Array.from({ length: 10 }, () => 432_000 - Math.round(Math.random() * 10_000))
    this.nativeStake = 50_000
    this.liquidStake = 100_000
    this.externalStake = 200_000
    this.bond = {
      stakeWanted: 150_000,
      cpmpe: 0,
      balance: 1000,
      bondInflationCommission: null,
      bondMevCommission: null,
      bondBlockCommission: null,
    }
    return this
  }

  withCountry(country: string): this {
    this.country = country
    return this
  }

  withAso(aso: string): this {
    this.aso = aso
    return this
  }

  withInflationCommission(commission: number): this {
    this.inflationCommission = commission
    this.inflationCommissionSources = null
    return this
  }

  // The API serves the two fields independently; only setting them apart can produce the "unknown rate" case
  withInflationCommissionSources(sources: { effective: number | null; advertised: number | null }): this {
    this.inflationCommissionSources = sources
    return this
  }

  withClosedEpochInflationCommission(commission: number | null): this {
    this.closedEpochInflationCommission = commission
    return this
  }

  withClosedEpochInflationRewardsCommissionBps(bps: number): this {
    this.closedEpochInflationRewardsCommissionBps = bps
    return this
  }

  withInflationRewardsCommissionBps(bps: number): this {
    this.inflationRewardsCommissionBps = bps
    return this
  }

  withCommissionEffectiveBps(bps: number | null): this {
    this.commissionEffectiveBps = bps
    return this
  }

  withMevCommission(commission: number): this {
    this.mevCommission = commission
    return this
  }

  withNativeStake(stake: number): this {
    this.nativeStake = stake
    return this
  }

  withLiquidStake(stake: number): this {
    this.liquidStake = stake
    return this
  }

  withExternalStake(stake: number): this {
    this.externalStake = stake
    return this
  }

  withCredits(...credits: (number | null)[]): this {
    this.credits = credits
    return this
  }

  // Index 0 is the current epoch, as in `withCredits`
  withVoteRewards(...voteRewards: (number | null)[]): this {
    this.voteRewards = voteRewards
    return this
  }

  withLeaderSlots(leaderSlots: number): this {
    this.leaderSlots = leaderSlots
    return this
  }

  withGoodPerformance(): this {
    return this.withCredits(...Array.from({ length: 10 }, () => 432000 - Math.round(Math.random() * 10000)))
  }

  withBadPerformance(): this {
    return this.withCredits(...Array.from({ length: 10 }, () => Math.round(Math.random() * 10000)))
  }

  blacklisted(): this {
    this.isBlacklisted = true
    return this
  }

  withBond(bond: BondDataType | null): this {
    this.bond = bond
    return this
  }

  withVersion(version: string): this {
    this.version = version
    return this
  }

  // Sets the newest closed epoch too, unless withClosedEpochVatEligible follows
  withVatEligible(vatEligible: boolean | null | undefined): this {
    this.vatEligible = vatEligible
    this.closedEpochVatEligible = vatEligible
    return this
  }

  withClosedEpochVatEligible(closedEpochVatEligible: boolean | null | undefined): this {
    this.closedEpochVatEligible = closedEpochVatEligible
    return this
  }

  // The chain verdict on the epoch before the running one
  withLastEpochVatAdmitted(lastEpochVatAdmitted: boolean | null | undefined): this {
    this.lastEpochVatAdmitted = lastEpochVatAdmitted
    return this
  }

  withLastEpochStillOpen(): this {
    this.newestClosedEpochAgo = 2
    return this
  }

  withVatRejectionReason(vatRejectionReason: string | null | undefined): this {
    this.vatRejectionReason = vatRejectionReason
    return this
  }

  auctionOnly(): this {
    this.auctionOnlyFlag = true
    return this
  }

  isAuctionOnly(): boolean {
    return this.auctionOnlyFlag
  }

  withAuctionEntry(params: {
    epoch: number
    marinadeSamTargetSol: number
    totalPmpe: number
    bondObligationPmpe: number
    onchainDistributedPmpe: number
  }): this {
    this.auctionEntries.push(params)
    return this
  }

  hasAuctionEntry(): boolean {
    return this.auctionEntries.length > 0
  }

  toRawBondDto(currentEpoch: number): RawBondDto | null {
    const { bond } = this
    if (!bond) {
      return null
    }

    const { balance, cpmpe, stakeWanted, bondBlockCommission, bondInflationCommission, bondMevCommission } = bond
    return {
      pubkey: '@todo some bond account',
      vote_account: this.voteAccount,
      authority: this.voteAccount,
      cpmpe: new Decimal(cpmpe).mul(1e9).toString(),
      funded_amount: new Decimal(balance).mul(1e9).toString(),
      effective_amount: new Decimal(balance).mul(1e9).toString(),
      remaining_witdraw_request_amount: '0',
      remainining_settlement_claim_amount: '0',
      updated_at: 'some date',
      epoch: currentEpoch,
      max_stake_wanted: new Decimal(stakeWanted).mul(1e9).toString(),
      inflation_commission_bps: bondInflationCommission != null ? String(bondInflationCommission * 100) : null,
      mev_commission_bps: bondMevCommission != null ? String(bondMevCommission * 100) : null,
      block_commission_bps: bondBlockCommission != null ? String(bondBlockCommission * 100) : null,
    }
  }

  toRawBlacklistResponseDtoRow(): string | null {
    return this.isBlacklisted ? `${this.voteAccount},DUMMY_REASON` : null
  }

  toRawValidatorMevInfoDto(): RawValidatorMevInfoDto | null {
    const { mevCommission } = this
    return mevCommission === null
      ? null
      : {
          vote_account: this.voteAccount,
          mev_commission_bps: mevCommission * 100,
          epoch: 0, // TODO?
        }
  }

  toRawAuctionEntryDtos(): RawScoredValidatorDto[] {
    return this.auctionEntries.map(
      ({ epoch, marinadeSamTargetSol, totalPmpe, bondObligationPmpe, onchainDistributedPmpe }) =>
        ({
          voteAccount: this.voteAccount,
          epoch,
          marinadeSamTargetSol,
          revShare: {
            totalPmpe,
            bondObligationPmpe,
            onchainDistributedPmpe,
            bidPmpe: 0,
            inflationPmpe: 0,
            mevPmpe: 0,
            blockPmpe: 0,
            auctionEffectiveBidPmpe: 0,
            activatingStakePmpe: 0,
            calcEffParticipatingBidPmpe: 0,
          },
        }) as RawScoredValidatorDto,
    )
  }

  toRawValidatorDto(currentEpoch: number): RawValidatorDto {
    const inflationCommission = this.inflationCommission
    return {
      identity: this.identity,
      vote_account: this.voteAccount,
      activated_stake: new Decimal(this.nativeStake + this.liquidStake + this.externalStake).mul(1e9).toString(),
      marinade_stake: new Decimal(this.liquidStake).mul(1e9).toString(),
      marinade_native_stake: new Decimal(this.nativeStake).mul(1e9).toString(),
      dc_country: this.country ?? 'CZ' + Math.random().toString(),
      dc_asn: 1000 + Math.random(),
      dc_aso: this.aso ?? 'AWS' + Math.random().toString(),
      version: this.version,
      commission_effective: this.inflationCommissionSources
        ? this.inflationCommissionSources.effective
        : inflationCommission,
      commission_effective_bps: this.commissionEffectiveBps,
      commission_advertised: this.inflationCommissionSources
        ? this.inflationCommissionSources.advertised
        : inflationCommission,
      ...(this.inflationRewardsCommissionBps === undefined
        ? {}
        : { inflation_rewards_commission_bps: this.inflationRewardsCommissionBps }),
      credits: this.credits[0] ?? 0,
      epoch_stats: this.credits.map((credits, e) => ({
        epoch: currentEpoch - e,
        activated_stake: new Decimal(this.nativeStake + this.liquidStake + this.externalStake).mul(1e9).toString(),
        marinade_stake: new Decimal(this.liquidStake).mul(1e9).toString(),
        marinade_native_stake: new Decimal(this.nativeStake).mul(1e9).toString(),
        version: this.version,
        commission_advertised:
          e === 1 && this.closedEpochInflationCommission !== undefined
            ? this.closedEpochInflationCommission
            : inflationCommission,
        ...(e === 1 && this.closedEpochInflationRewardsCommissionBps !== undefined
          ? { inflation_rewards_commission_bps: this.closedEpochInflationRewardsCommissionBps }
          : {}),
        credits: credits,
        vote_reward_lamports: this.voteRewards[e] ?? null,
        epoch_stake: new Decimal(this.nativeStake + this.liquidStake + this.externalStake).mul(1e9).toString(),
        leader_slots: this.leaderSlots,
        epoch_end_at:
          e < this.newestClosedEpochAgo
            ? null
            : new Date(EPOCH_END_ANCHOR_MS - (e - 1) * MOCK_EPOCH_DURATION_SECONDS * 1000).toISOString(),
        ...(e === this.newestClosedEpochAgo && this.closedEpochVatEligible !== undefined
          ? { vat_eligible: this.closedEpochVatEligible }
          : {}),
        ...(e === 1 && this.lastEpochVatAdmitted !== undefined ? { vat_admitted: this.lastEpochVatAdmitted } : {}),
      })),
      self_stake: '0',
      foundation_stake: '0',
      ...(this.vatEligible === undefined ? {} : { vat_eligible: this.vatEligible }),
      ...(this.vatRejectionReason === undefined ? {} : { vat_rejection_reason: this.vatRejectionReason }),
    }
  }
}
