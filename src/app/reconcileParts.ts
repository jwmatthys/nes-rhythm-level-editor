import { isPartCompatibleWithChannel } from './editorSession'
import type {
  ChannelId,
  ImportedPart,
  NESChannelConfiguration,
  NormalizedScore,
} from '../domain/types'

const CHANNELS: readonly ChannelId[] = ['pulse1', 'pulse2', 'triangle', 'noise']

export interface ReimportAssignmentIssue {
  channel: ChannelId
  partId: string
  reason: 'missing' | 'ambiguous' | 'incompatible'
}

export interface ReconciledAssignments {
  channels: NESChannelConfiguration
  issues: readonly ReimportAssignmentIssue[]
}

function sourceId(part: ImportedPart): string | undefined {
  return part.sourceMetadata?.musicXmlPartId || undefined
}

function uniqueMatches(
  parts: readonly ImportedPart[],
  matches: (part: ImportedPart) => boolean,
): ImportedPart[] {
  return parts.filter(matches)
}

function findReplacement(
  oldPart: ImportedPart,
  oldParts: readonly ImportedPart[],
  newParts: readonly ImportedPart[],
): { part: ImportedPart } | { reason: ReimportAssignmentIssue['reason'] } {
  const exact = uniqueMatches(newParts, (part) => part.id === oldPart.id)
  if (exact.length === 1) return { part: exact[0] }
  if (exact.length > 1) return { reason: 'ambiguous' }

  const id = sourceId(oldPart)
  if (id) {
    const previous = uniqueMatches(oldParts, (part) => sourceId(part) === id)
    const replacements = uniqueMatches(newParts, (part) => sourceId(part) === id)
    if (replacements.length > 0) {
      return previous.length === 1 && replacements.length === 1
        ? { part: replacements[0] }
        : { reason: 'ambiguous' }
    }
  }

  const name = oldPart.displayName.trim()
  if (!name) return { reason: 'missing' }
  const sameName = (part: ImportedPart) =>
    part.displayName.trim() === name && part.percussion === oldPart.percussion
  const previous = uniqueMatches(oldParts, sameName)
  const replacements = uniqueMatches(newParts, sameName)
  if (replacements.length === 0) return { reason: 'missing' }
  if (id && replacements.length === 1 && sourceId(replacements[0]) &&
    sourceId(replacements[0]) !== id) return { reason: 'missing' }
  return previous.length === 1 && replacements.length === 1
    ? { part: replacements[0] }
    : { reason: 'ambiguous' }
}

export function reconcileReimportAssignments(
  oldScore: NormalizedScore,
  newScore: NormalizedScore,
  channels: NESChannelConfiguration,
): ReconciledAssignments {
  const issues: ReimportAssignmentIssue[] = []
  const proposed = new Map<ChannelId, { oldId: string; part: ImportedPart }>()

  for (const channel of CHANNELS) {
    const oldId = channels[channel].assignedPartId
    if (oldId === null) continue
    const oldParts = oldScore.parts.filter((part) => part.id === oldId)
    if (oldParts.length !== 1) {
      issues.push({ channel, partId: oldId, reason: oldParts.length ? 'ambiguous' : 'missing' })
      continue
    }
    const match = findReplacement(oldParts[0], oldScore.parts, newScore.parts)
    if ('reason' in match) {
      issues.push({ channel, partId: oldId, reason: match.reason })
    } else if (!isPartCompatibleWithChannel(match.part, channel)) {
      issues.push({ channel, partId: oldId, reason: 'incompatible' })
    } else {
      proposed.set(channel, { oldId, part: match.part })
    }
  }

  const assigned = new Map<ChannelId, string>()
  for (const [channel, candidate] of proposed) {
    const conflicts = [...proposed.values()].filter(({ part }) => part.id === candidate.part.id)
    if (conflicts.length > 1) {
      issues.push({ channel, partId: candidate.oldId, reason: 'ambiguous' })
    } else {
      assigned.set(channel, candidate.part.id)
    }
  }

  return {
    channels: {
      pulse1: { ...channels.pulse1, assignedPartId: assigned.get('pulse1') ?? null },
      pulse2: { ...channels.pulse2, assignedPartId: assigned.get('pulse2') ?? null },
      triangle: { ...channels.triangle, assignedPartId: assigned.get('triangle') ?? null },
      noise: { ...channels.noise, assignedPartId: assigned.get('noise') ?? null },
    },
    issues,
  }
}
