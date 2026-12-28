import { describe, expect, it, vi } from 'vitest'
import { addStages, type AddStagesInput } from '../src/stagesClient.js'
import { runAddInterviewStage } from '../src/stagesTool.js'

const config = { baseUrl: 'http://localhost:8080', token: 'jh_SECRET_TOKEN_VALUE' }
const INPUT: AddStagesInput = { id: 42, stages: [{ name: 'Technical Interview' }] }
const DONE = { id: 42, company: 'Acme', title: 'Backend Engineer', added: [], skipped: [] }

function respond(status: number, body: unknown) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  )
}

const text = (result: Awaited<ReturnType<typeof runAddInterviewStage>>) => result.content.map((c) => c.text).join('\n')
const run = (status: number, body: unknown) => runAddInterviewStage(config, INPUT, respond(status, body))

describe('add_interview_stage request', () => {
  it('POSTs only the stage fields to the ticket, with the Bearer token and times as exact instants', async () => {
    const fetchMock = respond(201, DONE)
    await addStages(
      config,
      {
        id: 42,
        stages: [
          {
            name: 'Technical Interview', scheduledAt: '2027-01-12T10:00+01:00', scheduledEndAt: '2027-01-12T11:30:00+01:00',
            interviewerNames: 'Dana', notes: 'Line 1\nLine 2', outcome: 'Passed',
            ...({ id: 9, status: 'OFFER', userId: 7 } as object),
          },
          { name: 'Final Round' },
        ],
        ...({ status: 'OFFER' } as object),
      },
      fetchMock,
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://localhost:8080/api/integrations/jobs/42/stages')
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer jh_SECRET_TOKEN_VALUE')
    expect(JSON.parse(init?.body as string)).toEqual({
      stages: [
        {
          name: 'Technical Interview', scheduledAt: '2027-01-12T09:00:00.000Z', scheduledEndAt: '2027-01-12T10:30:00.000Z',
          interviewerNames: 'Dana', notes: 'Line 1\nLine 2', outcome: 'Passed',
        },
        { name: 'Final Round' },
      ],
    })
  })
})

describe('add_interview_stage results', () => {
  it('names the ticket and the added stages, and nothing else the backend may send', async () => {
    const result = await run(201, {
      ...DONE,
      description: 'long text',
      added: [
        { name: 'Recruiter Call', scheduledAt: '2027-01-05T09:00:00Z', notes: 'private' },
        { name: 'Technical Interview', scheduledAt: null },
      ],
    })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toBe(
      'Added 2 stages to Backend Engineer - Acme (id 42): Recruiter Call (2027-01-05T09:00:00Z); Technical Interview (not scheduled).',
    )
  })

  it('reports skipped duplicates next to added stages, with the existing start', async () => {
    const result = await run(201, {
      ...DONE,
      company: null,
      added: [{ name: 'Final Round', scheduledAt: null }],
      skipped: [{ name: 'HR Call', scheduledAt: '2027-01-12T09:00:00Z', existingScheduledAt: null }],
    })
    expect(text(result)).toBe(
      'Added 1 stage to Backend Engineer (id 42): Final Round (not scheduled).\n' +
        'Skipped, already on the ticket and left unchanged: HR Call (existing: not scheduled).',
    )
  })

  it('says clearly, without an error, when every stage was already there', async () => {
    const result = await run(200, {
      ...DONE,
      skipped: [{ name: 'HR Call', scheduledAt: null, existingScheduledAt: '2027-01-12T09:00:00Z' }],
    })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toBe(
      'No stage was added to Backend Engineer - Acme (id 42).\n' +
        'Skipped, already on the ticket and left unchanged: HR Call (existing: 2027-01-12T09:00:00Z).',
    )
  })

  it('reports validation problems by stage, saying none was added', async () => {
    const result = await run(400, {
      message: 'Validation failed', fieldErrors: [{ field: 'stages[1].scheduledEndAt', message: 'must be after the start time' }],
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('Job Hunter rejected the stages; none was added: stages[1].scheduledEndAt: must be after the start time.')
  })

  it('tells a missing ticket apart from a backend without the endpoint', async () => {
    const missing = await run(404, { status: 404, code: 'JOB_NOT_FOUND', message: 'Job with id 42 not found' })
    expect(missing.isError).toBe(true)
    expect(text(missing)).toBe(
      "No job with id 42 exists on the user's Job Hunter board. No stage was added; use get_jobs to find the id.",
    )
    for (const status of [404, 405]) {
      expect(text(await run(status, { message: 'No static resource' }))).toContain('does not support this tool yet')
    }
  })

  it('reports auth, connection and unexpected errors without leaking the token or raw bodies', async () => {
    expect(text(await run(401, {}))).toContain('authentication failed')
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed jh_SECRET_TOKEN_VALUE'))
    expect(text(await runAddInterviewStage(config, INPUT, offline))).toBe(
      'Could not connect to the local Job Hunter backend. Make sure it is running.',
    )
    for (const [status, body] of [[500, { trace: 'jh_SECRET_TOKEN_VALUE' }], [200, {}], [201, { ...DONE, added: 'x' }]] as const) {
      const failed = await run(status, body)
      expect(failed.isError).toBe(true)
      expect(text(failed)).toContain('unexpected backend error')
      expect(text(failed)).not.toContain('jh_SECRET')
    }
  })
})
