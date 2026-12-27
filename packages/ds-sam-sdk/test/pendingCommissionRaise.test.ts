import { DsSamSDK } from '../src'
import { defaultStaticDataProviderBuilder } from './helpers/static-data-provider-builder'
import { findValidatorInResult } from './helpers/utils'
import { ValidatorMockBuilder, generateIdentities, generateVoteAccounts } from './helpers/validator-mock-builder'

import type { DsSamConfig } from '../src'

const HIGH_BID = { stakeWanted: 150_000, cpmpe: 400, balance: 1_000 }
const GATED = ['pendingCommissionRaise']

type Scenario = {
  effective: number | null
  advertised: number | null
  closedEpoch?: number | null
  closedEpochBps?: number
  advertisedBps?: number
  bond?: Parameters<ValidatorMockBuilder['withBond']>[0]
  override?: number
  config?: Partial<DsSamConfig>
}

const runWith = async ({
  effective,
  advertised,
  closedEpoch,
  closedEpochBps,
  advertisedBps,
  bond,
  override,
  config,
}: Scenario) => {
  const voteAccounts = generateVoteAccounts('pending-raise')
  const identities = generateIdentities()
  const builder = () => new ValidatorMockBuilder(voteAccounts.next().value, identities.next().value)
  const validator = builder()
    .withEligibleDefaults()
    .withInflationCommissionSources({ effective, advertised })
    .withClosedEpochInflationCommission(closedEpoch === undefined ? effective : closedEpoch)
    .withBond(bond === undefined ? HIGH_BID : bond)
  if (advertisedBps !== undefined) {
    validator.withInflationRewardsCommissionBps(advertisedBps)
  }
  if (closedEpochBps !== undefined) {
    validator.withClosedEpochInflationRewardsCommissionBps(closedEpochBps)
  }
  const other = builder().withEligibleDefaults().withBond({ stakeWanted: 1_000_000, cpmpe: 0.5, balance: 1_000 })
  const ballast = builder().withExternalStake(2_000_000)

  const dsSam = new DsSamSDK(config ?? {}, defaultStaticDataProviderBuilder([validator, other, ballast]))
  const overrides =
    override === undefined
      ? null
      : {
          inflationCommissionsDec: new Map([[validator.voteAccount, override]]),
          mevCommissionsDec: new Map(),
          blockRewardsCommissionsDec: new Map(),
          cpmpesDec: new Map(),
        }
  const result = findValidatorInResult(validator.voteAccount, await dsSam.run(overrides))
  if (!result) {
    throw new Error('validator missing from the auction result')
  }
  return result
}

describe('pending inflation commission raise', () => {
  it('refuses a raise above the limit whatever the bid, and unstakes it first', async () => {
    const raised = await runWith({ effective: 0, advertised: 95 })

    expect(raised.samIneligibilityGates).toEqual(GATED)
    expect(raised.samEligible).toBe(false)
    expect(raised.auctionStake.marinadeSamTargetSol).toBe(0)
    expect(raised.unstakePriority).toBe(0)
  })

  it('leaves pricing on the effective rate', async () => {
    const raised = await runWith({ effective: 0, advertised: 95 })
    const steady = await runWith({ effective: 0, advertised: 0 })

    expect(raised.values.commissions.inflationCommissionOnchainDec).toBe(0)
    expect(raised.values.commissions.inflationCommissionUpcomingDec).toBe(0.95)
    expect(raised.revShare.totalPmpe).toBe(steady.revShare.totalPmpe)
    expect(raised.revShare.onchainDistributedPmpe).toBe(steady.revShare.onchainDistributedPmpe)
    expect(raised.revShare.bondObligationPmpe).toBe(steady.revShare.bondObligationPmpe)
  })

  it.each<[string, Scenario]>([
    ['a raise just above the limit', { effective: 7, advertised: 8 }],
    ['a fractional raise above the limit', { effective: 7, advertised: 7, advertisedBps: 750 }],
    ['a fractional raise at the epoch boundary', { effective: 7, advertised: 7, closedEpoch: 7, closedEpochBps: 750 }],
    ['a raise lowered again after the epoch boundary', { effective: 0, advertised: 0, closedEpoch: 95 }],
    [
      'a raise above an in-bond commission that is itself above the limit',
      { effective: 0, advertised: 95, bond: { ...HIGH_BID, bondInflationCommission: 50 } },
    ],
    [
      'a raise above a configured limit',
      { effective: 0, advertised: 5, config: { validatorsMaxEffectiveCommissionDec: 0.04 } },
    ],
  ])('refuses %s', async (_, scenario) => {
    expect((await runWith(scenario)).samIneligibilityGates).toEqual(GATED)
  })

  it('keeps an unknown upcoming rate unknown and admits the validator', async () => {
    const validator = await runWith({ effective: 0, advertised: null, closedEpoch: null })

    expect(validator.values.commissions.inflationCommissionUpcomingDec).toBeNull()
    expect(validator.samIneligibilityGates).toEqual([])
    expect(validator.samEligible).toBe(true)
  })

  it('names the raise before a missing bond', async () => {
    expect((await runWith({ effective: 0, advertised: 95, bond: null })).samIneligibilityGates).toEqual([
      ...GATED,
      'noBond',
    ])
  })

  it.each<[string, Scenario]>([
    ['a raise up to the limit', { effective: 0, advertised: 7 }],
    ['a commission cut', { effective: 95, advertised: 10 }],
    ['a high rate already effective and covered by the bid', { effective: 95, advertised: 95 }],
    ['an unknown current rate', { effective: 0, advertised: null }],
    [
      'a boundary rate whose exact bps are within the limit',
      { effective: 7, advertised: 7, closedEpoch: 8, closedEpochBps: 700 },
    ],
    [
      'a raise covered by an in-bond commission within the limit',
      { effective: 0, advertised: 95, bond: { ...HIGH_BID, bondInflationCommission: 5 } },
    ],
    [
      'a raise that an in-bond commission above the limit already absorbs',
      { effective: 10, advertised: 11, bond: { ...HIGH_BID, bondInflationCommission: 8 } },
    ],
    ['a raise under an explicit override', { effective: 0, advertised: 95, override: 0 }],
  ])('admits %s', async (_, scenario) => {
    const validator = await runWith(scenario)

    expect(validator.samIneligibilityGates).toEqual([])
    expect(validator.samEligible).toBe(true)
  })
})
