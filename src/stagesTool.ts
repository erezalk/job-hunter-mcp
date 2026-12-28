import * as z from 'zod/v4'
import type { ToolResult } from './addJobTool.js'
import type { Config } from './config.js'
import { AUTH_FAILED, UNAVAILABLE, UNSUPPORTED, reply } from './jobsTool.js'
import { addStages, type AddStagesInput, type AddStagesOutcome } from './stagesClient.js'

export const ADD_INTERVIEW_STAGE_TOOL_NAME = 'add_interview_stage'

export const ADD_INTERVIEW_STAGE_DESCRIPTION =
  "Add one or more interview stages (e.g. a recruiter call or technical interview) to one existing ticket on the user's " +
  'Job Hunter board, identified by its id from get_jobs. First call get_jobs with the company (and status, if the user gave one) ' +
  'and pick the ticket whose title matches the position; if none or more than one could be meant, ask the user instead of guessing. ' +
  'It only ever adds: existing stages, the ticket status and every other ticket value stay exactly as they are. ' +
  'A stage already on the ticket is skipped and reported, not added again: same name (ignoring case and spaces) and same start ' +
  'minute, or same name where either one has no start time. The same name at another time is added as a separate round; for ' +
  'another round without a time, use a distinct name such as "Technical Interview 2". Existing stages can only be edited by the ' +
  'user in Job Hunter. If any stage is invalid, none is added. Only pass details the user or a source actually gave; omit the rest. ' +
  'The ticket always belongs to the owner of the configured Job Hunter integration token; you never need or can choose a user.'

// zod insists on seconds next to an offset, but "2027-01-12T10:00+01:00" is valid ISO 8601 and just as exact.
const isDateTime = (value: string) =>
  z.iso.datetime({ offset: true }).safeParse(value.replace(/(T\d{2}:\d{2})(?=Z|[+-])/, '$1:00')).success

// Checked with a refinement so the published schema stays short (zod's own date-time format publishes a very long pattern).
const dateTime = (description: string) =>
  z
    .string()
    .refine(isDateTime, {
      message: 'must be an ISO 8601 date and time with a UTC offset, e.g. 2027-01-12T10:00:00+01:00',
    })
    .optional()
    .describe(description)

export const addInterviewStageInputSchema = z.strictObject({
  id: z.number().int().positive().describe('The ticket id from get_jobs. Required.'),
  stages: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(255).describe('Stage name, e.g. "Technical Interview". Required.'),
        scheduledAt: dateTime(
          'Start as ISO 8601 with a UTC offset for that date in the time zone of the interview, e.g. "2027-01-12T10:00:00+01:00". ' +
            'Omit if the date or time is unknown; never guess it.',
        ),
        scheduledEndAt: dateTime('Optional end, same format; needs scheduledAt and must be after it.'),
        interviewerNames: z.string().max(500).optional().describe('Interviewers, e.g. "Alice, Bob".'),
        notes: z.string().optional().describe('Free-text notes, e.g. topics, meeting link or preparation.'),
        outcome: z.string().max(255).optional().describe('Result, e.g. "Passed" or "Waiting for feedback".'),
      }),
    )
    .min(1)
    .max(20)
    .describe('The stages to add, 1 to 20.'),
})

const when = (scheduledAt: string | null) => scheduledAt ?? 'not scheduled'

export function describeStages(id: number, outcome: AddStagesOutcome): ToolResult {
  switch (outcome.kind) {
    case 'done': {
      const { added, skipped } = outcome
      const ticket = `${outcome.title}${outcome.company ? ` - ${outcome.company}` : ''} (id ${outcome.id})`
      const lines = [
        added.length > 0
          ? `Added ${added.length} stage${added.length === 1 ? '' : 's'} to ${ticket}: ` +
            `${added.map((stage) => `${stage.name} (${when(stage.scheduledAt)})`).join('; ')}.`
          : `No stage was added to ${ticket}.`,
      ]
      if (skipped.length > 0) {
        lines.push(
          'Skipped, already on the ticket and left unchanged: ' +
            `${skipped.map((stage) => `${stage.name} (existing: ${when(stage.existingScheduledAt)})`).join('; ')}.`,
        )
      }
      return reply(lines.join('\n'))
    }
    case 'validation':
      return reply(
        outcome.problems.length > 0
          ? `Job Hunter rejected the stages; none was added: ${outcome.problems.join('; ')}.`
          : 'Job Hunter rejected the stages because some fields are invalid; none was added.',
        true,
      )
    case 'notFound':
      return reply(`No job with id ${id} exists on the user's Job Hunter board. No stage was added; use get_jobs to find the id.`, true)
    case 'unsupported':
      return reply(UNSUPPORTED, true)
    case 'auth':
      return reply(AUTH_FAILED, true)
    case 'unavailable':
      return reply(UNAVAILABLE, true)
    case 'error':
      return reply(
        'Job Hunter could not confirm the stages because of an unexpected backend error. ' +
          'Trying again is safe: stages already on the ticket are not added twice.',
        true,
      )
  }
}

export async function runAddInterviewStage(config: Config, input: AddStagesInput, fetchImpl: typeof fetch = fetch): Promise<ToolResult> {
  return describeStages(input.id, await addStages(config, input, fetchImpl))
}
