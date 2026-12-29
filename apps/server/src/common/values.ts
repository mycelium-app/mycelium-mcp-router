export function at(value: unknown, ...path: (string | number)[]): unknown {
  let found = value

  for (const key of path) {
    if (typeof found !== 'object' || found === null || !Object.hasOwn(found, key)) {
      return null
    }

    found = (found as Record<string | number, unknown>)[key]
  }

  return found ?? null
}

export function textAt(value: unknown, ...path: (string | number)[]): string | undefined {
  const found = at(value, ...path)

  return typeof found === 'string' ? found : undefined
}

export function trimmedAt(value: unknown, ...path: (string | number)[]): string | undefined {
  return textAt(value, ...path)?.trim() || undefined
}

export function numberAt(value: unknown, ...path: (string | number)[]): number | undefined {
  const found = at(value, ...path)

  return typeof found === 'number' ? found : undefined
}

export function countAt(value: unknown, ...path: (string | number)[]): number | undefined {
  const found = numberAt(value, ...path)

  return Number.isSafeInteger(found) && (found ?? -1) >= 0 ? found : undefined
}

export function booleanAt(value: unknown, ...path: (string | number)[]): boolean | undefined {
  const found = at(value, ...path)

  return typeof found === 'boolean' ? found : undefined
}

export function listAt(value: unknown, ...path: (string | number)[]): unknown[] {
  const found = at(value, ...path)

  return Array.isArray(found) ? found : []
}

export function clamp(value: number, least: number, most: number): number {
  return Math.min(Math.max(value, least), most)
}
