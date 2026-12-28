import { validationProblems } from './addJobClient.js'
import type { Config } from './config.js'
import { number, send, text } from './jobsClient.js'

/** One interview stage: the fields of Job Hunter's own Add Stage form. Times are ISO 8601 with a UTC offset. */
export interface StageInput {
  name: string
  scheduledAt?: string | undefined
  scheduledEndAt?: string | undefined
  interviewerNames?: string | undefined
  notes?: string | undefined
  outcome?: string | undefined
}

export interface AddStagesInput {
  id: number
  stages: StageInput[]
}

export interface AddedStage {
  name: string
  scheduledAt: string | null
}

/** A requested stage that is already on the ticket; `existingScheduledAt` is the start of that existing stage. */
export interface SkippedStage extends AddedStage {
  existingScheduledAt: string | null
}

export type AddStagesOutcome =
  | { kind: 'done'; id: number; company: string | null; title: string; added: AddedStage[]; skipped: SkippedStage[] }
  | { kind: 'validation'; problems: string[] }
  | { kind: 'notFound' }
  | { kind: 'unsupported' } // a backend that predates the stages endpoint
  | { kind: 'auth' }
  | { kind: 'unavailable' }
  | { kind: 'error' }

// The backend needs seconds in a timestamp, which ISO 8601 (and a model) may leave out; the instant is unchanged.
const instant = (value: string | undefined) => (value === undefined ? undefined : new Date(value).toISOString())

// Only the six stage fields are ever sent; undefined ones are dropped by JSON.stringify.
const toBody = ({ name, scheduledAt, scheduledEndAt, interviewerNames, notes, outcome }: StageInput) => ({
  name,
  scheduledAt: instant(scheduledAt),
  scheduledEndAt: instant(scheduledEndAt),
  interviewerNames,
  notes,
  outcome,
})

function toStages(value: unknown): SkippedStage[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) => {
    const raw = (entry ?? {}) as Record<string, unknown>
    return { name: text(raw.name) ?? '', scheduledAt: text(raw.scheduledAt), existingScheduledAt: text(raw.existingScheduledAt) }
  })
}

// Adds interview stages to one of the token owner's tickets by its job id. The backend only ever adds: it skips
// stages the ticket already has and never touches existing ones or the ticket itself.
export async function addStages(config: Config, input: AddStagesInput, fetchImpl: typeof fetch = fetch): Promise<AddStagesOutcome> {
  const response = await send(
    config,
    `/api/integrations/jobs/${encodeURIComponent(String(input.id))}/stages`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stages: input.stages.map(toBody) }) },
    fetchImpl,
  )
  if (response === null) return { kind: 'unavailable' }
  if (response.status === 401 || response.status === 403) return { kind: 'auth' }
  const body: unknown = await response.json().catch(() => null)
  if (response.status === 400) return { kind: 'validation', problems: validationProblems(body) }
  if (response.status === 404) {
    // "No such job" only when the backend says so; any other 404 is a backend without this endpoint.
    return (body as { code?: unknown } | null)?.code === 'JOB_NOT_FOUND' ? { kind: 'notFound' } : { kind: 'unsupported' }
  }
  if (response.status === 405) return { kind: 'unsupported' }
  if (response.status !== 200 && response.status !== 201) return { kind: 'error' }

  const raw = (body ?? {}) as Record<string, unknown>
  const id = number(raw.id)
  const title = text(raw.title)
  const added = toStages(raw.added)
  const skipped = toStages(raw.skipped)
  if (id === null || title === null || added === null || skipped === null) return { kind: 'error' }
  return { kind: 'done', id, company: text(raw.company), title, added, skipped }
}
