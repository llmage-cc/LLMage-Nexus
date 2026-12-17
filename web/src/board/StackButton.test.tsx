import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import StackButton from './StackButton'

describe('StackButton', () => {
  afterEach(cleanup)

  it('shows the stack count and opens the stack on tap', () => {
    const onClick = vi.fn()
    const { getByTestId } = render(<StackButton count={3} onClick={onClick} />)
    expect(getByTestId('stack-button-count').textContent).toBe('3')
    expect(getByTestId('stack-button').getAttribute('aria-label')).toContain('3')
    fireEvent.click(getByTestId('stack-button'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
