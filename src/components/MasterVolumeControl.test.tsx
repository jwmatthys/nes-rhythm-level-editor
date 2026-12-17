// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MasterVolumeControl } from './MasterVolumeControl'

function Example() {
  const [value, setValue] = useState(100)
  return <MasterVolumeControl value={value} onChange={setValue} />
}

afterEach(cleanup)

function pointer(target: Element, type: string, y: number, buttons: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientY: y })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
  })
  fireEvent(target, event)
}

describe('master volume control', () => {
  it('opens on hover and remains open while moving into and dragging the slider', () => {
    render(<Example />)
    const button = screen.getByRole('button', { name: 'Master Volume' })
    const root = button.parentElement!
    expect(screen.queryByRole('slider')).toBeNull()
    fireEvent.mouseEnter(root)
    const slider = screen.getByRole('slider', { name: 'Master volume level' }) as HTMLInputElement
    expect(slider.getAttribute('aria-orientation')).toBe('vertical')
    expect(slider.getAttribute('aria-valuetext')).toBe('100%')
    fireEvent.mouseLeave(root, { relatedTarget: slider })
    const popover = slider.parentElement!
    const track = popover.querySelector<HTMLDivElement>('.master-volume-track')!
    track.getBoundingClientRect = () => ({ top: 20, bottom: 120, height: 100 }) as DOMRect
    popover.setPointerCapture = vi.fn()
    pointer(popover, 'pointerdown', 20, 1)
    expect(slider.value).toBe('100')
    fireEvent.mouseLeave(root, { relatedTarget: document.body })
    expect(screen.getByRole('slider')).toBe(slider)
    pointer(popover, 'pointermove', 160, 1)
    expect(slider.value).toBe('0')
    pointer(popover, 'pointermove', 85, 1)
    expect(slider.value).toBe('35')
    expect(screen.queryByText('35%')).toBeNull()
    expect(slider.getAttribute('aria-valuetext')).toBe('35%')
    pointer(popover, 'pointerup', 85, 0)
    expect(screen.queryByRole('slider')).toBeNull()
    fireEvent.mouseEnter(root)
    const reopened = screen.getByRole('slider') as HTMLInputElement
    pointer(reopened.parentElement!, 'pointermove', 20, 0)
    expect(reopened.value).toBe('35')
  })

  it('stops tracking if a mouse release is missed or pointer capture is lost', () => {
    render(<Example />)
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Master Volume' }).parentElement!)
    const slider = screen.getByRole('slider') as HTMLInputElement
    const popover = slider.parentElement!
    const track = popover.querySelector<HTMLDivElement>('.master-volume-track')!
    track.getBoundingClientRect = () => ({ top: 20, bottom: 120, height: 100 }) as DOMRect
    popover.setPointerCapture = vi.fn()
    pointer(popover, 'pointerdown', 70, 1)
    expect(slider.value).toBe('50')
    pointer(popover, 'pointermove', 20, 0)
    pointer(popover, 'pointermove', 120, 0)
    expect(slider.value).toBe('50')
    pointer(popover, 'pointerdown', 20, 1)
    fireEvent.lostPointerCapture(popover, { pointerId: 1 })
    pointer(popover, 'pointermove', 120, 1)
    expect(slider.value).toBe('100')
  })

  it('does not follow the mouse after releasing inside the popover', () => {
    render(<Example />)
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Master Volume' }).parentElement!)
    const slider = screen.getByRole('slider') as HTMLInputElement
    const popover = slider.parentElement!
    const track = popover.querySelector<HTMLDivElement>('.master-volume-track')!
    track.getBoundingClientRect = () => ({ top: 20, bottom: 120, height: 100 }) as DOMRect
    popover.getBoundingClientRect = () => ({ left: 0, right: 48, top: 0, bottom: 128 }) as DOMRect
    popover.setPointerCapture = vi.fn()
    pointer(popover, 'pointerdown', 70, 1)
    pointer(popover, 'pointerup', 70, 0)
    pointer(popover, 'pointermove', 20, 0)
    expect(slider.value).toBe('50')
    expect(screen.getByRole('slider')).toBe(slider)
  })

  it('opens from the button, retains keyboard focus, and dismisses on Escape or outside click', () => {
    render(<Example />)
    const button = screen.getByRole('button', { name: 'Master Volume' })
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.click(button)
    const slider = screen.getByRole('slider') as HTMLInputElement
    expect(document.activeElement).toBe(slider)
    fireEvent.mouseLeave(button.parentElement!, { relatedTarget: document.body })
    expect(screen.getByRole('slider')).toBe(slider)
    fireEvent.change(slider, { target: { value: '0' } })
    fireEvent.keyDown(slider, { key: 'Escape' })
    expect(screen.queryByRole('slider')).toBeNull()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('0')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('closes after hover even when the button retained focus from an earlier keyboard interaction', () => {
    render(<Example />)
    const button = screen.getByRole('button', { name: 'Master Volume' })
    button.focus()
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.click(button)
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Escape' })
    fireEvent.mouseLeave(button.parentElement!, { relatedTarget: document.body })
    fireEvent.mouseEnter(button.parentElement!)
    expect(screen.getByRole('slider')).toBeTruthy()
    fireEvent.mouseLeave(button.parentElement!, { relatedTarget: document.body })
    expect(screen.queryByRole('slider')).toBeNull()
  })
})
