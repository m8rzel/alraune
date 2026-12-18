// Meldung an der Platzgrenze: Team mit zu wenig gebuchten Plätzen braucht mehr Plätze, kein Upgrade
import { describe, expect, it } from 'vitest'
import { LimitChecker } from '../src/billing/limits'
import { DEFAULT_PLANS } from '../src/billing/plans'
import type { Store } from '../src/store/types'

function checker(seats: number | null, tier = 'team') {
  const sub = { tier, status: 'active', seats, renews_at: Date.now() + 86_400_000, cancel_at_period_end: 0, grace_until: null, provider_ref: null, provider_customer: null, billing_interval: 'month' }
  const store = { billing: { getSubscription: async () => sub } } as unknown as Store
  const c = new LimitChecker({ hosted: true, plans: DEFAULT_PLANS, store })
  return (used: number) => {
    c.setCounter('seats', async () => used)
    return c.check('acc', 'seats', 'org')
  }
}

describe('Platzgrenze der Organisation', () => {
  it('1 gebuchter Platz belegt: Hinweis auf weitere Plätze, nicht auf ein Upgrade', async () => {
    await expect(checker(1)(1)).rejects.toThrow('Dein Abo umfasst 1 Platz und alle sind belegt – weitere Plätze buchst du unter Abo')
    await expect(checker(3)(3)).rejects.toThrow(/umfasst 3 Plätze/)
    await expect(checker(3)(2)).resolves.toBeUndefined()
  })
  it('an der Grenze der Stufe selbst bleibt es beim Upgrade-Hinweis', async () => {
    const cap = DEFAULT_PLANS.find((p) => p.tier === 'team')!.limits.seats!
    await expect(checker(cap)(cap)).rejects.toThrow(`Team erlaubt ${cap} Plätze je Organisation – Upgrade unter Abo`)
  })
})
