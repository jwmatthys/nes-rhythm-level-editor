export function deterministicStringify(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort)
    if (item !== null && typeof item === 'object') {
      const record = item as Record<string, unknown>
      return Object.fromEntries(
        Object.keys(record).sort().map((key) => [key, sort(record[key])]),
      )
    }
    return item
  }
  return JSON.stringify(sort(value))
}
