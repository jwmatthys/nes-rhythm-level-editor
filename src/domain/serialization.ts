export function deterministicStringify(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort)
    if (item !== null && typeof item === 'object') {
      const record = item as Record<string, unknown>
      return Object.keys(record)
        .sort()
        .reduce<Record<string, unknown>>((sorted, key) => {
          sorted[key] = sort(record[key])
          return sorted
        }, {})
    }
    return item
  }
  return JSON.stringify(sort(value))
}
