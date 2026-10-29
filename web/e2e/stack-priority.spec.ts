import { expect, test } from './fixtures'
import { blockLocalizedEnrich, fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { quickStartGame } from './support/start-game'
import { stackPriorityScenario } from '../fixtures/scenarios/stackPriority'
import { SIM_PLAYER_ID } from '../fixtures/humanGameConstants'
fakeOnly()

/** Budget for one UI expectation in the sequence below; the test's total
 *  budget is derived from it (see test.setTimeout). */
const STEP_TIMEOUT_MS = 10_000

test.describe('Pila, Disparos y Prioridad Avanzada (Bloque B)', () => {
  test('Hold Priority, APNAP Trigger Stacking y Tormenta con copias @spells', async ({ page }) => {
    // Every assertion below is already bounded on its own (10 s per UI wait), so
    // the total budget must cover the sum of those bounds plus the game setup
    // (~20-30 s: login, table, helper, start). The old 45 s cap was shorter than
    // that sum, so a run in which no single step timed out still redded on host
    // speed alone — 33 s measured here on an idle box leaves 12 s of headroom.
    test.setTimeout(40_000 + 10 * STEP_TIMEOUT_MS)

    await withFakeServer(() => stackPriorityScenario(), async () => {
      await blockLocalizedEnrich(page)
      const { pageErrors, helper } = await quickStartGame(page, {
        prefix: 'stk',
      })

      const board = page.locator('.game-board')
      await expect(board).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      // ─────────────────────────────────────────────────────────────
      // ETAPA 1: Retención de Prioridad (Hold Priority)
      // ─────────────────────────────────────────────────────────────

      // 1.1 Validar toggle de Hold Priority en el menú ▾ del botón Pasar
      await page.locator('[data-testid="pass-split-toggle"]').click()
      const holdPriorityToggle = page.locator('.hold-priority-toggle input')
      await expect(holdPriorityToggle, 'toggle de Retener Prioridad visible').toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await holdPriorityToggle.check()

      await page.screenshot({ path: 'e2e/shots/stack-priority-01-hold-priority-toggle.png' })

      // 1.2 Lanzar Infernal Tutor con prioridad retenida
      expect(await helper.playCard('card-tutor')).toBeTruthy()

      // 1.3 Comprobar que Infernal Tutor está en la pila y la prioridad sigue activa para el jugador
      const stackZone = page.locator('.stack-zone')
      await expect(stackZone, 'pila visible con Infernal Tutor').toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(page.locator('.stack-tl-entry', { hasText: 'Infernal Tutor' })).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      await page.screenshot({ path: 'e2e/shots/stack-priority-02-spell-on-stack-holding.png' })

      // 1.4 Responder a tu propio hechizo lanzando Lion's Eye Diamond
      expect(await helper.playCard('card-led')).toBeTruthy()

      // 1.5 Comprobar que ambos hechizos están en la pila simultáneamente
      await expect(page.locator('.stack-tl-entry', { hasText: "Lion's Eye Diamond" })).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      await page.screenshot({ path: 'e2e/shots/stack-priority-03-stacked-spells-in-response.png' })

      expect(await helper.passPriority()).toBeTruthy()

      // ─────────────────────────────────────────────────────────────
      // ETAPA 2: Ordenación de Disparos Múltiples Simultáneos (APNAP)
      // ─────────────────────────────────────────────────────────────

      // 2.1 Esperar el modal de elección de orden de disparos
      const abilityDialog = page.locator('.feedback-dialog.choose-ability, .feedback-dialog')
      await expect(abilityDialog, 'diálogo de orden de disparos APNAP visible').toBeVisible({ timeout: STEP_TIMEOUT_MS })
      await expect(abilityDialog).toContainText('APNAP')

      const choiceBtn = abilityDialog.locator('button', { hasText: 'Soul Warden' }).first()
      await expect(choiceBtn).toBeVisible({ timeout: STEP_TIMEOUT_MS })

      await page.screenshot({ path: 'e2e/shots/stack-priority-04-apnap-trigger-ordering.png' })

      // 2.2 Seleccionar el orden y validar resolución de vida (humano 21, rival 19)
      await choiceBtn.click()

      const humanLife = page.locator('.pz-bottom-row .life-value')
      await expect(humanLife).toContainText('21', { timeout: STEP_TIMEOUT_MS })

      // ─────────────────────────────────────────────────────────────
      // ETAPA 3: Tormenta (Storm) y Copias en la Pila con Re-targeting
      // ─────────────────────────────────────────────────────────────

      // 3.1 Lanzar Grapeshot con Storm count=2
      expect(await helper.playCard('card-grapeshot')).toBeTruthy()

      // 3.2 Verificar que el prompt de objetivo para las copias aparece
      const targetPrompt = page.locator('.feedback-dialog, .targeting-bar')
      await expect(targetPrompt, 'prompt de selección de objetivo para copia de tormenta').toBeVisible({ timeout: STEP_TIMEOUT_MS })

      await page.screenshot({ path: 'e2e/shots/stack-priority-05-storm-copies-targeting.png' })

      // 3.3 Elegir al oponente como objetivo de la copia
      expect(await helper.playCard(SIM_PLAYER_ID)).toBeTruthy()

      // 3.4 Validar daño total de las 3 copias/original (vida del rival de 19 a 16)
      const oppLife = page.locator('.oz-top-row .life-value')
      await expect(oppLife).toContainText('16', { timeout: STEP_TIMEOUT_MS })

      // ─────────────────────────────────────────────────────────────
      // Validación final de cero errores
      // ─────────────────────────────────────────────────────────────
      expect(pageErrors, `pageerrors: ${pageErrors.map(String).join(' | ')}`).toEqual([])
    })
  })
})
