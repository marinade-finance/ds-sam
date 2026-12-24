import { DsSamSDK } from '../src'
import { defaultStaticDataProviderBuilder } from './helpers/static-data-provider-builder'
import { findValidatorInResult } from './helpers/utils'
import { ValidatorMockBuilder, generateIdentities, generateVoteAccounts } from './helpers/validator-mock-builder'

const HIGH_BID = { stakeWanted: 150_000, cpmpe: 400, balance: 1_000 }

const runWith = async (
  sources: { effective: number | null; advertised: number | null },
  bond: Parameters<ValidatorMockBuilder['withBond']>[0] = HIGH_BID,
  inflationCommissionOverrideDec: number | null = null,
) => {
  const voteAccounts = generateVoteAccounts('pending-raise')
  const identities = generateIdentities()
  const validator = new ValidatorMockBuilder(voteAccounts.next().value, identities.next().value)
    .withEligibleDefaults()
    .withInflationCommissionSources(sources)
    .withBond(bond)
  const other = new ValidatorMockBuilder(voteAccounts.next().value, identities.next().value)
    .withEligibleDefaults()
    .withBond({ stakeWanted: 1_000_000, cpmpe: 0.5, balance: 1_000 })
  const ballast = new ValidatorMockBuilder(voteAccounts.next().value, identities.next().value).withExternalStake(
    2_000_000,
  )
  const dsSam = new DsSamSDK({}, defaultStaticDataProviderBuilder([validator, other, ballast]))
  const overrides =
    inflationCommissionOverrideDec == null
      ? null
      : {
          inflationCommissionsDec: new Map([[validator.voteAccount, inflationCommissionOverrideDec]]),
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

    expect(raised.samIneligibilityGates).toEqual(['pendingCommissionRaise'])
    expect(raised.samEligible).toBe(false)
    expect(raised.auctionStake.marinadeSamTargetSol).toBe(0)
    expect(raised.unstakePriority).toBe(0)
  })

  it('leaves pricing on the effective rate', async () => {
    const raised = await runWith({ effective: 0, advertised: 95 })
    const steady = await runWith({ effective: 0, advertised: 0 })

    expect(raised.values.commissions.inflationCommissionOnchainDec).toBe(0)
    expect(raised.values.commissions.inflationCommissionAdvertisedDec).toBe(0.95)
    expect(raised.revShare.totalPmpe).toBe(steady.revShare.totalPmpe)
    expect(raised.revShare.onchainDistributedPmpe).toBe(steady.revShare.onchainDistributedPmpe)
    expect(raised.revShare.bondObligationPmpe).toBe(steady.revShare.bondObligationPmpe)
  })

  it.each([
    ['a raise up to the limit', { effective: 0, advertised: 7 }],
    ['a commission cut', { effective: 95, advertised: 10 }],
    ['a high rate already effective and covered by the bid', { effective: 95, advertised: 95 }],
    ['an unknown advertised rate', { effective: 0, advertised: null }],
  ])('admits %s', async (_, sources) => {
    const validator = await runWith(sources)

    expect(validator.samIneligibilityGates).toEqual([])
    expect(validator.samEligible).toBe(true)
  })

  it('refuses a raise just above the limit', async () => {
    expect((await runWith({ effective: 7, advertised: 8 })).samIneligibilityGates).toEqual(['pendingCommissionRaise'])
  })

  it.each([
    [5, []],
    [50, ['pendingCommissionRaise']],
  ])('with a %s%% in-bond commission the gates are %j', async (inflation, gates) => {
    const validator = await runWith(
      { effective: 0, advertised: 95 },
      { ...HIGH_BID, bondInflationCommission: inflation },
    )

    expect(validator.samIneligibilityGates).toEqual(gates)
  })

  it('trusts an explicit override over the vote account', async () => {
    expect((await runWith({ effective: 0, advertised: 95 }, HIGH_BID, 0)).samIneligibilityGates).toEqual([])
  })
})
