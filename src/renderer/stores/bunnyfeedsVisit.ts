import { useSyncExternalStore } from 'react'

type Delivery = 'waiting' | 'writing' | 'sent' | 'failed'
const states = new Map<string, Delivery>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The indicator follows the comment across views, but never goes into a save. */
export function useDelivery(id: string): Delivery | undefined {
  return useSyncExternalStore(subscribe, () => states.get(id))
}

export function setDelivery(id: string, state: Delivery): void {
  states.set(id, state)
  listeners.forEach(listener => listener())
  if (state === 'sent') setTimeout(() => {
    if (states.get(id) !== 'sent') return
    states.delete(id)
    listeners.forEach(listener => listener())
  }, 2000)
}

export function resetDeliveries(): void {
  states.clear()
  listeners.forEach(listener => listener())
}
