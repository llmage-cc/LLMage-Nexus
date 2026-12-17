import { TABLE } from '../fixtures/table-names'
import { DECK } from '../fixtures/deck-names'
import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import { controlledPlayer, framesOf, gameViewOf, opponentBattlefield, parseFrames } from './support/frames'
import { quickStartGame } from './support/start-game'
import { FAKE_MODE } from './dual'
import { combatScenario } from '../fixtures/scenarios/combat'
import { withFakeServer } from './support/fake-backend'
import { retryTimingSpecInCi } from './support/timing'

retryTimingSpecInCi()

/** Verifica el combate del Sim (el HumanHelper mantiene los turnos del humano):
 *  criatura en el campo, ataque declarado y daño aplicado. Además comprueba que
 *  el atacante se muestra girado (clase `tapped`) mientras dura el combate. */
const QUARTER_TURN = 'matrix(0, 1, -1, 0, 0, 0)'

type CombatSeen = { goblin: boolean; attack: boolean; damaged: boolean; tapped: boolean; transforms: string[] }

/** El combate del Sim es un MOMENTO del guion: declara atacantes en un tick (el
 *  estado con `attackers` vive 400 ms) y lo limpia en el siguiente. Las dos
 *  pruebas de ese momento no pueden depender del ritmo de sondeo del test:
 *
 *  - el ataque y el daño son datos del wire: se enganchan del HISTORIAL de
 *    frames, no del último `gameView` (el del último sondeo puede ser ya el de
 *    después del combate, y el ataque se perdía teniéndolo en el buffer);
 *  - el giro es un estado del DOM que solo existe mientras el atacante está
 *    girado: se muestrea en cada fotograma DENTRO de la página (`rAF`, la misma
 *    técnica que `flights-compact`) y el test lee el registro una vez. Un
 *    `page.evaluate` por vuelta cuesta segundos con la lane cargada (6,8 s
 *    medidos a 6 workers en 6 vCPU) y se saltaba la ventana entera. */
async function installTappedSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = globalThis as unknown as { __cmb3Transforms?: string[] }
    w.__cmb3Transforms = []
    const tick = () => {
      const slot = document.querySelector<HTMLElement>('.card-slot.tapped[data-card-name="Raging Goblin"]')
      const seen = w.__cmb3Transforms
      if (slot && seen) {
        const transform = getComputedStyle(slot).transform
        if (transform && transform !== 'none' && seen[seen.length - 1] !== transform) seen.push(transform)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** Engancha del historial de frames lo que el wire ya dijo (goblin, atacantes,
 *  daño): un latch sobre el último gameView pierde el tick del combate. */
function latchWireCombat(page: Page, seen: CombatSeen): void {
  for (const frame of parseFrames(framesOf(page))) {
    const view = gameViewOf(frame)
    if (!view) continue
    const battlefield = opponentBattlefield(view)
    seen.goblin =
      seen.goblin ||
      Object.values(battlefield).some((p) => p.name === 'Raging Goblin' || p.displayName === 'Raging Goblin')
    const combat = (view.combat ?? []) as Array<Record<string, unknown>>
    seen.attack =
      seen.attack ||
      combat.some((group) => {
        const attackers = group.attackers
        return (Array.isArray(attackers) && attackers.length > 0) || (!!attackers && typeof attackers === 'object' && Object.keys(attackers).length > 0)
      })
    const life = controlledPlayer(view)?.life
    seen.damaged = seen.damaged || (typeof life === 'number' && life < 20)
  }
}

async function waitForSimCombat(page: Page): Promise<CombatSeen> {
  const deadline = Date.now() + 30_000
  const seen: CombatSeen = { goblin: false, attack: false, damaged: false, tapped: false, transforms: [] }
  while (Date.now() < deadline) {
    latchWireCombat(page, seen)
    if (seen.goblin && seen.attack && seen.damaged) break
    await page.waitForTimeout(150)
  }
  // El wire ya vio el ataque: el giro solo dura el resto de esa ventana, así que
  // se espera el registro del muestreador (que corre a ritmo de fotograma) en
  // vez de leer el DOM a golpe de sondeo.
  const left = Math.max(1_000, deadline - Date.now())
  await page
    .waitForFunction(
      (quarter) => ((globalThis as unknown as { __cmb3Transforms?: string[] }).__cmb3Transforms ?? []).includes(quarter),
      QUARTER_TURN,
      { polling: 'raf', timeout: left },
    )
    .catch(() => {})
  seen.transforms = await page.evaluate(
    () => (globalThis as unknown as { __cmb3Transforms?: string[] }).__cmb3Transforms ?? [],
  )
  seen.tapped = seen.transforms.length > 0
  return seen
}

function assertCombat(seen: CombatSeen) {
  expect(seen.goblin, 'el Sim debería lanzar el Raging Goblin (criatura en su campo)').toBeTruthy()
  expect(seen.attack, 'el Sim debería declarar atacantes (combate con atacantes)').toBeTruthy()
  expect(seen.damaged, 'el daño de combate debería bajar la vida del humano por debajo de 20').toBeTruthy()
  expect(seen.tapped, 'el atacante debería verse girado (clase tapped en su CardSlot) durante el combate').toBeTruthy()
}

test('CMB-3: the Sim casts a creature and attacks, the attacker is drawn tapped and the damage lowers life', { tag: ['@combat', '@timing'] }, async ({ page }) => {
  await installTappedSampler(page)
  await withFakeServer(() => combatScenario(), async () => {
    const { frames, pageErrors } = await quickStartGame(page, {
      prefix: 'cb',
      tableName: TABLE.combat,
      // mazo humano solo tierras: la partida no avanza sola (nada que lanzar) y el
      // Sim (tierras + Raging Goblin) ataca; el helper pasa las prioridades
      ...(FAKE_MODE ? {} : { deck: DECK.lands, simDeck: DECK.combatSim }),
    })
    void frames

    // el Sim juega tierra y lanza el Raging Goblin (mano determinista: 4 Mountain + 2 Goblin),
    // ataca con todo (haste: el mismo turno en que entra) y el daño baja la vida del humano
    const seen = await waitForSimCombat(page)
    assertCombat(seen)

    // La clase `tapped` debe traducirse en rotación REAL: mientras el atacante
    // está girado, alguno de los fotogramas muestreados tiene que ser el cuarto
    // de vuelta exacto. El registro cubre TODO el combate, así que una animación
    // que fije `transform` en identidad (o en otro ángulo) no puede colarse: el
    // cuarto de vuelta no aparecería nunca. (Regresión 2026-09-01: `entering`
    // clavado + fill forwards de cardAppear pisaba `.tapped` con identidad.)
    expect(
      seen.transforms,
      `el atacante debería estar rotado 90° (transforms vistos: ${seen.transforms.join(' | ') || 'ninguno'})`,
    ).toContain(QUARTER_TURN)

    expect(pageErrors, `pageerrors: ${pageErrors.map(String).join(' | ')}`).toEqual([])
  })
})
