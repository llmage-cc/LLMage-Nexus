import { TABLE } from '../fixtures/table-names'
import { DECK } from '../fixtures/deck-names'
import { test, expect } from './fixtures'
import { startGame } from './support/start-game'
import { combatScenario } from '../fixtures/scenarios/combat'
import { withFakeServer } from './support/fake-backend'
import { retryTimingSpecInCi } from './support/timing'

retryTimingSpecInCi()

test('FX-6, CMB-6: combat strikes: attackers lunge when combat damage resolves, not when they are declared', { tag: ['@combat', '@timing'] }, async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __strikeLog: Array<{ step: string; ghosts: number }>; __combatOrder: string[]; __ghosts: HTMLElement[] }
    w.__strikeLog = []
    w.__combatOrder = []
    w.__ghosts = []
    const lastLife = new Map<string, string>()
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver((mutations) => {
        for (const m of mutations) {
          const target = m.target instanceof HTMLElement ? m.target : m.target.parentElement
          const bar = target?.closest<HTMLElement>('.player-info-bar')
          if (bar && m.type === 'attributes' && target?.classList.contains('took-damage')) w.__combatOrder.push('hit')
          if (bar) {
            const id = bar.dataset.playerId ?? ''
            const text = bar.querySelector('.life-value')?.textContent ?? ''
            if (lastLife.has(id) && lastLife.get(id) !== text) w.__combatOrder.push('life')
            lastLife.set(id, text)
          }
          if (m.type !== 'childList') continue
          m.addedNodes.forEach((n) => {
            if (!(n instanceof HTMLElement) || !n.classList.contains('combat-strike-ghost')) return
            w.__ghosts.push(n)
            const store = (window as unknown as { __mageStore?: { getState(): { game: { step?: string } | null } } }).__mageStore
            w.__strikeLog.push({ step: String(store?.getState().game?.step ?? ''), ghosts: document.querySelectorAll('.combat-strike-ghost').length })
          })
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    })
  })

  await withFakeServer(() => combatScenario(), async () => {
    const { pageErrors } = await startGame(page, {
      prefix: 'cs',
      tableName: TABLE.combat,
      deck: DECK.lands,
      simDeck: DECK.combatSim,
    })

    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __strikeLog: unknown[] }).__strikeLog.length), { timeout: 30_000 })
      .toBeGreaterThan(0)

    const log = await page.evaluate(() => (window as unknown as { __strikeLog: Array<{ step: string }> }).__strikeLog)
    // La PRIMERA entrada es la muestra determinista del contrato: el poll de
    // arriba resuelve en cuanto hay una entrada, pero leer el log es otro
    // round-trip y el guion del Sim avanza un turno cada 400 ms mientras una
    // secuencia de golpes dura hasta ~2.9 s (MAX_STRIKES * STRIKE_GAP_MS). Las
    // entradas posteriores pueden caer ya en el DECLARE_ATTACKERS del combate
    // SIGUIENTE (no son golpes declarados ahí): filtrar el log entero confunde
    // el turno siguiente con este golpe. La primera entrada se fija con el
    // primer fantasma y no cambia.
    const first = log[0]
    expect(first, 'the strikes must have spawned at least one ghost').toBeTruthy()
    expect(
      first.step,
      `the first lunge must fire at damage, not at declaration: ${JSON.stringify(log.slice(0, 3))}`,
    ).not.toMatch(/DECLARE_ATTACKERS|DECLARE_BLOCKERS/)

    await expect.poll(() => page.evaluate(() => {
      const order = (window as unknown as { __combatOrder: string[] }).__combatOrder
      return order.includes('hit') && order.includes('life')
    }), { timeout: 5_000 }).toBe(true)
    const order = await page.evaluate(() => (window as unknown as { __combatOrder: string[] }).__combatOrder)
    expect(order.indexOf('hit'), `life must drop on the hit, not before the lunge: ${order.join(',')}`).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('hit'), `life must drop on the hit, not before the lunge: ${order.join(',')}`).toBeLessThan(order.indexOf('life'))

    const ghostCount = await page.evaluate(() => (window as unknown as { __ghosts: unknown[] }).__ghosts.length)
    expect(ghostCount, 'the strikes must have spawned ghosts, or the removal check below proves nothing').toBeGreaterThan(0)
    await expect.poll(() => page.evaluate((n) => (window as unknown as { __ghosts: HTMLElement[] }).__ghosts.slice(0, n).filter((g) => g.isConnected).length, ghostCount), { timeout: 5_000 }).toBe(0)
    expect(pageErrors, `pageerrors: ${pageErrors.map(String).join(' | ')}`).toEqual([])
  })
})
