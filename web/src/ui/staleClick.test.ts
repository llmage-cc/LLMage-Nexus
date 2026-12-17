import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installStaleClickGuard, isStaleClick } from './staleClick'

let cleanup: (() => void) | null = null
let underPoint: Element | null = null

function makeButton(id: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.id = id
  button.textContent = id
  document.body.appendChild(button)
  return button
}

beforeEach(() => {
  underPoint = null
  document.elementFromPoint = vi.fn(() => underPoint)
})

afterEach(() => {
  cleanup?.()
  cleanup = null
  document.body.innerHTML = ''
})

describe('isStaleClick', () => {
  it('accepts a click on the element that received the press', () => {
    const button = makeButton('a')
    expect(isStaleClick(button, button, button)).toBe(false)
  })

  it('accepts a click on a descendant or an ancestor of the pressed hit', () => {
    const button = makeButton('a')
    const child = document.createElement('span')
    button.appendChild(child)
    expect(isStaleClick(button, button, child)).toBe(false)
    expect(isStaleClick(button, child, button)).toBe(false)
  })

  it('rejects a click whose pressed element left the document', () => {
    const button = makeButton('a')
    button.remove()
    expect(isStaleClick(button, null, makeButton('b'))).toBe(true)
  })

  it('rejects a click whose pressed hit left the document', () => {
    const button = makeButton('a')
    const gone = makeButton('gone')
    gone.remove()
    expect(isStaleClick(button, gone, makeButton('b'))).toBe(true)
  })

  it('rejects a click in a different subtree than the press', () => {
    const a = makeButton('a')
    const b = makeButton('b')
    expect(isStaleClick(a, a, b)).toBe(true)
  })

  it('ignores clicks with no recorded press or hit', () => {
    const button = makeButton('a')
    expect(isStaleClick(null, button, button)).toBe(false)
    expect(isStaleClick(button, null, button)).toBe(false)
    expect(isStaleClick(button, button, null)).toBe(false)
  })
})

describe('installStaleClickGuard', () => {
  it('does not run a handler on the control that appeared under a lifted finger', () => {
    cleanup = installStaleClickGuard()
    const first = makeButton('first')
    const second = makeButton('second')
    const handler = vi.fn()
    second.addEventListener('click', handler)

    underPoint = first
    first.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    first.remove()
    underPoint = second
    second.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }))
    second.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))

    expect(handler).not.toHaveBeenCalled()
  })

  it('runs a handler for a click on the control that received the press', () => {
    cleanup = installStaleClickGuard()
    const button = makeButton('button')
    const handler = vi.fn()
    button.addEventListener('click', handler)

    underPoint = button
    button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    button.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))

    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('does not block a keyboard activation that follows no pointer press', () => {
    cleanup = installStaleClickGuard()
    const button = makeButton('button')
    const handler = vi.fn()
    button.addEventListener('click', handler)

    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('keeps the press when an unrelated programmatic click arrives mid-press', () => {
    cleanup = installStaleClickGuard()
    const first = makeButton('first')
    const second = makeButton('second')
    const other = makeButton('other')
    const handler = vi.fn()
    second.addEventListener('click', handler)

    underPoint = first
    first.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    other.click()
    first.remove()
    underPoint = second
    second.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }))
    second.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))

    expect(handler).not.toHaveBeenCalled()
  })
})
