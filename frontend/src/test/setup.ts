import { createElement, Fragment, type ComponentType, type ReactNode } from 'react'
import '@testing-library/jest-dom/vitest'
import { vi } from 'vitest'

// Render Framer Motion primitives synchronously as plain DOM elements in jsdom.
// `MotionGlobalConfig.skipAnimations = true` still mounts elements with their
// `initial` inline styles (e.g. `opacity: 0`) and defers applying the `animate`
// target to a `requestAnimationFrame` callback, causing `toBeVisible()` assertions
// and `AnimatePresence` exits to race under concurrent Vitest workers.
vi.mock('framer-motion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('framer-motion')>()
  actual.MotionGlobalConfig.skipAnimations = true

  const componentCache = new Map<string, ComponentType<Record<string, unknown>>>()

  function stripMotionProps(props: Record<string, unknown>): Record<string, unknown> {
    const domProps: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(props)) {
      if (key === 'style' || !actual.isValidMotionProp(key)) {
        domProps[key] = value
      }
    }
    return domProps
  }

  const motion = new Proxy(actual.motion, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then' || prop === '__esModule') {
        return Reflect.get(target, prop)
      }
      if (prop === 'create') {
        return (Component: ComponentType<Record<string, unknown>>) =>
          (props: Record<string, unknown>) =>
            createElement(Component, stripMotionProps(props))
      }
      let Component = componentCache.get(prop)
      if (!Component) {
        Component = (props: Record<string, unknown>) => createElement(prop, stripMotionProps(props))
        Component.displayName = `motion.${prop}`
        componentCache.set(prop, Component)
      }
      return Component
    },
  })

  return {
    ...actual,
    motion,
    AnimatePresence: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
    MotionConfig: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
  }
})
