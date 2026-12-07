import {
  BASELINE_SLOTS_PER_YEAR,
  DEFAULT_CONFIG,
  InputsSource,
  calcValidatorRevShare,
} from '@marinade.finance/ds-sam-calc'

import { defaultStaticDataProviderBuilder } from './helpers/static-data-provider-builder'
import { ValidatorMockBuilder } from './helpers/validator-mock-builder'

import type { RawSlotsPerYearRecordDto, SourceDataOverrides } from '../src/data-provider/data-provider.dto'

type HistoryEntry = { voteAccount: string; values: { samBlacklisted: boolean } }

async function runStaticAggregate(
  validators: ValidatorMockBuilder[],
  history: HistoryEntry[] = [],
  config: Partial<typeof DEFAULT_CONFIG> = {},
  dataOverrides?: SourceDataOverrides,
) {
  const dp = defaultStaticDataProviderBuilder(validators)({
    ...DEFAULT_CONFIG,
    ...config,
  })
  const raw = await dp.fetchSourceData()
  raw.auctions = history.map(entry => ({
    ...entry,
    revShare: {},
    epoch: 700,
  })) as unknown as typeof raw.auctions
  return dp.aggregateData(raw, dataOverrides)
}

describe('Data Provider Testing Setup', () => {
  describe('StaticDataProvider → samBlacklisted / lastSamBlacklisted', () => {
    it('CSV only → samBlacklisted from builder.blacklisted()', async () => {
      const validators = [
        new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().blacklisted(),
        new ValidatorMockBuilder('bob', 'id-b').withEligibleDefaults(),
        new ValidatorMockBuilder('carol', 'id-c').withEligibleDefaults().blacklisted(),
      ]
      const agg = await runStaticAggregate(validators)
      const flags = agg.validators.map(v => ({
        voteAccount: v.voteAccount,
        samBlacklisted: v.values.samBlacklisted,
        lastSamBlacklisted: v.lastSamBlacklisted,
      }))
      expect(flags).toEqual([
        {
          voteAccount: 'alice',
          samBlacklisted: true,
          lastSamBlacklisted: null,
        },
        { voteAccount: 'bob', samBlacklisted: false, lastSamBlacklisted: null },
        {
          voteAccount: 'carol',
          samBlacklisted: true,
          lastSamBlacklisted: null,
        },
      ])
    })

    it('history only → lastSamBlacklisted from prior auctions', async () => {
      const validators = [
        new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults(),
        new ValidatorMockBuilder('bob', 'id-b').withEligibleDefaults(),
        new ValidatorMockBuilder('carol', 'id-c').withEligibleDefaults(),
      ]
      const history = [
        { voteAccount: 'bob', values: { samBlacklisted: true } },
        { voteAccount: 'alice', values: { samBlacklisted: false } },
      ]
      const agg = await runStaticAggregate(validators, history)
      const flags = agg.validators.map(v => ({
        voteAccount: v.voteAccount,
        samBlacklisted: v.values.samBlacklisted,
        lastSamBlacklisted: v.lastSamBlacklisted,
      }))
      expect(flags).toEqual([
        {
          voteAccount: 'alice',
          samBlacklisted: false,
          lastSamBlacklisted: false,
        },
        { voteAccount: 'bob', samBlacklisted: false, lastSamBlacklisted: true },
        {
          voteAccount: 'carol',
          samBlacklisted: false,
          lastSamBlacklisted: null,
        },
      ])
    })

    it('disjoint CSV & history → each source honored', async () => {
      const validators = [
        new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().blacklisted(),
        new ValidatorMockBuilder('bob', 'id-b').withEligibleDefaults(),
        new ValidatorMockBuilder('carol', 'id-c').withEligibleDefaults(),
      ]
      const history = [
        { voteAccount: 'bob', values: { samBlacklisted: true } },
        { voteAccount: 'alice', values: { samBlacklisted: false } },
      ]
      const agg = await runStaticAggregate(validators, history)
      const flags = agg.validators.map(v => ({
        voteAccount: v.voteAccount,
        samBlacklisted: v.values.samBlacklisted,
        lastSamBlacklisted: v.lastSamBlacklisted,
      }))
      expect(flags).toEqual([
        {
          voteAccount: 'alice',
          samBlacklisted: true,
          lastSamBlacklisted: false,
        },
        { voteAccount: 'bob', samBlacklisted: false, lastSamBlacklisted: true },
        {
          voteAccount: 'carol',
          samBlacklisted: false,
          lastSamBlacklisted: null,
        },
      ])
    })

    it('overlap CSV & history → both flags true', async () => {
      const validators = [
        new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults(),
        new ValidatorMockBuilder('bob', 'id-b').withEligibleDefaults(),
        new ValidatorMockBuilder('carol', 'id-c').withEligibleDefaults().blacklisted(),
      ]
      const history = [
        { voteAccount: 'carol', values: { samBlacklisted: true } },
        { voteAccount: 'alice', values: { samBlacklisted: false } },
        { voteAccount: 'bob', values: { samBlacklisted: false } },
      ]
      const agg = await runStaticAggregate(validators, history)
      const flags = agg.validators.map(v => ({
        voteAccount: v.voteAccount,
        samBlacklisted: v.values.samBlacklisted,
        lastSamBlacklisted: v.lastSamBlacklisted,
      }))
      expect(flags).toEqual([
        {
          voteAccount: 'alice',
          samBlacklisted: false,
          lastSamBlacklisted: false,
        },
        {
          voteAccount: 'bob',
          samBlacklisted: false,
          lastSamBlacklisted: false,
        },
        {
          voteAccount: 'carol',
          samBlacklisted: true,
          lastSamBlacklisted: true,
        },
      ])
    })
  })

  describe('Commissions Processing', () => {
    it('all commissions', async () => {
      const validators = [
        new ValidatorMockBuilder('validator', 'id')
          .withEligibleDefaults()
          .withInflationCommission(10)
          .withMevCommission(20)
          .withBond({
            stakeWanted: 0,
            cpmpe: 0,
            balance: 0,
            bondInflationCommission: 30,
            bondMevCommission: 40,
            bondBlockCommission: -30,
          }),
      ]
      const agg = await runStaticAggregate(validators, [], {
        minimalCommission: -0.2,
      })
      expect(agg.validators[0]?.values.commissions).toEqual({
        inflationCommissionDec: 0.1,
        mevCommissionDec: 0.2,
        blockRewardsCommissionDec: -0.2,
        inflationCommissionOnchainDec: 0.1,
        inflationCommissionOnchainSource: 'effective',
        inflationCommissionInBondDec: 0.3,
        mevCommissionOnchainDec: 0.2,
        mevCommissionInBondDec: 0.4,
        blockRewardsCommissionOnchainDec: null,
        blockRewardsCommissionInBondDec: -0.2,
        minimalCommissionDec: -0.2,
        bidCpmpeInBondDec: 0,
      })
    })

    it('data overrides', async () => {
      const validators = [
        new ValidatorMockBuilder('validator', 'id')
          .withEligibleDefaults()
          .withInflationCommission(10)
          .withMevCommission(20)
          .withBond({
            stakeWanted: 0,
            cpmpe: 0,
            balance: 0,
            bondInflationCommission: 30,
            bondMevCommission: 40,
            bondBlockCommission: 50,
          }),
      ]
      const agg = await runStaticAggregate(
        validators,
        [],
        { minimalCommission: 0.4 },
        {
          inflationCommissionsDec: new Map<string, number>().set('validator', 0.8),
          mevCommissionsDec: new Map<string, number>().set('validator', 0.009),
          blockRewardsCommissionsDec: new Map<string, number>().set('validator', 0.01),
          cpmpesDec: new Map<string, number>().set('validator', 50),
        },
      )
      expect(agg.validators[0]?.values.commissions).toEqual({
        inflationCommissionDec: 0.8, // override applied
        mevCommissionDec: 0.4, // override not applied as above minimal
        blockRewardsCommissionDec: 0.4, // override not applied as above minimal
        inflationCommissionOnchainDec: 0.1,
        inflationCommissionOnchainSource: 'effective',
        inflationCommissionInBondDec: 0.4,
        mevCommissionOnchainDec: 0.2,
        mevCommissionInBondDec: 0.4,
        blockRewardsCommissionOnchainDec: null,
        blockRewardsCommissionInBondDec: 0.5,
        minimalCommissionDec: 0.4,
        inflationCommissionOverrideDec: 0.8,
        blockRewardsCommissionOverrideDec: 0.01,
        mevCommissionOverrideDec: 0.009,
        bidCpmpeOverrideDec: 50,
        bidCpmpeInBondDec: 0,
      })
    })

    it('commissions rewritten correctly', async () => {
      const validators = [
        new ValidatorMockBuilder('first', 'id-1')
          .withEligibleDefaults()
          .withInflationCommission(10)
          .withMevCommission(10)
          .withBond({
            stakeWanted: 100_000,
            cpmpe: 0,
            balance: 500,
            bondInflationCommission: 5,
            bondMevCommission: 15,
            bondBlockCommission: 25,
          }),
        new ValidatorMockBuilder('second', 'id-2').withEligibleDefaults().withInflationCommission(20).withBond({
          stakeWanted: 200_000,
          cpmpe: 0,
          balance: 800,
          bondInflationCommission: null,
          bondMevCommission: -500,
          bondBlockCommission: -100,
        }),
      ]
      const agg = await runStaticAggregate(validators, [], {
        minimalCommission: -2.0,
      })
      const commissions = agg.validators.map(v => ({
        voteAccount: v.voteAccount,
        inflation: v.values.commissions.inflationCommissionDec,
        mev: v.values.commissions.mevCommissionDec,
        block: v.values.commissions.blockRewardsCommissionDec,
        minimal: v.values.commissions.minimalCommissionDec,
      }))
      expect(commissions).toEqual([
        { voteAccount: 'first', inflation: 0.05, mev: 0.1, block: 0.25 },
        {
          voteAccount: 'second',
          inflation: 0.2,
          mev: -2.0,
          block: -1.0,
          minimal: -2.0,
        },
      ])
    })

    it('zero commissions are floored at a positive minimalCommission', async () => {
      const validators = [
        new ValidatorMockBuilder('validator', 'id')
          .withEligibleDefaults()
          .withInflationCommission(10)
          .withMevCommission(50)
          .withBond({
            stakeWanted: 0,
            cpmpe: 0,
            balance: 0,
            bondInflationCommission: 0,
            bondMevCommission: 0,
            bondBlockCommission: 0,
          }),
      ]
      const agg = await runStaticAggregate(validators, [], { minimalCommission: 0.4 })
      expect(agg.validators[0]?.values.commissions).toMatchObject({
        inflationCommissionDec: 0.4,
        mevCommissionDec: 0.4,
        blockRewardsCommissionDec: 0.4,
        inflationCommissionInBondDec: 0.4,
        mevCommissionInBondDec: 0.4,
        blockRewardsCommissionInBondDec: 0.4,
        minimalCommissionDec: 0.4,
      })
    })

    it('in-bond commissions down to i64::MIN bps are floored at minimalCommission', async () => {
      const i64MinPercent = -92233720368547758.08
      const validators = [
        new ValidatorMockBuilder('validator', 'id')
          .withEligibleDefaults()
          .withInflationCommission(5)
          .withMevCommission(5)
          .withBond({
            stakeWanted: 0,
            cpmpe: 0,
            balance: 0,
            bondInflationCommission: i64MinPercent,
            bondMevCommission: i64MinPercent,
            bondBlockCommission: i64MinPercent,
          }),
      ]
      const agg = await runStaticAggregate(validators, [], { minimalCommission: -5 })
      const validator = agg.validators[0]
      if (!validator) {
        throw new Error('validator missing from the aggregate')
      }
      expect(validator.values.commissions).toMatchObject({
        inflationCommissionDec: -5,
        mevCommissionDec: -5,
        blockRewardsCommissionDec: -5,
        inflationCommissionInBondDec: -5,
        mevCommissionInBondDec: -5,
        blockRewardsCommissionInBondDec: -5,
        minimalCommissionDec: -5,
      })

      const rewards = { inflationPmpe: 0.4, mevPmpe: 0.05, blockPmpe: 0.1 }
      const revShare = calcValidatorRevShare(validator, rewards)
      expect(revShare.bondObligationPmpe).toBeLessThanOrEqual(
        6 * (rewards.inflationPmpe + rewards.mevPmpe + rewards.blockPmpe) + revShare.bidPmpe,
      )
    })
  })
})

describe('processAuctions', () => {
  it('winningTotalPmpe is min totalPmpe among winners, not sorted by bondObligationPmpe', async () => {
    // winningTotalPmpe is the minimum totalPmpe among validators with stake, not the last by bondObligationPmpe order
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 10,
      bondObligationPmpe: 3,
      onchainDistributedPmpe: 3,
    })
    const winner1 = new ValidatorMockBuilder('winner1', 'id-w1').auctionOnly().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 8,
      bondObligationPmpe: 7,
      onchainDistributedPmpe: 2,
    })
    const dp = defaultStaticDataProviderBuilder([alice, winner1])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const epoch700 = agg.validators.find(v => v.voteAccount === 'alice')?.auctions.find(a => a.epoch === 700)
    expect(epoch700?.winningTotalPmpe).toBe(8)
    expect(epoch700?.effParticipatingBidPmpe).toBe(5) // max(0, 8 - onchainDistributed=3)
  })

  it('zero-target entry does not influence winningTotalPmpe', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults()
    const winner1 = new ValidatorMockBuilder('winner1', 'id-w1').auctionOnly().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 8,
      bondObligationPmpe: 7,
      onchainDistributedPmpe: 2,
    })
    const zero = new ValidatorMockBuilder('zero', 'id-z').auctionOnly().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 0,
      totalPmpe: 3,
      bondObligationPmpe: 1,
      onchainDistributedPmpe: 1,
    })
    const dp = defaultStaticDataProviderBuilder([alice, winner1, zero])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const epoch700 = agg.validators.find(v => v.voteAccount === 'alice')?.auctions.find(a => a.epoch === 700)
    // zero-target entry (totalPmpe=3) must not lower the threshold below winner1's 8
    expect(epoch700?.winningTotalPmpe).toBe(8)
  })

  it('single winner: winningTotalPmpe equals that validator totalPmpe', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 12,
      bondObligationPmpe: 5,
      onchainDistributedPmpe: 4,
    })
    const dp = defaultStaticDataProviderBuilder([alice])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const epoch700 = agg.validators.find(v => v.voteAccount === 'alice')?.auctions.find(a => a.epoch === 700)
    expect(epoch700?.winningTotalPmpe).toBe(12)
  })

  it('all-zero-target epoch: winningTotalPmpe is Infinity', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 0,
      totalPmpe: 5,
      bondObligationPmpe: 3,
      onchainDistributedPmpe: 1,
    })
    const other = new ValidatorMockBuilder('other', 'id-o').auctionOnly().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 0,
      totalPmpe: 9,
      bondObligationPmpe: 6,
      onchainDistributedPmpe: 2,
    })
    const dp = defaultStaticDataProviderBuilder([alice, other])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const epoch700 = agg.validators.find(v => v.voteAccount === 'alice')?.auctions.find(a => a.epoch === 700)
    expect(epoch700?.winningTotalPmpe).toBe(Infinity)
  })

  it('effParticipatingBidPmpe clamps to 0 when onchainDistributed exceeds winningTotalPmpe', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 5,
      bondObligationPmpe: 3,
      onchainDistributedPmpe: 8,
    })
    const dp = defaultStaticDataProviderBuilder([alice])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const epoch700 = agg.validators.find(v => v.voteAccount === 'alice')?.auctions.find(a => a.epoch === 700)
    expect(epoch700?.effParticipatingBidPmpe).toBe(0)
  })

  it('non-participant in an epoch gets zeros and epoch winningTotalPmpe', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults().withAuctionEntry({
      epoch: 700,
      marinadeSamTargetSol: 100,
      totalPmpe: 10,
      bondObligationPmpe: 5,
      onchainDistributedPmpe: 3,
    })
    const bob = new ValidatorMockBuilder('bob', 'id-b').withEligibleDefaults().withBond({
      stakeWanted: 100000,
      cpmpe: 5,
      balance: 500,
      bondInflationCommission: 10,
      bondMevCommission: 10,
      bondBlockCommission: 0,
    })
    const dp = defaultStaticDataProviderBuilder([alice, bob])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const bobEpoch700 = agg.validators.find(v => v.voteAccount === 'bob')?.auctions.find(a => a.epoch === 700)
    expect(bobEpoch700?.winningTotalPmpe).toBe(10)
    expect(bobEpoch700?.effParticipatingBidPmpe).toBe(0)
    expect(bobEpoch700?.totalPmpe).toBe(0)
    expect(bobEpoch700?.bidPmpe).toBe(0)
  })

  it('multi-epoch entries are grouped and sorted descending', async () => {
    const alice = new ValidatorMockBuilder('alice', 'id-a')
      .withEligibleDefaults()
      .withAuctionEntry({
        epoch: 699,
        marinadeSamTargetSol: 100,
        totalPmpe: 7,
        bondObligationPmpe: 4,
        onchainDistributedPmpe: 2,
      })
      .withAuctionEntry({
        epoch: 700,
        marinadeSamTargetSol: 100,
        totalPmpe: 12,
        bondObligationPmpe: 5,
        onchainDistributedPmpe: 3,
      })
    const dp = defaultStaticDataProviderBuilder([alice])(DEFAULT_CONFIG)
    const raw = await dp.fetchSourceData()
    const agg = dp.aggregateData(raw)
    const aliceAuctions = agg.validators.find(v => v.voteAccount === 'alice')?.auctions ?? []

    expect(aliceAuctions.length).toBe(2)
    expect(aliceAuctions[0]?.epoch).toBe(700)
    expect(aliceAuctions[0]?.winningTotalPmpe).toBe(12)
    expect(aliceAuctions[1]?.epoch).toBe(699)
    expect(aliceAuctions[1]?.winningTotalPmpe).toBe(7)
  })
})

describe('slotParams provenance', () => {
  const SLOTS_PER_YEAR_350MS = 90162645.696
  const RUNNING_EPOCH = 1000

  const providerFor = (config: Partial<typeof DEFAULT_CONFIG> = {}) =>
    defaultStaticDataProviderBuilder([new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults()])({
      ...DEFAULT_CONFIG,
      ...config,
    })

  const fetchRaw = async () => {
    const dp = providerFor()
    const raw = await dp.fetchSourceData()
    return { dp, raw, slotsPerYear: raw.rewards.slots_per_year ?? [] }
  }

  it('records the auction epoch and the regime that epoch runs under', async () => {
    const { dp, raw } = await fetchRaw()
    const agg = dp.aggregateData(raw)
    expect(agg.epoch).toBe(RUNNING_EPOCH)
    expect(agg.slotParams).toEqual({ slotsPerYear: BASELINE_SLOTS_PER_YEAR, epoch: RUNNING_EPOCH })
  })

  it('takes the auction epoch nominal, not the one the rewards window ends on', async () => {
    const { dp, raw, slotsPerYear } = await fetchRaw()
    const transitioned = slotsPerYear.map(
      ([epoch, recorded]): RawSlotsPerYearRecordDto => [
        epoch,
        epoch === RUNNING_EPOCH ? SLOTS_PER_YEAR_350MS : recorded,
      ],
    )
    const others = transitioned.filter(([epoch]) => epoch !== RUNNING_EPOCH)
    const target = transitioned.filter(([epoch]) => epoch === RUNNING_EPOCH)
    // decoy newer row plus the auction epoch mid-array, so neither recency nor position can decide the pick
    const decoy: RawSlotsPerYearRecordDto = [RUNNING_EPOCH + 1, BASELINE_SLOTS_PER_YEAR]
    raw.rewards.slots_per_year = [...others.slice(0, 2), ...target, ...others.slice(2), decoy]

    expect(dp.aggregateData(raw).slotParams).toEqual({
      slotsPerYear: SLOTS_PER_YEAR_350MS,
      epoch: RUNNING_EPOCH,
    })
  })

  it('refuses to guess when the window does not cover the auction epoch', async () => {
    const { dp, raw, slotsPerYear } = await fetchRaw()
    raw.rewards.slots_per_year = slotsPerYear.filter(([epoch]) => epoch !== RUNNING_EPOCH)
    expect(() => dp.aggregateData(raw)).toThrow(`Missing slots_per_year for the auction epoch ${RUNNING_EPOCH}`)
  })

  it('replays a cache whose window stops short of the auction epoch', async () => {
    const { raw, slotsPerYear } = await fetchRaw()
    const legacy = providerFor({ inputsSource: InputsSource.FILES, inputsCacheDirPath: '/dev/null' })
    raw.rewards.slots_per_year = slotsPerYear
      .filter(([epoch]) => epoch !== RUNNING_EPOCH)
      .map(
        ([epoch, recorded]): RawSlotsPerYearRecordDto => [
          epoch,
          epoch === RUNNING_EPOCH - 1 ? SLOTS_PER_YEAR_350MS : recorded,
        ],
      )

    expect(legacy.aggregateData(raw).slotParams).toEqual({
      slotsPerYear: SLOTS_PER_YEAR_350MS,
      epoch: RUNNING_EPOCH,
    })
  })

  it('fails loudly when the nominal is absent rather than assuming a slot time', async () => {
    const { dp, raw } = await fetchRaw()
    raw.rewards.slots_per_year = []
    expect(() => dp.aggregateData(raw)).toThrow('Missing slots_per_year in rewards data')
  })

  it('refuses an auction epoch behind the running epoch of the validators', async () => {
    const { dp, raw } = await fetchRaw()
    raw.rewards.rewards_inflation_est = raw.rewards.rewards_inflation_est.filter(([epoch]) => epoch < RUNNING_EPOCH - 1)
    expect(() => dp.aggregateData(raw)).toThrow(
      `Rewards give auction epoch ${RUNNING_EPOCH - 1} but validators run in epoch ${RUNNING_EPOCH}, one of the feeds lags`,
    )
  })

  it('replays cached inputs whose rewards lag the running epoch', async () => {
    const { raw } = await fetchRaw()
    const legacy = providerFor({ inputsSource: InputsSource.FILES, inputsCacheDirPath: '/dev/null' })
    raw.rewards.rewards_inflation_est = raw.rewards.rewards_inflation_est.filter(([epoch]) => epoch < RUNNING_EPOCH - 1)
    expect(legacy.aggregateData(raw).epoch).toBe(RUNNING_EPOCH - 1)
  })

  it('falls back to the baseline for inputs cached before the API published the nominal', async () => {
    const { raw } = await fetchRaw()
    const legacy = providerFor({ inputsSource: InputsSource.FILES, inputsCacheDirPath: '/dev/null' })
    delete raw.rewards.slots_per_year

    const agg = legacy.aggregateData(raw)
    expect(agg.slotParams).toEqual({ slotsPerYear: BASELINE_SLOTS_PER_YEAR, epoch: RUNNING_EPOCH })
  })
})

describe('inflation normalization across a slot-time change', () => {
  const SLOTS_PER_YEAR_350MS = 90162645.696
  const RUNNING_EPOCH = 1000
  // oldest rewards epoch: the mock's stake window is one epoch shorter, so this one never reaches the average
  const STAKELESS_REWARDS_EPOCH = 990

  const fetchRaw = async (config: Partial<typeof DEFAULT_CONFIG> = {}) => {
    const dp = defaultStaticDataProviderBuilder([new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults()])({
      ...DEFAULT_CONFIG,
      ...config,
    })
    const raw = await dp.fetchSourceData()
    return { dp, raw, slotsPerYear: raw.rewards.slots_per_year ?? [] }
  }

  it('does not move a window that spans no regime change', async () => {
    const { dp, raw } = await fetchRaw()
    const normalized = dp.aggregateData(raw).rewards.inflationPmpe

    // The legacy path skips normalization entirely, so it is the pre-change reference value.
    const { dp: legacyDp, raw: legacyRaw } = await fetchRaw({
      inputsSource: InputsSource.FILES,
      inputsCacheDirPath: '/dev/null',
    })
    legacyRaw.rewards.slots_per_year = []
    const unnormalized = legacyDp.aggregateData(legacyRaw).rewards.inflationPmpe

    expect(normalized).toBe(unnormalized)
  })

  // Without this the auction for the first faster epoch reads a whole window of slower-epoch issuance.
  it('rescales a window of baseline epochs onto the running faster regime', async () => {
    const { dp, raw } = await fetchRaw()
    const beforeTransition = dp.aggregateData(raw).rewards.inflationPmpe

    const { dp: transitionDp, raw: transitionRaw, slotsPerYear } = await fetchRaw()
    transitionRaw.rewards.slots_per_year = slotsPerYear.map(
      ([epoch, recorded]): RawSlotsPerYearRecordDto => [
        epoch,
        epoch === RUNNING_EPOCH ? SLOTS_PER_YEAR_350MS : recorded,
      ],
    )
    const atTransition = transitionDp.aggregateData(transitionRaw).rewards.inflationPmpe

    expect(atTransition / beforeTransition).toBeCloseTo(350 / 400, 12)
  })

  it('refuses to average an epoch whose regime is unknown', async () => {
    const { dp, raw, slotsPerYear } = await fetchRaw()
    raw.rewards.slots_per_year = slotsPerYear.filter(([epoch]) => epoch !== 995)
    expect(() => dp.aggregateData(raw)).toThrow('Missing slots_per_year for epoch 995')
  })

  it('does not demand a regime for an epoch the average discards', async () => {
    const { dp, raw } = await fetchRaw()
    expect(raw.rewards.rewards_inflation_est.map(([epoch]) => epoch)).toContain(STAKELESS_REWARDS_EPOCH)
    const fullWindow = dp.aggregateData(raw).rewards.inflationPmpe

    const { dp: trimmedDp, raw: trimmedRaw, slotsPerYear } = await fetchRaw()
    trimmedRaw.rewards.slots_per_year = slotsPerYear.filter(([epoch]) => epoch !== STAKELESS_REWARDS_EPOCH)

    expect(trimmedDp.aggregateData(trimmedRaw).rewards.inflationPmpe).toBe(fullWindow)
  })

  it('discards an epoch whose recorded stake is zero', async () => {
    const { dp, raw } = await fetchRaw()
    raw.validators.validators.forEach(({ epoch_stats }) =>
      epoch_stats.filter(({ epoch }) => epoch === 995).forEach(es => (es.activated_stake = '0')),
    )
    const zeroStaked = dp.aggregateData(raw).rewards.mevPmpe

    const { dp: droppedDp, raw: droppedRaw } = await fetchRaw()
    droppedRaw.rewards.rewards_mev = droppedRaw.rewards.rewards_mev.filter(([epoch]) => epoch !== 995)

    expect(Number.isFinite(zeroStaked)).toBe(true)
    expect(zeroStaked).toBe(droppedDp.aggregateData(droppedRaw).rewards.mevPmpe)
  })

  it('reads an empty block rewards series as no block rewards', async () => {
    const { dp, raw } = await fetchRaw()
    raw.rewards.rewards_block = []
    expect(dp.aggregateData(raw).rewards.blockPmpe).toBe(0)
  })

  it('refuses to average a rewards series with no staked epoch', async () => {
    const { dp, raw } = await fetchRaw()
    raw.rewards.rewards_mev = []
    expect(() => dp.aggregateData(raw)).toThrow('No mev rewards epoch has a recorded stake to average over')

    const { dp: zeroDp, raw: zeroRaw } = await fetchRaw()
    zeroRaw.validators.validators.forEach(({ epoch_stats }) => epoch_stats.forEach(es => (es.activated_stake = '0')))
    expect(() => zeroDp.aggregateData(zeroRaw)).toThrow(
      'No inflation rewards epoch has a recorded stake to average over',
    )
  })
})

describe('blacklistFilePath validation', () => {
  const build = (config: Partial<typeof DEFAULT_CONFIG>) =>
    defaultStaticDataProviderBuilder([new ValidatorMockBuilder('alice', 'id-a').withEligibleDefaults()])({
      ...DEFAULT_CONFIG,
      ...config,
    })

  it('rejects a local blacklist file in FILES mode, where it is never read', () => {
    expect(() =>
      build({ inputsSource: InputsSource.FILES, inputsCacheDirPath: '/dev/null', blacklistFilePath: './b.csv' }),
    ).toThrow('--blacklist-file is not read for inputs source')
  })

  it('rejects caching a local blacklist file, which would look like an API snapshot', () => {
    expect(() =>
      build({
        inputsSource: InputsSource.APIS,
        cacheInputs: true,
        inputsCacheDirPath: '/dev/null',
        blacklistFilePath: './b.csv',
      }),
    ).toThrow('Cannot cache inputs while reading the blacklist from a local file')
  })

  it('accepts a local blacklist file for a live APIS run', () => {
    expect(() => build({ inputsSource: InputsSource.APIS, blacklistFilePath: './b.csv' })).not.toThrow()
  })
})
