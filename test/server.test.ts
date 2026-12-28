import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, vi } from 'vitest'
import { createServer } from '../src/server.js'

const config = { baseUrl: 'http://localhost:8080', token: 'jh_SECRET_TOKEN_VALUE' }

async function connect(fetchImpl: typeof fetch = fetch) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await createServer(config, fetchImpl).connect(serverTransport)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientTransport)
  return client
}

describe('MCP server', () => {
  it('exposes exactly eight tools: add_job, update_job, add_interview_stage and the read-only get_companies, get_excluded_companies, get_cv, get_search_prompt and get_jobs', async () => {
    const { tools } = await (await connect()).listTools()
    expect(tools.map((t) => t.name)).toEqual([
      'add_job', 'get_companies', 'get_excluded_companies', 'get_cv', 'get_search_prompt', 'get_jobs', 'update_job',
      'add_interview_stage',
    ])
  })

  it('registers add_interview_stage as an add-only tool with id and the stage fields, rejecting anything else before any request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = await connect(fetchMock)
    const tool = (await client.listTools()).tools.find((t) => t.name === 'add_interview_stage')!
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true })
    const schema = tool.inputSchema as unknown as {
      properties: { stages: { items: { properties: Record<string, unknown>; required: string[]; additionalProperties: unknown } } }
      required: string[]
      additionalProperties: unknown
    }
    expect(Object.keys(schema.properties)).toEqual(['id', 'stages'])
    expect(schema.required).toEqual(['id', 'stages'])
    expect(schema.additionalProperties).toBe(false)
    const stage = schema.properties.stages.items
    expect(Object.keys(stage.properties)).toEqual(['name', 'scheduledAt', 'scheduledEndAt', 'interviewerNames', 'notes', 'outcome'])
    expect(stage.required).toEqual(['name'])
    expect(stage.additionalProperties).toBe(false)
    expect(tool.description).toMatch(/First call get_jobs with the company/)
    expect(tool.description).toMatch(/existing stages, the ticket status and every other ticket value stay exactly as they are/)

    const ok = { name: 'Technical Interview' }
    const rejected = [
      { stages: [ok] }, { id: 0, stages: [ok] }, { id: 1 }, { id: 1, stages: [] }, { id: 1, stages: Array(21).fill(ok) },
      { id: 1, stages: [ok], status: 'OFFER' }, { id: 1, stages: [{ ...ok, status: 'OFFER' }] }, { id: 1, stages: [{ ...ok, id: 3 }] },
      { id: 1, stages: [{}] }, { id: 1, stages: [{ name: '  ' }] },
      // Without an offset, not a real date, or not a date at all.
      { id: 1, stages: [{ ...ok, scheduledAt: '2027-01-12T10:00:00' }] },
      { id: 1, stages: [{ ...ok, scheduledAt: '2027-01-12T10:00' }] },
      { id: 1, stages: [{ ...ok, scheduledAt: '2027-02-30T10:00:00Z' }] },
      { id: 1, stages: [{ ...ok, scheduledAt: '2027-01-12T25:00Z' }] },
      { id: 1, stages: [{ ...ok, scheduledAt: 'next Tuesday' }] },
      { id: 1, stages: [{ ...ok, scheduledAt: '2027-01-12' }] },
    ]
    for (const args of rejected) {
      const result = await client.callTool({ name: 'add_interview_stage', arguments: args })
      expect(result.isError, JSON.stringify(args)).toBe(true)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('finds a ticket with get_jobs and adds a stage to it through the tools, with no other request', async () => {
    const ticket = { id: 7, company: 'Acme', title: 'Dev', country: null, city: null, workModel: null, status: 'INTERVIEW_PROCESS' }
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => init?.method === 'POST'
      ? new Response(JSON.stringify({
        id: 7, company: 'Acme', title: 'Dev', added: [{ name: 'Onsite', scheduledAt: '2027-01-12T09:00:00Z' }], skipped: [],
      }), { status: 201 })
      : new Response(JSON.stringify({ jobs: [ticket], page: 1, pageSize: 50, totalJobs: 1, totalPages: 1 }), { status: 200 }))
    const client = await connect(fetchMock)

    const listed = await client.callTool({ name: 'get_jobs', arguments: { company: 'Acme', status: 'INTERVIEW_PROCESS' } })
    const id = JSON.parse((listed.content as { text: string }[])[0]!.text).jobs[0].id
    const result = await client.callTool({
      name: 'add_interview_stage', arguments: { id, stages: [{ name: ' Onsite ', scheduledAt: '2027-01-12T10:00+01:00' }] },
    })

    expect(result.isError).toBeFalsy()
    expect(result.content).toEqual([{ type: 'text', text: 'Added 1 stage to Dev - Acme (id 7): Onsite (2027-01-12T09:00:00Z).' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![0]).toBe('http://localhost:8080/api/integrations/jobs/7/stages')
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).toEqual({
      stages: [{ name: 'Onsite', scheduledAt: '2027-01-12T09:00:00.000Z' }],
    })
  })

  it('registers get_jobs as read-only with optional filters and paging only, and rejects any other argument', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = await connect(fetchMock)
    const tool = (await client.listTools()).tools.find((t) => t.name === 'get_jobs')!
    expect(tool.annotations?.readOnlyHint).toBe(true)
    const schema = tool.inputSchema as { properties: Record<string, unknown>; required?: string[]; additionalProperties?: unknown }
    expect(Object.keys(schema.properties)).toEqual(['company', 'country', 'city', 'status', 'page', 'pageSize'])
    expect(schema.required ?? []).toEqual([])
    expect(schema.additionalProperties).toBe(false)
    expect(JSON.stringify(schema.properties.status)).toContain('LOW_MATCH')
    expect(tool.description).toMatch(/pass an empty string to find tickets where that field is empty/)
    expect(tool.description).toMatch(/Each ticket has exactly: id \(pass it to update_job\), company, title, country, city, workModel and status/)

    for (const args of [{ includeDescription: true }, { userId: 7 }, { status: 'APPLIED' }, { pageSize: 101 }]) {
      const result = await client.callTool({ name: 'get_jobs', arguments: args })
      expect(result.isError).toBe(true)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('registers update_job with id and exactly country, city, workModel and status, rejecting anything else before any request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = await connect(fetchMock)
    const tool = (await client.listTools()).tools.find((t) => t.name === 'update_job')!
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true })
    const schema = tool.inputSchema as {
      properties: Record<string, Record<string, unknown>>
      required?: string[]
      additionalProperties?: unknown
    }
    expect(Object.keys(schema.properties)).toEqual(['id', 'country', 'city', 'workModel', 'status'])
    expect(schema.required).toEqual(['id'])
    expect(schema.additionalProperties).toBe(false)
    // country, city and workModel can be cleared with null; status cannot.
    expect(JSON.stringify(schema.properties.country)).toContain('null')
    expect(JSON.stringify(schema.properties.workModel)).toContain('null')
    expect(JSON.stringify(schema.properties.workModel)).toContain('Onsite')
    expect(JSON.stringify(schema.properties.status)).not.toContain('null')
    expect(tool.description).toMatch(/only the fields you pass change/)
    expect(tool.description).toMatch(/never creates a ticket/)

    const rejected = [
      { country: 'X' }, { id: 0, country: 'X' }, { id: 'abc', country: 'X' }, { id: 1.5, country: 'X' },
      { id: 1, title: 'X' }, { id: 1, companyName: 'X' }, { id: 1, description: 'X' }, { id: 1, url: 'https://x' },
      { id: 1, salaryMin: 1 }, { id: 1, source: 'X' }, { id: 1, location: 'Berlin' }, { id: 1, notes: 'X' },
      { id: 1, country: 'Spain', title: 'X' }, { id: 1, workModel: 'On-site' }, { id: 1, status: 'APPLIED' }, { id: 1, status: null },
    ]
    for (const args of rejected) {
      const result = await client.callTool({ name: 'update_job', arguments: args })
      expect(result.isError, JSON.stringify(args)).toBe(true)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lists jobs and updates one through the tools, sending only the given fields and returning the lightweight confirmation', async () => {
    const ticket = { id: 7, company: 'Acme', title: 'Dev', country: 'Germany', city: 'Berlin', workModel: null, status: 'NEW' }
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => new Response(JSON.stringify(
      init?.method === 'PATCH'
        ? { id: 7, country: 'Germany', city: null, status: 'OFFER' }
        : { jobs: [ticket], page: 1, pageSize: 50, totalJobs: 1, totalPages: 1 },
    ), { status: 200 }))
    const client = await connect(fetchMock)

    const listed = await client.callTool({ name: 'get_jobs', arguments: { country: '' } })
    expect(listed.isError).toBeFalsy()
    expect(JSON.parse((listed.content as { text: string }[])[0]!.text).jobs).toEqual([ticket])
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/jobs?country=')

    const updated = await client.callTool({ name: 'update_job', arguments: { id: 7, country: 'Germany', city: null, status: 'OFFER' } })
    expect(updated.isError).toBeFalsy()
    expect((updated.content as { text: string }[])[0]!.text).toBe(
      'Updated job 7: country, city, status.\n' + JSON.stringify({ id: 7, country: 'Germany', city: null, status: 'OFFER' }, null, 2),
    )
    expect(fetchMock.mock.calls[1]![0]).toBe('http://localhost:8080/api/integrations/jobs/7')
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).toEqual({ country: 'Germany', city: null, status: 'OFFER' })
  })

  it('reports the server version', async () => {
    expect((await connect()).getServerVersion()).toEqual({ name: 'job-hunter', version: '1.8.0' })
  })

  it('tells the client get_search_prompt only retrieves the saved instructions', async () => {
    const instructions = (await connect()).getInstructions()
    expect(instructions).toMatch(/call get_search_prompt and follow the instructions it returns/)
    expect(instructions).toMatch(/get_search_prompt only retrieves the instructions and never acts on its own/)
  })

  it('registers get_search_prompt as a read-only tool that takes no arguments', async () => {
    const { tools } = await (await connect()).listTools()
    const tool = tools.find((t) => t.name === 'get_search_prompt')!

    expect(tool.annotations?.readOnlyHint).toBe(true)
    expect(tool.description).toMatch(/saved Job Hunter search instructions/)
    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] }
    expect(Object.keys(schema.properties ?? {})).toEqual([])
    expect(schema.required ?? []).toEqual([])
  })

  it('returns the saved prompt verbatim through a normal get_search_prompt call, re-fetched on every call', async () => {
    let prompt = '# Search\n\n1. Java roles in Berlin\n2. Skip agencies'
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ prompt, updatedAt: null }), { status: 200 }))
    const client = await connect(fetchMock)

    const first = await client.callTool({ name: 'get_search_prompt', arguments: {} })
    expect(first.isError).toBeFalsy()
    expect(first.content).toEqual([{ type: 'text', text: '# Search\n\n1. Java roles in Berlin\n2. Skip agencies' }])
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/search-prompt')

    prompt = 'Updated in the UI'
    const second = await client.callTool({ name: 'get_search_prompt', arguments: {} })
    expect(second.content).toEqual([{ type: 'text', text: 'Updated in the UI' }])
    // Retrieving the prompt never calls anything else (no search, no add_job).
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual([
      'http://localhost:8080/api/integrations/search-prompt',
      'http://localhost:8080/api/integrations/search-prompt',
    ])
  })

  it('reports a missing prompt, authentication and backend failures from get_search_prompt as tool errors', async () => {
    const cases: [Response, string][] = [
      [new Response(JSON.stringify({ code: 'SEARCH_PROMPT_NOT_FOUND' }), { status: 404 }), 'No search prompt has been configured'],
      [new Response('{}', { status: 401 }), 'Job Hunter authentication failed'],
      [new Response('boom', { status: 500 }), 'could not retrieve the search prompt'],
    ]
    for (const [response, message] of cases) {
      const client = await connect(vi.fn<typeof fetch>().mockResolvedValue(response))
      const result = await client.callTool({ name: 'get_search_prompt', arguments: {} })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain(message)
    }
  })

  it('tells the client to use get_cv as the source for fit evaluation', async () => {
    expect((await connect()).getInstructions()).toMatch(/call get_cv and use its extracted CV text as the primary source/)
  })

  it('registers get_cv as a read-only tool that takes no arguments', async () => {
    const { tools } = await (await connect()).listTools()
    const tool = tools.find((t) => t.name === 'get_cv')!

    expect(tool.annotations?.readOnlyHint).toBe(true)
    expect(tool.description).toMatch(/primary source of the user's professional background/)
    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] }
    expect(Object.keys(schema.properties ?? {})).toEqual([])
    expect(schema.required ?? []).toEqual([])
  })

  it('returns the CV header and full extracted text through a normal get_cv tool call', async () => {
    const cv = {
      fileName: 'Jane_Example_CV.pdf', contentType: 'application/pdf', fileSizeBytes: 1234, uploadedAt: '2026-11-23T10:00:00Z',
      extractionStatus: 'SUCCESS', extractionWarning: null, extractedText: 'Jane Example\nSenior Backend Engineer\nJava, Spring',
    }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(cv), { status: 200 }))
    const client = await connect(fetchMock)
    const result = await client.callTool({ name: 'get_cv', arguments: {} })

    expect(result.isError).toBeFalsy()
    const content = result.content as { type: string; text: string }[]
    expect(content).toHaveLength(1)
    expect(content[0]!.type).toBe('text')
    expect(content[0]!.text).toMatch(/^CV filename: Jane_Example_CV\.pdf\nContent type: application\/pdf\n/)
    expect(content[0]!.text).toMatch(/\n\nExtracted CV text:\n\nJane Example\nSenior Backend Engineer\nJava, Spring$/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/cv')
  })

  it('reports missing CVs, authentication and backend failures from get_cv as tool errors', async () => {
    const cases: [Response, string][] = [
      [new Response(JSON.stringify({ code: 'CV_NOT_FOUND' }), { status: 404 }), 'No CV has been uploaded'],
      [new Response('{}', { status: 401 }), 'Job Hunter authentication failed'],
      [new Response('boom', { status: 500 }), 'could not retrieve the CV'],
    ]
    for (const [response, message] of cases) {
      const client = await connect(vi.fn<typeof fetch>().mockResolvedValue(response))
      const result = await client.callTool({ name: 'get_cv', arguments: {} })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain(message)
    }
  })

  it('lists the original CV PDF as an MCP resource and serves its exact bytes via resources/read', async () => {
    const pdf = new Uint8Array([...Buffer.from('%PDF-1.4\n'), 0, 1, 2, 253, 254, 255, ...Buffer.from('%%EOF')])
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(pdf, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename*=UTF-8''Jane_Example_CV.pdf" },
      }),
    )
    const client = await connect(fetchMock)

    const { resources } = await client.listResources()
    expect(resources).toEqual([
      expect.objectContaining({ uri: 'jobhunter://cv/current.pdf', name: 'cv', mimeType: 'application/pdf' }),
    ])
    expect(fetchMock).not.toHaveBeenCalled() // listing never touches the backend

    const read = await client.readResource({ uri: 'jobhunter://cv/current.pdf' })
    const contents = read.contents[0] as { uri: string; mimeType: string; blob: string; _meta: Record<string, unknown> }
    expect(contents.uri).toBe('jobhunter://cv/current.pdf')
    expect(contents.mimeType).toBe('application/pdf')
    expect(contents._meta['dev.erezalkalay.jobhunter/fileName']).toBe('Jane_Example_CV.pdf')
    expect(new Uint8Array(Buffer.from(contents.blob, 'base64'))).toEqual(pdf)
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/cv/file')
  })

  it('answers resources/read with an error when there is no CV or the token is rejected', async () => {
    const missing = await connect(vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ code: 'CV_NOT_FOUND' }), { status: 404 })))
    await expect(missing.readResource({ uri: 'jobhunter://cv/current.pdf' })).rejects.toThrow(/No CV has been uploaded/)

    const unauthorized = await connect(vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 401 })))
    await expect(unauthorized.readResource({ uri: 'jobhunter://cv/current.pdf' })).rejects.toThrow(/authentication failed/)
  })

  it('tells the client to call both read-only tools before searching for jobs', async () => {
    const instructions = (await connect()).getInstructions()
    expect(instructions).toMatch(/always call get_companies .* and get_excluded_companies/)
    expect(instructions).toMatch(/add_job is never blocked for an excluded company/)
  })

  it('registers get_excluded_companies as a read-only tool that takes no arguments', async () => {
    const { tools } = await (await connect()).listTools()
    const tool = tools.find((t) => t.name === 'get_excluded_companies')!

    expect(tool.annotations?.readOnlyHint).toBe(true)
    expect(tool.description).toMatch(/skipped entirely during job searches/)
    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] }
    expect(Object.keys(schema.properties ?? {})).toEqual([])
    expect(schema.required ?? []).toEqual([])
  })

  it('offers no tool that edits the exclusion list', async () => {
    const { tools } = await (await connect()).listTools()
    const writeTools = tools.filter((t) => /exclu/i.test(t.name) && t.name !== 'get_excluded_companies')
    expect(writeTools).toEqual([])
  })

  it('calls the excluded-companies endpoint through get_excluded_companies and returns the names', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(['PPRO', 'Flix', 'Example Company']), { status: 200 }))
    const client = await connect(fetchMock)
    const result = await client.callTool({ name: 'get_excluded_companies', arguments: {} })

    expect(result.isError).toBeFalsy()
    expect(result.content).toEqual([{ type: 'text', text: '["PPRO","Flix","Example Company"]' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/excluded-companies')
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('GET')
  })

  it('reports authentication and backend failures from get_excluded_companies as tool errors', async () => {
    const unauthorized = await connect(vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 401 })))
    const auth = await unauthorized.callTool({ name: 'get_excluded_companies', arguments: {} })
    expect(auth.isError).toBe(true)
    expect(JSON.stringify(auth.content)).toContain('Job Hunter authentication failed')

    const failing = await connect(vi.fn<typeof fetch>().mockResolvedValue(new Response('boom', { status: 500 })))
    const error = await failing.callTool({ name: 'get_excluded_companies', arguments: {} })
    expect(error.isError).toBe(true)
    expect(JSON.stringify(error.content)).toContain('could not list the excluded companies')
  })

  it('does not block add_job for an excluded company', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/excluded-companies')
        ? new Response(JSON.stringify(['Flix']), { status: 200 })
        : new Response(JSON.stringify({ created: true, title: 'Dev', companyName: 'Flix', statusLabel: 'New' }), { status: 201 }),
    )
    const client = await connect(fetchMock)
    await client.callTool({ name: 'get_excluded_companies', arguments: {} })
    const result = await client.callTool({ name: 'add_job', arguments: { title: 'Dev', companyName: 'Flix' } })

    expect(result.content).toEqual([{ type: 'text', text: 'Added: Dev - Flix. Status: New.' }])
    expect(fetchMock.mock.calls[1]![0]).toBe('http://localhost:8080/api/integrations/jobs')
  })

  it('registers get_companies as a read-only tool that takes no arguments', async () => {
    const { tools } = await (await connect()).listTools()
    const tool = tools.find((t) => t.name === 'get_companies')!

    expect(tool.annotations?.readOnlyHint).toBe(true)
    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] }
    expect(Object.keys(schema.properties ?? {})).toEqual([])
    expect(schema.required ?? []).toEqual([])
  })

  it('calls the companies endpoint through get_companies and returns each company with its positions', async () => {
    const companies = [
      { company: 'Acme', positions: ['Backend Engineer', 'Platform Engineer'] },
      { company: 'Beta', positions: ['Java Developer'] },
    ]
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(companies), { status: 200 }))
    const client = await connect(fetchMock)
    const result = await client.callTool({ name: 'get_companies', arguments: {} })

    expect(result.isError).toBeFalsy()
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(companies, null, 2) }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/api/integrations/companies')
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('GET')
  })

  it('reports authentication failures from get_companies as a tool error', async () => {
    const client = await connect(vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 401 })))
    const result = await client.callTool({ name: 'get_companies', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('Job Hunter authentication failed')
  })

  it('keeps add_job with the Add Job fields and no owner field', async () => {
    const { tools } = await (await connect()).listTools()
    const addJobTool = tools.find((t) => t.name === 'add_job')!

    const schema = addJobTool.inputSchema as { properties: Record<string, unknown>; required?: string[] }
    expect(Object.keys(schema.properties).sort()).toEqual(
      [
        'city', 'companyName', 'concerns', 'country', 'currency', 'description', 'evaluationModel', 'fitScore',
        'matchingSkills', 'missingSkills', 'salaryMax', 'salaryMin', 'title', 'url', 'workModel',
      ].sort(),
    )
    // Only the title is required; every evaluation field is optional and Source is not exposed at all.
    expect(schema.required).toEqual(['title'])
    // No single location and no region: only the independent, optional country and city.
    for (const forbidden of ['userId', 'user', 'username', 'email', 'password', 'owner', 'token', 'source', 'location', 'region']) {
      expect(schema.properties).not.toHaveProperty(forbidden)
    }
  })

  it('calls the backend through the tool and returns the friendly text', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ created: true, title: 'Dev', companyName: 'Acme', statusLabel: 'New' }), { status: 201 }),
    )
    const client = await connect(fetchMock)
    const result = await client.callTool({ name: 'add_job', arguments: { title: 'Dev', companyName: 'Acme' } })

    expect(result.content).toEqual([{ type: 'text', text: 'Added: Dev - Acme. Status: New.' }])
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({ title: 'Dev', companyName: 'Acme' })
  })

  it('maps country and city to the backend request and describes them as separate optional fields', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ created: true, title: 'Dev', companyName: 'Acme', statusLabel: 'New' }), { status: 201 }),
    )
    const client = await connect(fetchMock)
    const addJobTool = (await client.listTools()).tools.find((t) => t.name === 'add_job')!
    const properties = (addJobTool.inputSchema as { properties: Record<string, { type?: string; description?: string }> }).properties
    expect(properties.country).toMatchObject({ type: 'string' })
    expect(properties.city).toMatchObject({ type: 'string' })
    expect(properties.country!.description).toMatch(/Omit if unknown/)
    expect(properties.city!.description).toMatch(/without the country/)

    const result = await client.callTool({
      name: 'add_job',
      arguments: { title: 'Dev', companyName: 'Acme', country: 'Germany', city: 'Berlin' },
    })

    expect(result.content).toEqual([{ type: 'text', text: 'Added: Dev - Acme. Status: New.' }])
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      title: 'Dev', companyName: 'Acme', country: 'Germany', city: 'Berlin',
    })
  })

  it('maps the optional evaluation fields to the backend request and reports the imported fit', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ created: true, title: 'Dev', companyName: 'Acme', statusLabel: 'New', importedFitScore: 92 }),
        { status: 201 },
      ),
    )
    const client = await connect(fetchMock)
    const args = {
      title: 'Dev',
      companyName: 'Acme',
      fitScore: 92,
      matchingSkills: ['Java', '5+ years of Java (10+ years total)'],
      missingSkills: ['Kubernetes'],
      concerns: ['On-call'],
      evaluationModel: 'Claude Opus 5.5',
    }
    const result = await client.callTool({ name: 'add_job', arguments: args })

    expect(result.content).toEqual([{ type: 'text', text: 'Added: Dev - Acme. Status: New. Imported fit: 92%.' }])
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual(args)
  })

  it.each([
    ['above 100', { fitScore: 101 }],
    ['below 0', { fitScore: -1 }],
    ['fractional', { fitScore: 92.5 }],
    ['non-numeric', { fitScore: 'high' }],
    ['non-array skills', { fitScore: 50, matchingSkills: 'Java' }],
  ])('rejects an invalid fitScore/list (%s) before touching the backend', async (_name, extra) => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = await connect(fetchMock)
    const result = await client
      .callTool({ name: 'add_job', arguments: { title: 'Dev', ...extra } })
      .catch((e: unknown) => ({ isError: true, e }))
    expect(result.isError).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a call without a title before touching the backend', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = await connect(fetchMock)
    const result = await client.callTool({ name: 'add_job', arguments: {} }).catch((e: unknown) => ({ isError: true, e }))
    expect(result.isError).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
