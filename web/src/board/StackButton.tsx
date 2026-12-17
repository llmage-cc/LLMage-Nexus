import type { CSSProperties } from 'react'
import IconButton from '../ui/IconButton'
import { useTranslation } from '../i18n'
import './StackButton.css'

export interface StackButtonProps {
  count: number
  onClick: () => void
  style?: CSSProperties
}

export default function StackButton({ count, onClick, style }: StackButtonProps) {
  const { t } = useTranslation()
  const label = `${t('game', 'stack_open')} (${count})`
  return (
    <IconButton
      className="stack-button"
      data-testid="stack-button"
      label={label}
      icon="layers"
      size="md"
      style={style}
      onClick={onClick}
    >
      <span className="stack-button-count" data-testid="stack-button-count">{count}</span>
    </IconButton>
  )
}
