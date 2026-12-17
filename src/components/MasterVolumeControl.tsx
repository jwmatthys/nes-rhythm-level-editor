import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export function MasterVolumeControl({ value, onChange }: {
  value: number
  onChange: (value: number) => void
}) {
  const [open, setOpen] = useState(false)
  const focusSlider = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const activePointer = useRef<number | null>(null)
  const suppressHover = useRef(false)
  const keyboardFocus = useRef(false)

  useLayoutEffect(() => {
    if (open && focusSlider.current) {
      slider.current?.focus()
      focusSlider.current = false
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        dragging.current = false
        activePointer.current = null
        setOpen(false)
      }
    }
    const release = (event: PointerEvent) => {
      dragging.current = false
      activePointer.current = null
      const inside = [button.current, slider.current?.parentElement].some((element) => {
        if (!element) return false
        const bounds = element.getBoundingClientRect()
        return event.clientX >= bounds.left && event.clientX < bounds.right &&
          event.clientY >= bounds.top && event.clientY < bounds.bottom
      })
      if (!inside &&
        !(keyboardFocus.current && root.current?.contains(document.activeElement))) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [open])

  function updateFromPointer(clientY: number) {
    const bounds = track.current?.getBoundingClientRect()
    if (!bounds || bounds.height <= 0) return
    const fraction = Math.max(0, Math.min(1, (bounds.bottom - clientY) / bounds.height))
    onChange(Math.round(fraction * 100))
  }

  return (
    <div
      className="master-volume-control"
      data-open={open}
      ref={root}
      onMouseEnter={() => {
        if (!suppressHover.current) {
          if (!open) keyboardFocus.current = false
          setOpen(true)
        }
      }}
      onMouseLeave={(event) => {
        suppressHover.current = false
        if (event.relatedTarget instanceof Node && root.current?.contains(event.relatedTarget)) return
        if (!dragging.current && !(keyboardFocus.current && root.current?.contains(document.activeElement))) setOpen(false)
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && root.current?.contains(event.relatedTarget)) return
        if (!dragging.current && !root.current?.matches(':hover')) setOpen(false)
      }}
      onKeyDown={(event) => {
        keyboardFocus.current = true
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        suppressHover.current = true
        dragging.current = false
        activePointer.current = null
        setOpen(false)
        button.current?.focus()
      }}
      onPointerDown={() => { keyboardFocus.current = false }}
    >
      <button
        ref={button}
        type="button"
        aria-label="Master Volume"
        aria-expanded={open}
        title="Master Volume"
        onClick={() => {
          if (open) slider.current?.focus()
          else {
            focusSlider.current = true
            setOpen(true)
          }
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M 3 21 L 21 3 L 21 21 Z" /></svg>
      </button>
      {open && (
        <div
          className="master-volume-popover"
          onPointerDown={(event) => {
            if (event.button !== 0 || activePointer.current !== null) return
            event.preventDefault()
            slider.current?.focus()
            dragging.current = true
            activePointer.current = event.pointerId
            event.currentTarget.setPointerCapture(event.pointerId)
            updateFromPointer(event.clientY)
          }}
          onPointerMove={(event) => {
            if (activePointer.current !== event.pointerId) return
            if (event.pointerType === 'mouse' && event.buttons === 0) {
              activePointer.current = null
              dragging.current = false
              return
            }
            updateFromPointer(event.clientY)
          }}
          onPointerUp={(event) => {
            if (activePointer.current !== event.pointerId) return
            updateFromPointer(event.clientY)
            activePointer.current = null
            dragging.current = false
          }}
          onLostPointerCapture={() => {
            activePointer.current = null
            dragging.current = false
          }}
        >
          <div className="master-volume-track" ref={track} aria-hidden="true">
            <span className="master-volume-thumb" style={{ top: `${100 - value}%` }} />
          </div>
          <input
            ref={slider}
            type="range"
            min="0"
            max="100"
            step="1"
            value={value}
            aria-label="Master volume level"
            aria-orientation="vertical"
            aria-valuetext={`${value}%`}
            onChange={(event) => onChange(Number(event.currentTarget.value))}
          />
        </div>
      )}
    </div>
  )
}
