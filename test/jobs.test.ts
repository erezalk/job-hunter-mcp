import { describe, expect, it, vi } from 'vitest'
import { getJobs, updateJob } from '../src/jobsClient.js'
import { runGetJobs, runUpdateJob } from '../src/jobsTool.js'

const config = { baseUrl: 'http://localhost:8080', token: 'jh_SECRET_TOKEN_VALUE' }

function respond(status: number, body: unknown) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

const text = (result: Awaited<ReturnType<typeof runGetJobs>>) => result.content.map((c) => c.text).join('\n')

const TICKET = {
  id: 42,
  company: 'Acme',
  title: 'Backend Engineer',
  country: 'Germany',
  city: 'Berlin',
  workModel: 'Hybrid',
  status: 'NEW',
}
const PAGE = { jobs: [TICKET], page: 1, pageSize: 50, totalJobs: 1, totalPages: 1 }

describe('get_jobs request', () => {
  it('GETs the integration endpoint with the Bearer token, no body and no filters by default', async () => {
    const fetchMock = respond(200, PAGE)
    await getJobs(config, {}, fetchMock)

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://localhost:8080/api/integrations/jobs')
    expect(init?.method).toBe('GET')
    expect(init?.body).toBeUndefined()
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer jh_SECRET_TOKEN_VALUE')
  })

  it('sends only the supported filters and paging values, encoded, including an empty filter', async () => {
    const fetchMock = respond(200, PAGE)
    await getJobs(
      config,
      {
        company: 'Acme & Co', country: '', city: 'Tel Aviv', status: 'NEW', page: 2, pageSize: 10,
        ...({ includeDescription: true, userId: 7 } as object),
      },
      fetchMock,
    )
    const url = new URL(String(fetchMock.mock.calls[0]![0]))
    expect(url.pathname).toBe('/api/integrations/jobs')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      company: 'Acme & Co', country: '', city: 'Tel Aviv', status: 'NEW', page: '2', pageSize: '10',
    })
  })
})

describe('get_jobs results', () => {
  it('returns the page as JSON with exactly the seven ticket fields, whatever else the backend sends', async () => {
    const noisy = { ...TICKET, description: 'long text', url: 'https://x', salaryMin: 1, notes: 'secret', userId: 7, fitScore: 90 }
    const result = await runGetJobs(config, {}, respond(200, { ...PAGE, jobs: [noisy] }))
    expect(result.isError).toBeFalsy()
    const parsed = JSON.parse(text(result))
    expect(parsed).toEqual(PAGE)
    expect(Object.keys(parsed.jobs[0])).toEqual(['id', 'company', 'title', 'country', 'city', 'workModel', 'status'])
    for (const leaked of ['description', 'long text', 'secret', 'userId', 'fitScore', 'salaryMin']) {
      expect(text(result)).not.toContain(leaked)
    }
  })

  it('reports validation problems, auth failures, an old backend, an unreachable backend and malformed answers as errors', async () => {
    const invalid = await runGetJobs(config, { status: 'NEW' }, respond(400, {
      message: 'Validation failed', fieldErrors: [{ field: 'pageSize', message: 'must be between 1 and 100' }],
    }))
    expect(invalid.isError).toBe(true)
    expect(text(invalid)).toBe('Job Hunter rejected the request: pageSize: must be between 1 and 100.')

    expect(text(await runGetJobs(config, {}, respond(401, {})))).toContain('authentication failed')
    expect(text(await runGetJobs(config, {}, respond(405, {})))).toContain('does not support this tool yet')
    expect(text(await runGetJobs(config, {}, vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')))))
      .toContain('Could not connect')
    const malformed = await runGetJobs(config, {}, respond(200, { companies: [] }))
    expect(malformed.isError).toBe(true)
    expect(text(malformed)).toContain('unexpected backend error')
  })
})

describe('update_job request', () => {
  it('PATCHes only the provided allowed fields to the job id, keeps null for clearing, and never sends anything else', async () => {
    const fetchMock = respond(200, { id: 42, country: 'Germany', city: null })
    await updateJob(
      config,
      {
        id: 42,
        country: 'Germany',
        city: null,
        workModel: undefined,
        ...({ title: 'Hijack', description: 'x', location: 'Berlin', userId: 7, notes: 'n' } as object),
      },
      fetchMock,
    )

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://localhost:8080/api/integrations/jobs/42')
    expect(init?.method).toBe('PATCH')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer jh_SECRET_TOKEN_VALUE')
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(init?.body as string)).toEqual({ country: 'Germany', city: null })
  })

  it('sends each allowed field on its own', async () => {
    for (const change of [{ country: 'Spain' }, { city: '' }, { workModel: 'Onsite' }, { workModel: null }, { status: 'OFFER' }]) {
      const fetchMock = respond(200, { id: 1, ...change })
      await updateJob(config, { id: 1, ...change }, fetchMock)
      expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual(change)
    }
  })
})

describe('update_job results', () => {
  const run = (status: number, body: unknown) => runUpdateJob(config, { id: 42, country: 'Germany' }, respond(status, body))

  it('returns only the id and the changed fields, as the backend stored them', async () => {
    const result = await run(200, { id: 42, country: 'Germany', workModel: 'Onsite', status: 'CV_SENT', city: null, title: 'extra' })
    expect(result.isError).toBeFalsy()
    const [headline, ...json] = text(result).split('\n')
    expect(headline).toBe('Updated job 42: country, city, workModel, status.')
    expect(JSON.parse(json.join('\n'))).toEqual({ id: 42, country: 'Germany', city: null, workModel: 'Onsite', status: 'CV_SENT' })
    expect(text(result)).not.toContain('extra')
  })

  it('says clearly that an unknown id changed and created nothing', async () => {
    const result = await run(404, { status: 404, code: 'JOB_NOT_FOUND', message: 'Job with id 42 not found' })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe(
      "No job with id 42 exists on the user's Job Hunter board. Nothing was changed or created; use get_jobs to find the id.",
    )
  })

  it('tells a backend without the endpoint apart from a missing job', async () => {
    expect(text(await run(404, { status: 404, message: 'No static resource' }))).toContain('does not support this tool yet')
  })

  it('reports field problems and an empty update, saying nothing was changed', async () => {
    expect(text(await run(400, { message: 'Validation failed', fieldErrors: [{ field: 'title', message: 'is not an editable field' }] })))
      .toBe('Job Hunter rejected the update; nothing was changed: title: is not an editable field.')
    expect(text(await run(400, { message: 'Provide at least one of country, city, workModel and status to change', fieldErrors: [] })))
      .toBe('Job Hunter rejected the update; nothing was changed: Provide at least one of country, city, workModel and status to change.')
  })

  it('reports auth, connection and unexpected errors without leaking the token or raw bodies', async () => {
    expect(text(await run(401, {}))).toContain('authentication failed')
    const failed = await run(500, { trace: 'stack with jh_SECRET_TOKEN_VALUE' })
    expect(text(failed)).toBe('Job Hunter could not update the job because of an unexpected backend error. Try again later.')
    expect(text(failed)).not.toContain('jh_SECRET')
    expect(text(await run(200, { country: 'no id' }))).toContain('unexpected backend error')
    const offline = await runUpdateJob(config, { id: 1, city: 'X' }, vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')))
    expect(text(offline)).toContain('Could not connect')
  })
})
