import { test, expect } from '@playwright/test'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import { makeBaseScenario } from '../fixtures/fake'

fakeOnly()

const TABLE_ID = 'table-join-err'
const TABLE_NAME = 'join-err-e2e'

function failingScenario(failActions: Record<string, { error: string; errorCode?: string }>, tableState = 'READY_TO_START') {
  return () =>
    makeBaseScenario({
      tableId: TABLE_ID,
      tableName: TABLE_NAME,
      gameId: 'game-join-err',
      tableState,
      tableStateText: tableState === 'DUELING' ? 'Partida en curso' : 'Lista',
      seats: [
        { playerName: 'e2e', seatIndex: 0, playerType: 'HUMAN' },
        { playerName: '', seatIndex: 1, playerType: 'HUMAN' },
      ],
      onRequest: (conn, action, _args, requestId) => {
        const failure = failActions[action]
        if (!failure) return false
        conn.fail(requestId, action, failure.error, failure.errorCode)
        return true
      },
    })
}

test.describe('Errores de unión a mesa', () => {
  test('LBY-7: a failed join is shown inside the dialog, translated and dismissable', async ({ page }) => {
    await withFakeServer(
      failingScenario({ joinTable: { error: 'Join Table Wrong password.', errorCode: 'PASSWORD' } }),
      async () => {
        await login(page, 'e2e')

        await page.getByRole('button', { name: /^Unirse$/ }).click()
        await expect(page.getByTestId('join-table-dialog')).toBeVisible()

        await page.getByRole('button', { name: /Unirse con/ }).click()

        const banner = page.getByTestId('join-error')
        await expect(banner).toBeVisible()
        await expect(banner).toContainText('La contraseña de la mesa es incorrecta')
        await expect(page.getByTestId('lobby-error')).toHaveCount(0)

        await banner.getByRole('button', { name: 'Cerrar' }).click()
        await expect(page.getByTestId('join-error')).toHaveCount(0)
        await expect(page.getByTestId('join-table-dialog')).toBeVisible()
      },
    )
  })

  test('el error del lobby (Espectar) es descartable', async ({ page }) => {
    await withFakeServer(
      // DUELING is the state where the server's refusal is a real error: the
      // spectator is told and the banner is dismissible (a staging table takes
      // the waiting-room path instead, covered by the next test).
      failingScenario({ watchTable: { error: 'Table not found' } }, 'DUELING'),
      async () => {
        await login(page, 'e2e')

        await page.getByRole('button', { name: 'Espectar' }).click()

        const banner = page.getByTestId('lobby-error')
        await expect(banner).toBeVisible()
        await expect(banner).toContainText('La mesa no existe o ya ha sido cerrada')

        await banner.getByRole('button', { name: 'Cerrar' }).click()
        await expect(page.getByTestId('lobby-error')).toHaveCount(0)
      },
    )
  })

  test('un watch rechazado en staging abre la sala de espera de espectador, sin banner', async ({ page }) => {
    await withFakeServer(
      // The server only accepts watchTable once the table is DUELING; a staging
      // table is refused. That is not a failure for the spectator: the client
      // opens the waiting room and promotes on the host's start.
      failingScenario({ watchTable: { error: 'Table not found' } }),
      async () => {
        await login(page, 'e2e')

        await page.getByRole('button', { name: 'Espectar' }).click()

        await expect(page.locator('.spectator-staging-screen')).toBeVisible({ timeout: 10_000 })
        await expect(page.getByTestId('lobby-error')).toHaveCount(0)
      },
    )
  })
})
