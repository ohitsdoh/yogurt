import { expect, it } from 'vitest'
import { weekOf } from '../src/renderer/src/screens/Decisions'

it('groups the Decision log by the Monday each week starts on', () => {
  const monday = new Date(2026, 10, 23).getTime()
  expect(weekOf(new Date(2026, 10, 23, 9).getTime())).toBe(monday)
  expect(weekOf(new Date(2026, 10, 29, 23, 59).getTime())).toBe(monday)
  expect(weekOf(new Date(2026, 10, 30, 0, 1).getTime())).toBe(new Date(2026, 10, 30).getTime())
})
