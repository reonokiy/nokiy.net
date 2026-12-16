/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createApp, eventHandler, getRequestHeader, setResponseHeaders, setResponseStatus, toNodeListener } from 'h3'
import { computeWeakEtag, matchesIfNoneMatch, respondWithJsonCache } from '../server/infra/api-cache'
import {
  applyPublicHtmlEtag,
  AUTH_COOKIE_NAMES,
  PRIVATE_NO_STORE_CACHE_CONTROL,
  PUBLIC_HTML_CACHE_CONTROL,
  PUBLIC_HTML_CDN_CACHE_CONTROL,
  resolveHtmlCacheHeaders,
} from '../server/infra/html-cache'

async function withH3Server(
  setup: (app: ReturnType<typeof createApp>) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = createApp()
  setup(app)
  const server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${port}`)
  }
  finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

test('resolveHtmlCacheHeaders allows caching and bfcache with unrelated cookies while blocking auth cookies', () => {
  for (const cookieHeader of [
    'theme=dark',
    'cf_clearance=abc; _ga=GA1.2.123',
    '  ',
    undefined,
  ]) {
    const headers = resolveHtmlCacheHeaders({
      pathname: '/posts/home-network',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      cookieHeader,
    })
    assert.deepEqual(headers, {
      cacheControl: PUBLIC_HTML_CACHE_CONTROL,
      cdnCacheControl: PUBLIC_HTML_CDN_CACHE_CONTROL,
    })
  }

  for (const authCookie of AUTH_COOKIE_NAMES) {
    for (const cookieHeader of [`${authCookie}=secret`, `theme=dark; ${authCookie}=secret; other=1`]) {
      const headers = resolveHtmlCacheHeaders({
        pathname: '/',
        method: 'GET',
        statusCode: 200,
        negotiatedFormat: 'html',
        cookieHeader,
      })
      assert.deepEqual(headers, {
        cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
      })
    }
  }

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/photos',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      cookieHeader: 'theme=dark',
      authorizationHeader: 'Bearer tok',
    }),
    { cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL },
  )

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/photos',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      cookieHeader: 'theme=dark',
      hasSetCookie: true,
    }),
    { cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL },
  )

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/admin/photos',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      cookieHeader: 'theme=dark',
    }),
    {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
      xRobotsTag: 'noindex, nofollow',
    },
  )
})

test('computeWeakEtag and matchesIfNoneMatch enforce deterministic weak ETags and RFC 9110 weak matching', () => {
  const payloadA = JSON.stringify({ items: [{ id: 1, title: 'Hello' }] })
  const payloadB = JSON.stringify({ items: [{ id: 1, title: 'World' }] })

  const etagA1 = computeWeakEtag(payloadA)
  const etagA2 = computeWeakEtag(payloadA)
  const etagB = computeWeakEtag(payloadB)

  assert.match(etagA1, /^W\/"[\w-]{16}"$/)
  assert.equal(etagA1, etagA2)
  assert.notEqual(etagA1, etagB)

  const strongA = etagA1.slice(2)

  // Exact weak match, strong equivalent, list, and wildcard.
  assert.equal(matchesIfNoneMatch(etagA1, etagA1), true)
  assert.equal(matchesIfNoneMatch(strongA, etagA1), true)
  assert.equal(matchesIfNoneMatch(etagA1, strongA), true)
  assert.equal(matchesIfNoneMatch(`"other", ${etagA1}, "another"`, etagA1), true)
  assert.equal(matchesIfNoneMatch(`"comma,inside", ${strongA}`, etagA1), true)
  assert.equal(matchesIfNoneMatch('*', etagA1), true)
  assert.equal(matchesIfNoneMatch('  *  ', etagA1), true)

  // Non-matching and malformed headers.
  assert.equal(matchesIfNoneMatch(etagB, etagA1), false)
  assert.equal(matchesIfNoneMatch('', etagA1), false)
  assert.equal(matchesIfNoneMatch(null, etagA1), false)
  assert.equal(matchesIfNoneMatch(undefined, etagA1), false)
  assert.equal(matchesIfNoneMatch(etagA1.slice(3, -1), etagA1), false)
  assert.equal(matchesIfNoneMatch(`w/${strongA}`, etagA1), false)
  assert.equal(matchesIfNoneMatch(`"a" ${strongA}`, etagA1), false)
  assert.equal(matchesIfNoneMatch(`"fake, ${etagA1}"`, etagA1), false)
})

test('respondWithJsonCache sets Cache-Control and ETag and short-circuits matching If-None-Match to 304', async () => {
  let version = 1
  const cacheControl = 'public, max-age=30, stale-while-revalidate=300'

  await withH3Server(
    (app) => {
      app.use('/api/timeline', eventHandler((event) => {
        return respondWithJsonCache(
          event,
          { version, items: [{ kind: 'note', rkey: `n-${version}` }] },
          cacheControl,
        )
      }))
    },
    async (baseUrl) => {
      // Initial 200 response with deterministic ETag and preserved Cache-Control.
      const first = await fetch(`${baseUrl}/api/timeline`)
      assert.equal(first.status, 200)
      assert.equal(first.headers.get('cache-control'), cacheControl)
      const firstEtag = first.headers.get('etag')
      assert.ok(firstEtag)
      assert.match(firstEtag, /^W\/"[\w-]{16}"$/)
      assert.deepEqual(await first.json(), {
        version: 1,
        items: [{ kind: 'note', rkey: 'n-1' }],
      })

      // Weak ETag match -> 304 with zero body and preserved headers.
      const weak304 = await fetch(`${baseUrl}/api/timeline`, {
        headers: { 'If-None-Match': firstEtag },
      })
      assert.equal(weak304.status, 304)
      assert.equal(weak304.headers.get('etag'), firstEtag)
      assert.equal(weak304.headers.get('cache-control'), cacheControl)
      assert.equal(weak304.headers.get('content-type'), null)
      assert.equal(await weak304.text(), '')

      // Strong ETag equivalent in comma-separated list -> 304.
      const strongTag = firstEtag.slice(2)
      const list304 = await fetch(`${baseUrl}/api/timeline`, {
        headers: { 'If-None-Match': `"stale-tag", ${strongTag}` },
      })
      assert.equal(list304.status, 304)
      assert.equal(await list304.text(), '')

      // Wildcard If-None-Match -> 304.
      const wildcard304 = await fetch(`${baseUrl}/api/timeline`, {
        headers: { 'If-None-Match': '*' },
      })
      assert.equal(wildcard304.status, 304)
      assert.equal(await wildcard304.text(), '')

      // Mismatched If-None-Match -> 200 with full JSON.
      const miss = await fetch(`${baseUrl}/api/timeline`, {
        headers: { 'If-None-Match': 'W/"0000000000000000"' },
      })
      assert.equal(miss.status, 200)
      assert.equal(miss.headers.get('etag'), firstEtag)
      assert.deepEqual(await miss.json(), {
        version: 1,
        items: [{ kind: 'note', rkey: 'n-1' }],
      })

      // Payload change -> new ETag, old If-None-Match receives 200.
      version = 2
      const updated = await fetch(`${baseUrl}/api/timeline`, {
        headers: { 'If-None-Match': firstEtag },
      })
      assert.equal(updated.status, 200)
      const secondEtag = updated.headers.get('etag')
      assert.ok(secondEtag)
      assert.notEqual(secondEtag, firstEtag)
      assert.deepEqual(await updated.json(), {
        version: 2,
        items: [{ kind: 'note', rkey: 'n-2' }],
      })

      // Non-GET/HEAD requests do not return 304.
      const postRes = await fetch(`${baseUrl}/api/timeline`, {
        method: 'POST',
        headers: { 'If-None-Match': secondEtag },
      })
      assert.equal(postRes.status, 200)
      assert.deepEqual(await postRes.json(), {
        version: 2,
        items: [{ kind: 'note', rkey: 'n-2' }],
      })
    },
  )
})

test('applyPublicHtmlEtag adds ETag and 304 only for publicly cacheable HTML responses', async () => {
  const htmlBody = '<!doctype html><html><body><h1>Nokiy</h1></body></html>'
  const publicHeaders = resolveHtmlCacheHeaders({
    pathname: '/posts',
    method: 'GET',
    statusCode: 200,
    negotiatedFormat: 'html',
    cookieHeader: 'theme=dark',
  })

  // Unit check: public response gets weak ETag and 304 on match.
  const firstResponse = {
    statusCode: 200,
    headers: {
      'cache-control': publicHeaders.cacheControl,
      'cdn-cache-control': publicHeaders.cdnCacheControl,
      'content-length': String(htmlBody.length),
    } as Record<string, string | undefined>,
    body: htmlBody as string | null,
  }
  assert.equal(applyPublicHtmlEtag(firstResponse, publicHeaders, null), false)
  assert.equal(firstResponse.statusCode, 200)
  assert.equal(firstResponse.body, htmlBody)
  const htmlEtag = firstResponse.headers.etag
  assert.ok(htmlEtag)
  assert.match(htmlEtag, /^W\/"[\w-]{16}"$/)

  const conditionalResponse = {
    statusCode: 200,
    headers: {
      'cache-control': publicHeaders.cacheControl,
      'cdn-cache-control': publicHeaders.cdnCacheControl,
      'content-length': String(htmlBody.length),
    } as Record<string, string | undefined>,
    body: htmlBody as string | null,
  }
  assert.equal(applyPublicHtmlEtag(conditionalResponse, publicHeaders, htmlEtag), true)
  assert.equal(conditionalResponse.statusCode, 304)
  assert.equal(conditionalResponse.body, null)
  assert.equal(conditionalResponse.headers.etag, htmlEtag)
  assert.equal(conditionalResponse.headers['content-length'], undefined)

  // Private / auth-cookie HTML must never receive an ETag or 304 even with If-None-Match: *.
  const privateHeaders = resolveHtmlCacheHeaders({
    pathname: '/posts',
    method: 'GET',
    statusCode: 200,
    negotiatedFormat: 'html',
    cookieHeader: `${AUTH_COOKIE_NAMES[0]}=secret`,
  })
  const privateResponse = {
    statusCode: 200,
    headers: { 'cache-control': privateHeaders.cacheControl } as Record<string, string | undefined>,
    body: htmlBody,
  }
  assert.equal(applyPublicHtmlEtag(privateResponse, privateHeaders, '*'), false)
  assert.equal(privateResponse.statusCode, 200)
  assert.equal(privateResponse.body, htmlBody)
  assert.equal(privateResponse.headers.etag, undefined)

  // End-to-end check over real h3 HTTP server mirroring Nitro renderer.mjs response flow.
  await withH3Server(
    (app) => {
      app.use('/posts', eventHandler((event) => {
        const response: { statusCode: number, headers: Record<string, string>, body: string | null } = {
          statusCode: 200,
          headers: {
            'content-type': 'text/html;charset=utf-8',
            'cache-control': publicHeaders.cacheControl,
            'cdn-cache-control': publicHeaders.cdnCacheControl!,
            'vary': 'Accept',
          },
          body: htmlBody,
        }
        applyPublicHtmlEtag(response, publicHeaders, getRequestHeader(event, 'if-none-match') || null)
        setResponseHeaders(event, response.headers)
        setResponseStatus(event, response.statusCode)
        return response.body
      }))
    },
    async (baseUrl) => {
      const res200 = await fetch(`${baseUrl}/posts`)
      assert.equal(res200.status, 200)
      assert.equal(res200.headers.get('etag'), htmlEtag)
      assert.equal(await res200.text(), htmlBody)

      const res304 = await fetch(`${baseUrl}/posts`, {
        headers: { 'If-None-Match': htmlEtag },
      })
      assert.equal(res304.status, 304)
      assert.equal(res304.headers.get('etag'), htmlEtag)
      assert.equal(res304.headers.get('cache-control'), PUBLIC_HTML_CACHE_CONTROL)
      assert.equal(res304.headers.get('cdn-cache-control'), PUBLIC_HTML_CDN_CACHE_CONTROL)
      assert.equal(await res304.text(), '')
    },
  )
})
