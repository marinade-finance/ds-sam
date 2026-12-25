import fs from 'fs'

import {
  BASELINE_SLOTS_PER_YEAR,
  blacklistRulesEpochs,
  calcEffParticipatingBidPmpe,
  evaluateBlacklistRules,
  InputsSource,
  effectiveCommissions,
  VAT_REJECTION_REASONS,
  winningTotalPmpeOf,
} from '@marinade.finance/ds-sam-calc'
import { lamportsToSol } from '@marinade.finance/ts-common/dist/src/browser'
import axios from 'axios'
import Decimal from 'decimal.js'

import { blacklistRulesData, parseCurrentBlacklist } from './blacklist-rules'

import type {
  RawBlacklistResponseDto,
  RawBlacklistRulesInputs,
  RawCurrentBlacklistDto,
  RawValidatorQualityDto,
  RawValidatorQualityResponseDto,
  RawBondsResponseDto,
  RawMevInfoResponseDto,
  RawRewardsRecordDto,
  RawRewardsResponseDto,
  RawSourceData,
  RawTvlResponseDto,
  RawValidatorsResponseDto,
  RawScoredValidatorDto,
  SourceDataOverrides,
  AuctionHistory,
  RawEpochStatDto,
  RawValidatorDto,
} from './data-provider.dto'
import type {
  AggregatedData,
  AggregatedValidator,
  AuctionHistoryStats,
  BlacklistAuctionDecision,
  DsSamConfig,
  SlotParams,
  VatRejectionReason,
} from '@marinade.finance/ds-sam-calc'

function parseVatRejectionReason(reason: string | null | undefined): VatRejectionReason | null {
  return VAT_REJECTION_REASONS.find(known => known === reason) ?? null
}

/** The epoch the auction runs in: one after the last epoch with an inflation estimate. */
export const auctionEpochOf = (rewards: RawRewardsResponseDto): number =>
  rewards.rewards_inflation_est.reduce((epoch, entry) => Math.max(epoch, entry[0]), 0) + 1

const voteAccountCommissionDec = (
  source: Pick<RawEpochStatDto, 'commission_advertised' | 'inflation_rewards_commission_bps'> | undefined,
): number | null => {
  if (source?.inflation_rewards_commission_bps != null) {
    return source.inflation_rewards_commission_bps / 10_000
  }
  return source?.commission_advertised != null ? source.commission_advertised / 100 : null
}

const upcomingInflationCommissionDec = (
  validator: RawValidatorDto,
  lastClosedEpoch: RawEpochStatDto | undefined,
): number | null => {
  const rates = [voteAccountCommissionDec(validator), voteAccountCommissionDec(lastClosedEpoch)].filter(
    (dec): dec is number => dec != null,
  )
  return rates.length > 0 ? Math.max(...rates) : null
}

export class DataProvider {
  constructor(
    protected readonly config: DsSamConfig,
    private readonly dataSource: InputsSource,
  ) {
    this.validateConfig()
  }

  private validateConfig() {
    if (this.config.blacklistRules && this.config.blacklistFilePath) {
      throw new Error('--blacklist-file is not read when blacklistRules decide the blacklist')
    }
    switch (this.dataSource) {
      case InputsSource.APIS:
        if (this.config.cacheInputs && !this.config.inputsCacheDirPath) {
          throw new Error('Cannot cache inputs without cache directory path configured')
        }
        if (this.config.cacheInputs && this.config.blacklistFilePath) {
          throw new Error(
            'Cannot cache inputs while reading the blacklist from a local file: ' +
              'the cached blacklist.csv would be indistinguishable from an API snapshot',
          )
        }
        break
      case InputsSource.FILES:
        if (!this.config.inputsCacheDirPath) {
          throw new Error(`Missing inputs cache directory path for inputs source: ${this.dataSource}`)
        }
        if (this.config.cacheInputs) {
          throw new Error(`Caching inputs not supported for inputs source: ${this.dataSource}`)
        }
        if (this.config.blacklistFilePath) {
          throw new Error(
            `--blacklist-file is not read for inputs source ${this.dataSource}: ` +
              'the blacklist comes from the cached inputs',
          )
        }
        break
      default:
        throw new Error(`Unsupported inputs source: ${String(this.dataSource)}`)
    }
  }

  // calculates a ratio of rewards to staked SOL in PMPE ('per 1000 SOL' per epoch)
  private aggregateRewardsRecords(
    activatedStakePerEpochs: Map<number, Decimal>,
    rawRewardsRecord: RawRewardsRecordDto[],
    series: string,
  ): number {
    const rewardsTotal = rawRewardsRecord.reduce(
      (agg, [epoch, rewards]) => {
        const stake = activatedStakePerEpochs.get(epoch)
        // Rewards in SOL (1e9) + stake in lamports (1e-0) + result in PMPE (1e3) = 1e12
        return stake && !stake.isZero()
          ? {
              epochs: agg.epochs + 1,
              total: agg.total.add(new Decimal(rewards).mul(1e12).div(stake)),
            }
          : agg
      },
      { epochs: 0, total: new Decimal(0) },
    )

    if (rewardsTotal.epochs === 0) {
      throw new Error(`No ${series} rewards epoch has a recorded stake to average over`)
    }
    return rewardsTotal.total.div(rewardsTotal.epochs).toNumber()
  }

  private resolveSlotsPerYear(rewards: RawRewardsResponseDto, epoch: number): number {
    const records = rewards.slots_per_year ?? []
    if (records.length === 0) {
      if (this.dataSource === InputsSource.APIS) {
        throw new Error('Missing slots_per_year in rewards data')
      }
      // Inputs cached before the API published the nominal can only hold pre-SIMD-0525 epochs.
      console.warn(`Cached rewards carry no slots_per_year, assuming the baseline for epoch ${epoch}`)
      return BASELINE_SLOTS_PER_YEAR
    }
    // The API reports the running epoch too, so the auction's own regime is always available there.
    const record = records.find(([recordEpoch]) => recordEpoch === epoch)
    if (record !== undefined) {
      return record[1]
    }
    if (this.dataSource === InputsSource.APIS) {
      throw new Error(`Missing slots_per_year for the auction epoch ${epoch}`)
    }
    // Caches taken before the producer emitted the running-epoch row stop one short of the auction
    // epoch; the newest regime they carry is the closest thing to it, and replay must not die on it.
    const latest = records.reduce((acc, r) => (r[0] > acc[0] ? r : acc))
    console.warn(`Cached rewards stop at epoch ${latest[0]}, using its nominal for auction epoch ${epoch}`)
    return latest[1]
  }

  // Per-epoch issuance scales with 1/slots_per_year, so a window spanning a slot-time change
  // averages two regimes and lags the current one by up to the window length unless normalised.
  private aggregateInflationRecords(
    activatedStakePerEpochs: Map<number, Decimal>,
    rewards: RawRewardsResponseDto,
    targetSlotsPerYear: number,
  ): number {
    const slotsPerYearByEpoch = new Map(rewards.slots_per_year ?? [])
    if (slotsPerYearByEpoch.size === 0) {
      return this.aggregateRewardsRecords(activatedStakePerEpochs, rewards.rewards_inflation_est, 'inflation')
    }

    const normalized = rewards.rewards_inflation_est
      // aggregateRewardsRecords drops epochs with no stake, so requiring a regime for them would
      // abort the run over a record that never reaches the average.
      .filter(([epoch]) => activatedStakePerEpochs.has(epoch))
      .map(([epoch, amount]): RawRewardsRecordDto => {
        const slotsPerYear = slotsPerYearByEpoch.get(epoch)
        if (slotsPerYear === undefined) {
          throw new Error(`Missing slots_per_year for epoch ${epoch}, which has an inflation estimate`)
        }
        // Exact identity rather than a 1.0 factor, so a window without a transition cannot move at all.
        return slotsPerYear === targetSlotsPerYear
          ? [epoch, amount]
          : [epoch, new Decimal(amount).mul(slotsPerYear).div(targetSlotsPerYear).toNumber()]
      })

    return this.aggregateRewardsRecords(activatedStakePerEpochs, normalized, 'inflation')
  }

  private processAuctions(input: RawScoredValidatorDto[]): AuctionHistory[] {
    const epochs = [...new Set(input.map(e => e.epoch))].sort((a, b) => b - a)
    return epochs.map(epoch => {
      const validators = input.filter(entry => entry.epoch === epoch)
      return {
        epoch,
        winningTotalPmpe: winningTotalPmpeOf(validators),
        validators,
      }
    })
  }

  extractAuctionHistoryStats(auction: AuctionHistory, validator: RawValidatorDto): AuctionHistoryStats {
    const entry = auction.validators.find(({ voteAccount }) => validator.vote_account === voteAccount)
    const { revShare, values } = entry ?? {
      revShare: null,
      values: null,
    }
    const commissions = values?.commissions ?? {
      inflationCommissionDec: 1,
      mevCommissionDec: 1,
      blockRewardsCommissionDec: 1,
      inflationCommissionOnchainDec: 1,
      inflationCommissionInBondDec: null,
      mevCommissionOnchainDec: null,
      mevCommissionInBondDec: null,
      blockRewardsCommissionOnchainDec: null,
      blockRewardsCommissionInBondDec: null,
    }
    if (revShare == null) {
      console.log(`validator ${validator.vote_account} did not participate in auction in epoch ${auction.epoch}`)
      return {
        epoch: auction.epoch,
        winningTotalPmpe: auction.winningTotalPmpe,
        auctionEffectiveBidPmpe: 0,
        activatingStakePmpe: 0,
        bidPmpe: 0,
        totalPmpe: 0,
        bondObligationPmpe: 0,
        effParticipatingBidPmpe: 0,
        commissions,
      }
    }
    return {
      epoch: auction.epoch,
      winningTotalPmpe: auction.winningTotalPmpe,
      auctionEffectiveBidPmpe: revShare.auctionEffectiveBidPmpe,
      activatingStakePmpe: revShare.activatingStakePmpe,
      bidPmpe: revShare.bidPmpe,
      totalPmpe: revShare.totalPmpe,
      bondObligationPmpe: revShare.bondObligationPmpe,
      effParticipatingBidPmpe: calcEffParticipatingBidPmpe(revShare, auction.winningTotalPmpe),
      commissions,
    }
  }

  /* eslint-disable complexity */
  private aggregateValidators(
    data: RawSourceData,
    blacklist: Set<string>,
    dataOverrides: SourceDataOverrides | null = null,
  ): { validators: AggregatedValidator[]; unknownVatVerdict: string[] } {
    const auctionHistoriesData = this.processAuctions(data.auctions)
    const runningEpoch = data.validators.validators.reduce(
      (max, v) => v.epoch_stats.reduce((m, es) => Math.max(m, es.epoch), max),
      -Infinity,
    )
    const unknownVatVerdict: string[] = []
    const validators = data.validators.validators.map((validator): AggregatedValidator => {
      const bond = data.bonds.bonds.find(({ vote_account }) => validator.vote_account === vote_account)
      const mev = data.mevInfo.validators.find(({ vote_account }) => validator.vote_account === vote_account)

      const inflationCommissionOverrideDec = dataOverrides?.inflationCommissionsDec?.get(validator.vote_account) ?? null
      const mevCommissionOverrideDec = dataOverrides?.mevCommissionsDec?.get(validator.vote_account) ?? null
      const blockRewardsCommissionOverrideDec =
        dataOverrides?.blockRewardsCommissionsDec?.get(validator.vote_account) ?? null
      const bidCpmpeOverrideDec = dataOverrides?.cpmpesDec?.get(validator.vote_account) ?? null

      let inflationCommissionInBondDec =
        bond?.inflation_commission_bps != null ? Number(bond.inflation_commission_bps) / 10_000 : null
      let mevCommissionInBondDec = bond?.mev_commission_bps != null ? Number(bond.mev_commission_bps) / 10_000 : null
      let blockRewardsCommissionInBondDec =
        bond?.block_commission_bps != null ? Number(bond.block_commission_bps) / 10_000 : null

      // No default: a missing rate must stay unknown, never collapse to 100% and silently zero the staker share
      const onchainCommission =
        validator.commission_effective != null
          ? {
              dec:
                validator.commission_effective_bps != null
                  ? validator.commission_effective_bps / 10_000
                  : validator.commission_effective / 100,
              source: 'effective' as const,
            }
          : validator.commission_advertised != null
            ? { dec: validator.commission_advertised / 100, source: 'advertised' as const }
            : null
      const inflationCommissionOnchainDec = onchainCommission?.dec ?? null
      const mevCommissionOnchainDec = mev ? mev.mev_commission_bps / 10_000 : null

      // data to be applied in calculation of rev share as it considers the overrides and bond commissions (note: it can be negative)
      const effective = effectiveCommissions(
        inflationCommissionOnchainDec,
        inflationCommissionInBondDec,
        mevCommissionOnchainDec,
        mevCommissionInBondDec,
      )
      let inflationCommissionDec = inflationCommissionOverrideDec ?? effective.inflationDec
      let mevCommissionDec = mevCommissionOverrideDec ?? effective.mevDec
      let blockRewardsCommissionDec = blockRewardsCommissionOverrideDec ?? blockRewardsCommissionInBondDec

      const bidCpmpeInBondDec = bond?.cpmpe != null ? lamportsToSol(bond.cpmpe).toNumber() : null
      const bidCpmpeDec = bidCpmpeOverrideDec ?? bidCpmpeInBondDec

      // safeguard against validator accidentally overly low commission to pay overly more than 100% of rewards
      let minimalCommissionDec: number | undefined = undefined
      if (inflationCommissionDec != null && inflationCommissionDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        inflationCommissionDec = this.config.minimalCommission
      }
      if (mevCommissionDec != null && mevCommissionDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        mevCommissionDec = this.config.minimalCommission
      }
      if (blockRewardsCommissionDec != null && blockRewardsCommissionDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        blockRewardsCommissionDec = this.config.minimalCommission
      }
      if (inflationCommissionInBondDec != null && inflationCommissionInBondDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        inflationCommissionInBondDec = this.config.minimalCommission
      }
      if (mevCommissionInBondDec != null && mevCommissionInBondDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        mevCommissionInBondDec = this.config.minimalCommission
      }
      if (blockRewardsCommissionInBondDec != null && blockRewardsCommissionInBondDec < this.config.minimalCommission) {
        minimalCommissionDec = this.config.minimalCommission
        blockRewardsCommissionInBondDec = this.config.minimalCommission
      }

      const lastAuctionHistory = auctionHistoriesData
        .flatMap(auction => auction.validators)
        .find(v => v.voteAccount === validator.vote_account)
      const auctions = auctionHistoriesData.map(auction => this.extractAuctionHistoryStats(auction, validator))
      const bondBalanceSol = bond ? lamportsToSol(bond.effective_amount).toNumber() : null
      const claimableBondBalanceSol = bond
        ? Math.max(
            0,
            lamportsToSol(new Decimal(bond.funded_amount).sub(bond.remainining_settlement_claim_amount)).toNumber(),
          )
        : null
      const marinadeLiquidStakeSol = lamportsToSol(validator.marinade_stake).toNumber()
      const marinadeActivatedStakeSol = lamportsToSol(
        new Decimal(validator.marinade_stake).add(validator.marinade_native_stake),
      ).toNumber()

      // False only when the chain refused at the last boundary and the running epoch still fails VAT
      const lastBoundaryStat = validator.epoch_stats.find(es => es.epoch === runningEpoch - 1)
      const lastBoundaryVatAdmitted = lastBoundaryStat?.vat_admitted
      if (
        validator.vat_eligible === false &&
        lastBoundaryVatAdmitted == null &&
        new Decimal(lastBoundaryStat?.activated_stake ?? 0).gt(0)
      ) {
        unknownVatVerdict.push(validator.vote_account)
      }
      const runningEpochVatEligible = validator.vat_eligible
      let vatEligible: boolean | null = null
      if (runningEpochVatEligible === false && lastBoundaryVatAdmitted === false) {
        vatEligible = false
      } else if (runningEpochVatEligible === true || lastBoundaryVatAdmitted === true) {
        vatEligible = true
      }

      return {
        voteAccount: validator.vote_account,
        clientVersion: validator.version ?? '0.0.0',
        voteCredits: validator.credits,
        vatEligible,
        vatRejectionReason: parseVatRejectionReason(validator.vat_rejection_reason),
        aso: validator.dc_aso ?? 'Unknown',
        country: validator.dc_country ?? 'Unknown',
        bondBalanceSol,
        claimableBondBalanceSol,
        lastBondBalanceSol: lastAuctionHistory?.values?.bondBalanceSol ?? null,
        lastMarinadeActivatedStakeSol: lastAuctionHistory?.values?.marinadeActivatedStakeSol ?? null,
        lastSamBlacklisted: lastAuctionHistory?.values?.samBlacklisted ?? null,
        totalActivatedStakeSol: lamportsToSol(validator.activated_stake).toNumber(),
        marinadeActivatedStakeSol,
        inflationCommissionDec,
        mevCommissionDec,
        blockRewardsCommissionDec,
        bidCpmpe: bidCpmpeDec,
        maxStakeWanted:
          this.config.minMaxStakeWanted != null && bond ? lamportsToSol(bond.max_stake_wanted).toNumber() : null,
        values: {
          bondBalanceSol,
          marinadeActivatedStakeSol,
          marinadeLiquidStakeSol,
          marinadeNativeTargetSol: 0,
          paidUndelegationSol: lastAuctionHistory?.values?.paidUndelegationSol ?? 0,
          bondRiskFeeSol: 0,
          samBlacklisted: blacklist.has(validator.vote_account),
          commissions: {
            inflationCommissionDec,
            mevCommissionDec: mevCommissionDec ?? 1,
            blockRewardsCommissionDec: blockRewardsCommissionDec ?? 1,
            inflationCommissionOnchainDec,
            inflationCommissionOnchainSource: onchainCommission?.source,
            inflationCommissionUpcomingDec: upcomingInflationCommissionDec(validator, lastBoundaryStat),
            mevCommissionOnchainDec,
            // SIMD-0123 will give this a real rate; until then block revenue is shared through bonds only
            blockRewardsCommissionOnchainDec: null,
            inflationCommissionInBondDec,
            mevCommissionInBondDec,
            blockRewardsCommissionInBondDec,
            inflationCommissionOverrideDec: inflationCommissionOverrideDec ?? undefined,
            mevCommissionOverrideDec: mevCommissionOverrideDec ?? undefined,
            blockRewardsCommissionOverrideDec: blockRewardsCommissionOverrideDec ?? undefined,
            bidCpmpeInBondDec,
            bidCpmpeOverrideDec: bidCpmpeOverrideDec ?? undefined,
            minimalCommissionDec,
          },
        },
        foundationStakeSol: lamportsToSol(validator.foundation_stake).toNumber(),
        selfStakeSol: lamportsToSol(validator.self_stake).toNumber(),
        epochStats: validator.epoch_stats
          .filter(({ epoch_end_at }) => !!epoch_end_at)
          .map(es => ({
            epoch: es.epoch,
            totalActivatedStake: new Decimal(es.activated_stake),
            epochStake: es.epoch_stake == null ? null : new Decimal(es.epoch_stake),
            marinadeActivatedStake: new Decimal(es.marinade_stake).add(es.marinade_native_stake),
            voteCredits: es.credits,
            voteRewardLamports: es.vote_reward_lamports ?? null,
            leaderSlots: es.leader_slots ?? 0,
          })),
        auctions,
      }
    })
    if (unknownVatVerdict.length > 0) {
      console.warn(
        `No chain VAT verdict at the last epoch boundary for ${unknownVatVerdict.length} staked validator(s) below the VAT minimum, not cut: ${unknownVatVerdict.join(', ')}`,
      )
    }
    return { validators, unknownVatVerdict }
  }

  aggregateData(data: RawSourceData, dataOverrides: SourceDataOverrides | null = null): AggregatedData {
    const activatedStakePerEpochs = new Map<number, Decimal>()
    let externalStakeTotal = new Decimal(0)
    data.validators.validators.forEach(({ epoch_stats, activated_stake, marinade_stake, marinade_native_stake }) => {
      epoch_stats.forEach(es => {
        const epochStake = activatedStakePerEpochs.get(es.epoch) ?? new Decimal(0)
        activatedStakePerEpochs.set(es.epoch, epochStake.add(es.activated_stake))
      })
      externalStakeTotal = externalStakeTotal.add(activated_stake).sub(marinade_stake).sub(marinade_native_stake)
    })

    const tvlSol = data.tvlInfo.total_virtual_staked_sol + data.tvlInfo.marinade_native_stake_sol

    const epoch = auctionEpochOf(data.rewards)
    const { blacklist, blacklistDecision } = this.resolveBlacklist(data, epoch)
    const slotParams: SlotParams = { slotsPerYear: this.resolveSlotsPerYear(data.rewards, epoch), epoch }
    const { validators, unknownVatVerdict } = this.aggregateValidators(data, blacklist, dataOverrides)

    console.log('tvl', tvlSol)
    return {
      epoch,
      validators,
      rewards: {
        inflationPmpe: this.aggregateInflationRecords(activatedStakePerEpochs, data.rewards, slotParams.slotsPerYear),
        mevPmpe: this.aggregateRewardsRecords(activatedStakePerEpochs, data.rewards.rewards_mev, 'mev'),
        blockPmpe: data.rewards.rewards_block?.length
          ? this.aggregateRewardsRecords(activatedStakePerEpochs, data.rewards.rewards_block, 'block')
          : 0,
      },
      slotParams,
      stakeAmounts: {
        networkTotalSol: lamportsToSol(externalStakeTotal).add(tvlSol).toNumber(),
        marinadeSamTvlSol: tvlSol,
        marinadeRemainingSamSol: tvlSol,
      },
      blacklist,
      unknownVatVerdict,
      ...(blacklistDecision ? { blacklistDecision } : {}),
    }
  }

  private resolveBlacklist(
    data: RawSourceData,
    auctionEpoch: number,
  ): { blacklist: Set<string>; blacklistDecision?: BlacklistAuctionDecision } {
    const rules = this.config.blacklistRules
    if (!rules) {
      return {
        blacklist: new Set(
          data.blacklist
            .split('\n')
            .slice(1) // header row
            .map(line => line.trim().split(',')[0])
            .filter((value): value is string => !!value),
        ),
      }
    }
    if (!data.blacklistRulesInputs) {
      throw new Error('blacklistRules are configured but the source data has no blacklist rules inputs')
    }
    if (data.blacklistRulesInputs.auctionEpoch !== auctionEpoch) {
      throw new Error(
        `Blacklist rules inputs are for auction epoch ${data.blacklistRulesInputs.auctionEpoch}, the auction runs in ${auctionEpoch}`,
      )
    }
    const { blacklist, decision } = evaluateBlacklistRules(
      rules,
      blacklistRulesData(
        data.blacklistRulesInputs,
        data.validators,
        this.config.blacklistApiBaseUrl,
        this.previousBlacklist(data.auctions, auctionEpoch),
      ),
      auctionEpoch,
    )
    return { blacklist, blacklistDecision: decision }
  }

  private previousBlacklist(auctions: RawScoredValidatorDto[], auctionEpoch: number): Set<string> {
    const newest = new Map<string, boolean>()
    for (const auction of this.processAuctions(auctions.filter(entry => entry.epoch < auctionEpoch))) {
      for (const entry of auction.validators) {
        if (!newest.has(entry.voteAccount)) {
          newest.set(entry.voteAccount, entry.values?.samBlacklisted === true)
        }
      }
    }
    return new Set([...newest].filter(([, blacklisted]) => blacklisted).map(([account]) => account))
  }

  cacheSourceData(data: RawSourceData) {
    if (!this.config.inputsCacheDirPath) {
      throw new Error('Cannot cache data without cache directory path configured')
    }
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/validators.json`, JSON.stringify(data.validators, null, 2))
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/mev-info.json`, JSON.stringify(data.mevInfo, null, 2))
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/bonds.json`, JSON.stringify(data.bonds, null, 2))
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/tvl-info.json`, JSON.stringify(data.tvlInfo, null, 2))
    if (data.blacklistRulesInputs) {
      const { auctionEpoch, current, quality } = data.blacklistRulesInputs
      fs.writeFileSync(`${this.config.inputsCacheDirPath}/blacklist.json`, JSON.stringify(current, null, 2))
      fs.writeFileSync(
        `${this.config.inputsCacheDirPath}/validator-quality.json`,
        JSON.stringify({ auctionEpoch, epochs: quality }, null, 2),
      )
    } else {
      fs.writeFileSync(`${this.config.inputsCacheDirPath}/blacklist.csv`, data.blacklist)
    }
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/rewards.json`, JSON.stringify(data.rewards, null, 2))
    fs.writeFileSync(`${this.config.inputsCacheDirPath}/auctions.json`, JSON.stringify(data.auctions, null, 2))
  }

  private readCachedFile(name: string): string {
    const path = `${this.config.inputsCacheDirPath}/${name}`
    if (!fs.existsSync(path)) {
      throw new Error(`Missing cached input ${path}`)
    }
    return fs.readFileSync(path).toString()
  }

  private parseCachedBlacklistRulesInputs(): RawBlacklistRulesInputs {
    const current = JSON.parse(this.readCachedFile('blacklist.json')) as RawCurrentBlacklistDto
    const { auctionEpoch, epochs } = JSON.parse(this.readCachedFile('validator-quality.json')) as {
      auctionEpoch: number
      epochs: Record<string, RawValidatorQualityDto[]>
    }
    return { auctionEpoch, current, quality: epochs }
  }

  parseCachedSourceData(): RawSourceData {
    if (!this.config.inputsCacheDirPath) {
      throw new Error('Cannot parse cached data without cache directory path configured')
    }
    const validators: RawValidatorsResponseDto = JSON.parse(
      fs.readFileSync(`${this.config.inputsCacheDirPath}/validators.json`).toString(),
    ) as RawValidatorsResponseDto
    const mevInfo: RawMevInfoResponseDto = JSON.parse(
      fs.readFileSync(`${this.config.inputsCacheDirPath}/mev-info.json`).toString(),
    ) as RawMevInfoResponseDto
    const bonds: RawBondsResponseDto = JSON.parse(
      fs.readFileSync(`${this.config.inputsCacheDirPath}/bonds.json`).toString(),
    ) as RawBondsResponseDto
    const tvlInfo: RawTvlResponseDto = JSON.parse(
      fs.readFileSync(`${this.config.inputsCacheDirPath}/tvl-info.json`).toString(),
    ) as RawTvlResponseDto
    const blacklistRulesInputs = this.config.blacklistRules ? this.parseCachedBlacklistRulesInputs() : undefined
    const blacklist: RawBlacklistResponseDto = blacklistRulesInputs ? '' : this.readCachedFile('blacklist.csv')
    const rewards: RawRewardsResponseDto = JSON.parse(
      fs.readFileSync(`${this.config.inputsCacheDirPath}/rewards.json`).toString(),
    ) as RawRewardsResponseDto

    const auctionsFile = `${this.config.inputsCacheDirPath}/auctions.json`
    const auctions: RawScoredValidatorDto[] = fs.existsSync(auctionsFile)
      ? (JSON.parse(fs.readFileSync(auctionsFile).toString()) as RawScoredValidatorDto[])
      : []
    this.fixRawScoredValidatorsDto(auctions)

    return {
      validators,
      mevInfo,
      bonds,
      tvlInfo,
      rewards,
      blacklist,
      auctions,
      ...(blacklistRulesInputs ? { blacklistRulesInputs } : {}),
    }
  }

  async fetchSourceData(): Promise<RawSourceData> {
    const rules = this.config.blacklistRules
    const [validators, mevInfo, bonds, tvlInfo, blacklist, rewards, auctions] = await Promise.all([
      this.fetchValidators(),
      this.fetchMevInfo(),
      this.fetchBonds(),
      this.fetchTvlInfo(),
      rules ? Promise.resolve('') : this.fetchBlacklist(),
      this.fetchRewards(),
      this.fetchAuctions(this.config.bidTooLowPenaltyHistoryEpochs),
    ])

    let blacklistRulesInputs: RawBlacklistRulesInputs | undefined
    if (rules) {
      const auctionEpoch = auctionEpochOf(rewards)
      const epochs = blacklistRulesEpochs(rules, auctionEpoch)
      const [current, ...quality] = await Promise.all([
        this.fetchCurrentBlacklist(),
        ...epochs.map(epoch => this.fetchValidatorQuality(epoch)),
      ])
      blacklistRulesInputs = {
        auctionEpoch,
        current,
        quality: Object.fromEntries(epochs.map((epoch, i) => [String(epoch), quality[i] ?? []])),
      }
    }

    const data: RawSourceData = {
      validators,
      mevInfo,
      bonds,
      tvlInfo,
      blacklist,
      rewards,
      auctions,
      ...(blacklistRulesInputs ? { blacklistRulesInputs } : {}),
    }
    if (this.config.cacheInputs) {
      this.cacheSourceData(data)
    }
    return data
  }

  // Fixing missing data in validators response from older API versions
  private fixRawScoredValidatorsDto(validators: RawScoredValidatorDto[]): void {
    validators.forEach(v => {
      // eslint-disable-next-line no-param-reassign
      v.revShare = {
        ...v.revShare,
        activatingStakePmpe: v.revShare.activatingStakePmpe ?? 0,
        blockPmpe: v.revShare.blockPmpe ?? 0,
        bondObligationPmpe: v.revShare.bondObligationPmpe ?? v.revShare.bidPmpe,
        onchainDistributedPmpe: v.revShare.onchainDistributedPmpe ?? v.revShare.inflationPmpe + v.revShare.mevPmpe,
      }
    })
  }

  async fetchValidators(): Promise<RawValidatorsResponseDto> {
    // The API returns epoch stats also for the current epoch which is not finished and can't be used
    const epochsCount = 1 + Math.max(this.config.validatorsUptimeEpochsCount, this.config.rewardsEpochsCount)

    const url = `${this.config.validatorsApiBaseUrl}/validators?epochs=${epochsCount}&limit=1000000`
    const response = await axios.get<RawValidatorsResponseDto>(url)

    // Prevent delinquent validators from being processed and appearing in results
    const validators = response.data.validators.filter(v =>
      v.epoch_stats.slice(0, 3).some(es => (es.credits ?? 0) > 0 || (es.vote_reward_lamports ?? 0) > 0),
    )
    return { ...response.data, validators }
  }

  async fetchBonds(): Promise<RawBondsResponseDto> {
    const url = `${this.config.bondsApiBaseUrl}/bonds/bidding`
    const response = await axios.get<RawBondsResponseDto>(url)
    return response.data
  }

  async fetchTvlInfo(): Promise<RawTvlResponseDto> {
    const url = `${this.config.tvlInfoApiBaseUrl}/tlv`
    const response = await axios.get<RawTvlResponseDto>(url)
    return response.data
  }

  async fetchBlacklist(): Promise<RawBlacklistResponseDto> {
    if (this.config.blacklistFilePath) {
      return fs.readFileSync(this.config.blacklistFilePath).toString()
    }
    const url = `${this.config.blacklistApiBaseUrl}/blacklist.csv`
    const response = await axios.get<RawBlacklistResponseDto>(url)
    return response.data
  }

  async fetchCurrentBlacklist(): Promise<RawCurrentBlacklistDto> {
    const url = `${this.config.blacklistApiBaseUrl}/blacklist`
    const response = await axios.get<RawCurrentBlacklistDto>(url)
    parseCurrentBlacklist(response.data, url)
    return response.data
  }

  async fetchValidatorQuality(epoch: number): Promise<RawValidatorQualityDto[]> {
    const url = `${this.config.validatorsApiBaseUrl}/validators/quality?epoch=${epoch}`
    const response = await axios.get<RawValidatorQualityResponseDto>(url)
    if (!Array.isArray(response.data?.validators)) {
      throw new Error(`Invalid validator quality from ${url}: validators must be an array`)
    }
    return response.data.validators
  }

  async fetchRewards(): Promise<RawRewardsResponseDto> {
    const url = `${this.config.validatorsApiBaseUrl}/rewards?epochs=${this.config.rewardsEpochsCount}`
    const response = await axios.get<RawRewardsResponseDto>(url)
    return response.data
  }

  async fetchMevInfo(): Promise<RawMevInfoResponseDto> {
    const url = `${this.config.validatorsApiBaseUrl}/mev`
    const response = await axios.get<RawMevInfoResponseDto>(url)
    return response.data
  }

  async fetchAuctions(n: number): Promise<RawScoredValidatorDto[]> {
    const url = `${this.config.scoringApiBaseUrl}/api/v1/scores/sam?lastEpochs=${n + 1}`
    const response = await axios.get<RawScoredValidatorDto[]>(url)
    this.fixRawScoredValidatorsDto(response.data)
    return response.data
  }
}
