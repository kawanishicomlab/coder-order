import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

export function Stepper({
  value,
  onChange,
  min = 1,
  max = 99,
  label,
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  label: string
}) {
  return (
    <div className="stepper" role="group" aria-label={`${label}の数量`}>
      <button onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="1つ減らす">
        −
      </button>
      <output aria-live="polite">{value}</output>
      <button onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="1つ増やす">
        ＋
      </button>
    </div>
  )
}

// 開いている間は背面のスクロールを止め、Escape と背景タップで閉じる
function useModal(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = overflow
      removeEventListener('keydown', onKey)
    }
  }, [onClose])
}

export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useModal(onClose)
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="grip" />
        {children}
      </div>
    </div>
  )
}

export function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useModal(onClose)
  return (
    <div className="backdrop middle" onClick={onClose}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}

type ToastState = { id: number; message: string; action?: { label: string; run: () => void } }

export function useToast() {
  const [toast, setToast] = useState<ToastState>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const show = useCallback((message: string, action?: ToastState['action']) => {
    clearTimeout(timer.current)
    setToast({ id: Date.now(), message, action })
    timer.current = setTimeout(() => setToast(undefined), action ? 6000 : 1600)
  }, [])
  const node = toast && (
    <div className="toast" role="status" key={toast.id}>
      <span>{toast.message}</span>
      {toast.action && (
        <button
          onClick={() => {
            toast.action!.run()
            setToast(undefined)
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  )
  return [node, show] as const
}

const svg = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {path}
  </svg>
)

export const Icon = {
  menu: svg(<path d="M5 4v7a3 3 0 0 0 6 0V4M8 4v16M19 20V4c-2.5 1-4 3.5-4 7h4" />),
  keypad: svg(<path d="M6 5h.01M12 5h.01M18 5h.01M6 11h.01M12 11h.01M18 11h.01M6 17h.01M12 17h.01M18 17h.01" strokeWidth="3" />),
  cart: svg(<path d="M3 4h2.5l2.2 10.5h10.2L20 7H7M9.5 19.5h.01M16.5 19.5h.01" />),
  receipt: svg(<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6" />),
  check: svg(<path d="M5 12.5l4.5 4.5L19 7.5" />),
  chevron: svg(<path d="M9 6l6 6-6 6" />),
}
