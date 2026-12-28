import { TIMEOUT_MS, validationProblems } from './addJobClient.js'
import type { Config } from './config.js'

/** The ticket status codes Job Hunter knows. */
export const STATUSES = ['NEW', 'CV_SENT', 'INTERVIEW_PROCESS', 'OFFER', 'REJECTED', 'ARCHIVED', 'LOW_MATCH'] as const
/** The work models update_job may set (the values Job Hunter accepts). */
export const WORK_MODELS = ['Remote', 'Hybrid', 'Onsite'] as const

/** One Board ticket as get_jobs returns it: exactly these seven fields. `id` is what update_job takes. */
export interface Ticket {
  id: number
  company: string | null
  title: string
  country: string | null
  city: string | null
  workModel: string | null
  status: string
}

export interface TicketPage {
  jobs: Ticket[]
  page: number
  pageSize: number
  totalJobs: number
  totalPages: number
}

export interface GetJobsInput {
  company?: string | undefined
  country?: string | undefined
  city?: string | undefined
  status?: string | undefined
  page?: number | undefined
  pageSize?: number | undefined
}

// The only fields update_job can change. undefined = not sent (kept); null (or '' for country/city) = cleared.
export interface UpdateJobInput {
  id: number
  country?: string | null | undefined
  city?: string | null | undefined
  workModel?: string | null | undefined
  status?: string | undefined
}

export const UPDATABLE_FIELDS = ['country', 'city', 'workModel', 'status'] as const
type UpdatableField = (typeof UPDATABLE_FIELDS)[number]

/** What update_job confirms: the ticket id and each field it changed, as Job Hunter stored it. */
export type UpdateConfirmation = { id: number } & Partial<Record<UpdatableField, string | null>>

export type GetJobsOutcome =
  | { kind: 'jobs'; page: TicketPage }
  | { kind: 'validation'; problems: string[] }
  | { kind: 'unsupported' } // a backend that predates the jobs endpoints
  | { kind: 'auth' }
  | { kind: 'unavailable' }
  | { kind: 'error' }

export type UpdateJobOutcome =
  | { kind: 'updated'; confirmation: UpdateConfirmation }
  | { kind: 'validation'; problems: string[] }
  | { kind: 'notFound' }
  | { kind: 'unsupported' }
  | { kind: 'auth' }
  | { kind: 'unavailable' }
  | { kind: 'error' }

export const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)
export const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

// Only the seven ticket fields are passed on; anything else in the backend answer is dropped.
function toTicket(value: unknown): Ticket | null {
  const raw = (value ?? {}) as Record<string, unknown>
  const id = number(raw.id)
  const title = text(raw.title)
  const status = text(raw.status)
  if (id === null || title === null || status === null) return null
  return {
    id,
    company: text(raw.company),
    title,
    country: text(raw.country),
    city: text(raw.city),
    workModel: text(raw.workModel),
    status,
  }
}

export async function send(config: Config, path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response | null> {
  try {
    return await fetchImpl(`${config.baseUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return null
  }
}

// The integration token owner's tickets, across every status, with optional filters and paging.
// Read-only: only query parameters, and nothing that could select a user.
export async function getJobs(config: Config, input: GetJobsInput, fetchImpl: typeof fetch = fetch): Promise<GetJobsOutcome> {
  const query = new URLSearchParams()
  for (const key of ['company', 'country', 'city', 'status'] as const) {
    // An empty string is a real filter ("field is empty"), so only undefined is left out.
    if (input[key] !== undefined) query.set(key, input[key])
  }
  if (input.page !== undefined) query.set('page', String(input.page))
  if (input.pageSize !== undefined) query.set('pageSize', String(input.pageSize))
  const queryString = query.toString()

  const response = await send(config, `/api/integrations/jobs${queryString ? `?${queryString}` : ''}`, { method: 'GET' }, fetchImpl)
  if (response === null) return { kind: 'unavailable' }
  if (response.status === 401 || response.status === 403) return { kind: 'auth' }
  const body: unknown = await response.json().catch(() => null)
  if (response.status === 400) return { kind: 'validation', problems: validationProblems(body) }
  if (response.status === 404 || response.status === 405) return { kind: 'unsupported' }
  if (response.status !== 200) return { kind: 'error' }

  const raw = (body ?? {}) as Record<string, unknown>
  // A 200 without a jobs array is a malformed answer, never "no jobs".
  if (!Array.isArray(raw.jobs)) return { kind: 'error' }
  return {
    kind: 'jobs',
    page: {
      jobs: raw.jobs.map(toTicket).filter((ticket): ticket is Ticket => ticket !== null),
      page: number(raw.page) ?? 1,
      pageSize: number(raw.pageSize) ?? raw.jobs.length,
      totalJobs: number(raw.totalJobs) ?? raw.jobs.length,
      totalPages: number(raw.totalPages) ?? 1,
    },
  }
}

// Changes only the given country, city, work model and/or status of one of the token owner's tickets by id.
// Only those four fields are ever sent; it never creates a ticket.
export async function updateJob(config: Config, input: UpdateJobInput, fetchImpl: typeof fetch = fetch): Promise<UpdateJobOutcome> {
  const changes = Object.fromEntries(
    UPDATABLE_FIELDS.filter((field) => input[field] !== undefined).map((field) => [field, input[field]]),
  )
  const response = await send(
    config,
    `/api/integrations/jobs/${encodeURIComponent(String(input.id))}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) },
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
  if (response.status !== 200) return { kind: 'error' }

  const raw = (body ?? {}) as Record<string, unknown>
  const id = number(raw.id)
  if (id === null) return { kind: 'error' }
  const confirmation: UpdateConfirmation = { id }
  for (const field of UPDATABLE_FIELDS) {
    if (field in raw) confirmation[field] = text(raw[field])
  }
  return { kind: 'updated', confirmation }
}
