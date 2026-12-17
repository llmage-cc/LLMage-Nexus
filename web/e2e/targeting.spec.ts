import { fakeOnly } from './support/fake-mode'
import { test, expect } from './fixtures'
fakeOnly()
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  countUntappedLands,
  gameViewOf,
  latchGameView,
  lastGameView,
  myHandEntries,
  opponentPlayer,
  parseFrames,
  playableInView,
  waitFrame,
} from './support/frames'
import { playableInSceneByName, waitScene } from './support/scene'
import { quickStartGame } from './support/start-game'
import { targetingScenario } from '../fixtures/scenarios/targeting'
import { withFakeServer } from './support/fake-backend'
import { feedbackDialog, payMana } from './support/game-screen'

const SHOTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots')

test('TGT-1: casting Lightning Bolt marks its legal targets on the board, players included, and clears them once it resolves', { tag: '@targeting' }, async ({ page }) => {
  await withFakeServer(() => targetingScenario(), async () => {
  const { frames, pageErrors, helper } = await quickStartGame(page, { prefix: 'tg' })

  // (a) esperar la mano inicial (mulligan auto-keep); el mazo automático es
  //     determinista (sin barajar): 4 Mountain + 3 Bolt en la mano inicial
  await waitFrame(
    page,
    (f) => {
      const view = gameViewOf(f)
      return !!view && myHandEntries(view).length >= 6
    },
    'mano inicial',
    20_000,
  )
  const handNames = myHandEntries(lastGameView(parseFrames(frames))).map(([, c]) => c.name)
  expect(
    handNames.includes('Mountain') && handNames.includes('Lightning Bolt'),
    `la mano automática debería ser jugable (tiene: ${handNames.join(', ')})`,
  ).toBeTruthy()

  // (b) el helper juega la Mountain del desarrollo: esperar el campo con tierra.
  //     La tierra SIN GIRAR es un estado transitorio (el primer pago la gira),
  //     así que se engancha del historial de frames (patrón CMB-3): el frame que
  //     prueba el desarrollo queda en el buffer aunque el sondeo llegue tarde.
  const landView = await latchGameView(page, (view) => countUntappedLands(view).count >= 1, { timeoutMs: 20_000 })
  expect(countUntappedLands(landView).count >= 1, 'la Mountain debería jugarse (helper)').toBeTruthy()

  // (c) esperar el Bolt jugable en MI main phase (como instantáneo es jugable
  //     también en el turno del rival: clicar ahí es una carrera con la ventana).
  //     canPlayObjects es un estado transitorio del wire: latch del historial.
  const boltView = await latchGameView(
    page,
    (view) => {
      const me = controlledOf(view)
      return !!me && me.isActive === true && view.phase === 'PRECOMBAT_MAIN' && !!playableInView(view, 'Lightning Bolt')
    },
    { timeoutMs: 20_000 },
  )
  const boltId = playableInView(boltView, 'Lightning Bolt') ?? (await playableInSceneByName(page, 'Lightning Bolt'))
  expect(boltId, 'Lightning Bolt debería ser jugable desde la mano').toBeTruthy()

  // (d) lanzar el Bolt por WS (determinista); el targeting y el pago se verifican por UI
  if (!boltId) throw new Error('sin id del Bolt')
  expect(await helper.playCard(boltId), 'el Bolt debería lanzarse por WS').toBeTruthy()

  // (e) GAME_TARGET real + diálogo de targeting
  await waitFrame(
    page,
    (f) => f.method === 'GAME_TARGET' && !/bottom of your library/i.test(String(f.data?.message ?? '')),
    'GAME_TARGET del Lightning Bolt',
  )
  await expect(feedbackDialog(page), `pageerrors: ${pageErrors.map(String).join(' | ')}`).toContainText(/Lightning Bolt/, { timeout: 15_000 })

  // (f) evidencias visuales del targeting en el CANVAS por estado de escena
  //     (determinista): el targeting está activo, con fuente y objetivos reales.
  //     El pulso (animación) se cubre por unit test de drawTargetFx.
  const tActive = await waitScene(page, 'targeting', (t) => t.active, 'targeting activo en la escena')
  expect(tActive.ids.length, 'el targeting debería listar objetivos válidos').toBeGreaterThan(0)
  const opponent = opponentPlayer(lastGameView(parseFrames(frames)))
  expect(opponent?.playerId, 'debería haber un oponente').toBeTruthy()
  const tIds = new Set(tActive.ids)
  expect(
    tIds.has(opponent!.playerId!),
    'el oponente debería ser un objetivo válido del targeting',
  ).toBeTruthy()

  // (g) resolver: objetivo al jugador oponente por WS (determinista; las
  //     aserciones visuales ya se hicieron con el diálogo abierto)
  if (opponent?.playerId) {
    expect(await helper.playCard(opponent.playerId), 'objetivo del Bolt').toBeTruthy()
  } else {
    const dialog = feedbackDialog(page)
    const oppName = opponent?.name
    const button = oppName
      ? dialog.getByRole('button', { name: new RegExp(oppName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first()
      : dialog.getByRole('button').first()
    await expect(button).toBeVisible({ timeout: 15_000 })
    await button.click()
  }

  // (h) pagar maná: reutiliza el bucle determinista compartido en
  //     support/game-screen (cursor estricto + retry de fuente sin girar).
  await payMana(page, helper)

  // (i) resolución: el helper pasa las prioridades del stack; la vida del
  //     oponente baja a 17 (3 de daño del Bolt)
  await waitFrame(
    page,
    (f) => {
      const view = gameViewOf(f)
      const opp = opponentPlayer(view)
      return opp?.playerId === opponent?.playerId && opp?.life === 17
    },
    'Bolt resuelto (vida del oponente 17)',
    15_000,
  )

  // (j) el tablero vuelve al estado no-targeting: el targeting se desactiva en la
  //     escena (determinista, sin byte-diff del canvas)
  const tInactive = await waitScene(page, 'targeting', (t) => !t.active, 'targeting desactivado tras resolver')
  expect(tInactive.ids.length, 'sin objetivos activos tras resolver').toBe(0)

  // evidencia visual (no es aserción): captura del tablero post-resolución
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  const resolved = path.join(SHOTS_DIR, 'targeting-resolved.png')
  await page.locator('.game-board').screenshot({ path: resolved })

  // (k) cero pageerrors
  expect(pageErrors, `pageerrors: ${pageErrors.map(String).join(' | ')}`).toEqual([])

  await test.info().attach('targeting-resolved', {
    body: fs.readFileSync(resolved),
    contentType: 'image/png',
  })
  })
})

function controlledOf(view: Record<string, unknown> | null) {
  const players = (view?.players ?? []) as { playerId?: string; isActive?: boolean; controlled?: boolean }[]
  return players.find((p) => p.controlled)
}