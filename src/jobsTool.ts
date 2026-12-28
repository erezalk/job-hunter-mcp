import * as z from 'zod/v4'
import type { ToolResult } from './addJobTool.js'
import type { Config } from './config.js'
import {
  STATUSES,
  UPDATABLE_FIELDS,
  WORK_MODELS,
  getJobs,
  updateJob,
  type GetJobsInput,
  type GetJobsOutcome,
  type UpdateJobInput,
  type UpdateJobOutcome,
} from './jobsClient.js'

export const GET_JOBS_TOOL_NAME = 'get_jobs'
export const UPDATE_JOB_TOOL_NAME = 'update_job'

const STATUS_LIST = STATUSES.join(', ')

export const GET_JOBS_DESCRIPTION =
  "List the tickets (job positions) on the user's Job Hunter board, read-only, across every status " +
  `(${STATUS_LIST}), including hidden columns, Rejected, Archived and Low Match. ` +
  'Each ticket has exactly: id (pass it to update_job), company, title, country, city, workModel and status; nothing else ' +
  '(no descriptions, URLs, salaries, notes, scores or dates). ' +
  'Optional filters, combined with AND: company, country, city (each matches the whole value, ignoring case and extra spaces, ' +
  'not a part of it; pass an empty string to find tickets where that field is empty, e.g. country: "" for tickets without a ' +
  'country) and status. Results are ordered by id and paged: page (1-based, default 1) and pageSize (default 50, at most 100). ' +
  'The answer is JSON with jobs, page, pageSize, totalJobs and totalPages; request the next page while page < totalPages. ' +
  'The tickets always belong to the owner of the configured Job Hunter integration token; you never need or can choose a user.'

export const getJobsInputSchema = z.strictObject({
  company: z.string().optional().describe('Only tickets at this company (whole name, case-insensitive). "" = tickets without a company.'),
  country: z.string().optional().describe('Only tickets in this country (whole value, case-insensitive). "" = tickets without a country.'),
  city: z.string().optional().describe('Only tickets in this city (whole value, case-insensitive). "" = tickets without a city.'),
  status: z.enum(STATUSES).optional().describe('Only tickets with this status.'),
  page: z.number().int().min(1).optional().describe('Page number, starting at 1 (default 1).'),
  pageSize: z.number().int().min(1).max(100).optional().describe('Tickets per page (default 50, at most 100).'),
})

export const UPDATE_JOB_DESCRIPTION =
  "Change the country, city, work model and/or status of one existing ticket on the user's Job Hunter board, identified by " +
  'its id from get_jobs. These four fields are the only ones it can change; any other argument is rejected. ' +
  'Partial update: only the fields you pass change, and every other value of the ticket stays exactly as it is. ' +
  `To clear country, city or workModel pass null (an empty string also clears country and city). workModel must be one of ${WORK_MODELS.join(', ')}; ` +
  `status must be one of ${STATUS_LIST} and cannot be cleared. A status change works like moving the ticket on the board ` +
  '(it is recorded in the status history). If any value is invalid, nothing is changed. It never creates a ticket: an unknown id ' +
  "(or one that is not the token owner's) is reported as not found. Returns only the ticket id and the fields it changed, as " +
  'stored. Only change what the user asked for or clearly confirmed; never guess values. ' +
  'The ticket always belongs to the owner of the configured Job Hunter integration token; you never need or can choose a user.'

export const updateJobInputSchema = z.strictObject({
  id: z.number().int().positive().describe('The ticket id from get_jobs. Required.'),
  country: z.string().nullable().optional().describe('Country of the job, e.g. "Germany". null or "" clears it.'),
  city: z.string().nullable().optional().describe('City of the job, without the country, e.g. "Berlin". null or "" clears it.'),
  workModel: z.enum(WORK_MODELS).nullable().optional().describe(`Work model: one of ${WORK_MODELS.join(', ')}. null clears it.`),
  status: z.enum(STATUSES).optional().describe(`Ticket status: one of ${STATUS_LIST}. Cannot be cleared.`),
})

export const reply = (value: string, isError = false): ToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true } : {}),
})

export const AUTH_FAILED = 'Job Hunter authentication failed. The integration token may be missing, invalid, replaced, or revoked.'
export const UNAVAILABLE = 'Could not connect to the local Job Hunter backend. Make sure it is running.'
export const UNSUPPORTED = 'This Job Hunter backend does not support this tool yet. Update Job Hunter to the latest version.'

export function describeJobs(outcome: GetJobsOutcome): ToolResult {
  switch (outcome.kind) {
    case 'jobs':
      return reply(JSON.stringify(outcome.page, null, 2))
    case 'validation':
      return reply(
        outcome.problems.length > 0
          ? `Job Hunter rejected the request: ${outcome.problems.join('; ')}.`
          : 'Job Hunter rejected the request because some parameters are invalid.',
        true,
      )
    case 'unsupported':
      return reply(UNSUPPORTED, true)
    case 'auth':
      return reply(AUTH_FAILED, true)
    case 'unavailable':
      return reply(UNAVAILABLE, true)
    case 'error':
      return reply('Job Hunter could not list the jobs because of an unexpected backend error. Try again later.', true)
  }
}

export function describeUpdate(id: number, outcome: UpdateJobOutcome): ToolResult {
  switch (outcome.kind) {
    case 'updated': {
      const changed = UPDATABLE_FIELDS.filter((field) => field in outcome.confirmation)
      return reply(`Updated job ${outcome.confirmation.id}: ${changed.join(', ')}.\n${JSON.stringify(outcome.confirmation, null, 2)}`)
    }
    case 'validation':
      return reply(
        outcome.problems.length > 0
          ? `Job Hunter rejected the update; nothing was changed: ${outcome.problems.join('; ')}.`
          : 'Job Hunter rejected the update because some fields are invalid; nothing was changed.',
        true,
      )
    case 'notFound':
      return reply(`No job with id ${id} exists on the user's Job Hunter board. Nothing was changed or created; use get_jobs to find the id.`, true)
    case 'unsupported':
      return reply(UNSUPPORTED, true)
    case 'auth':
      return reply(AUTH_FAILED, true)
    case 'unavailable':
      return reply(UNAVAILABLE, true)
    case 'error':
      return reply('Job Hunter could not update the job because of an unexpected backend error. Try again later.', true)
  }
}

export async function runGetJobs(config: Config, input: GetJobsInput, fetchImpl: typeof fetch = fetch): Promise<ToolResult> {
  return describeJobs(await getJobs(config, input, fetchImpl))
}

export async function runUpdateJob(config: Config, input: UpdateJobInput, fetchImpl: typeof fetch = fetch): Promise<ToolResult> {
  return describeUpdate(input.id, await updateJob(config, input, fetchImpl))
}
