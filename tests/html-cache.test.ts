/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AUTH_COOKIE_NAMES,
  hasAuthCookie,
  isPublicCacheableHtmlPath,
  PRIVATE_NO_STORE_CACHE_CONTROL,
  PUBLIC_HTML_CACHE_CONTROL,
  PUBLIC_HTML_CDN_CACHE_CONTROL,
  resolveHtmlCacheHeaders,
} from '../server/infra/html-cache'

test('resolveHtmlCacheHeaders enables short-TTL CDN caching for clean, unauthenticated, query-free 200 allowlisted HTML pages', () => {
  for (const pathname of ['/', '/posts', '/posts/home-network', '/notes', '/notes/tg-1-1', '/photos', '/photos/dsc02158']) {
    assert.equal(isPublicCacheableHtmlPath(pathname), true)
    for (const method of ['GET', 'HEAD']) {
      const headers = resolveHtmlCacheHeaders({
        pathname,
        search: '',
        method,
        statusCode: 200,
        negotiatedFormat: 'html',
      })
      assert.deepEqual(headers, {
        cacheControl: PUBLIC_HTML_CACHE_CONTROL,
        cdnCacheControl: PUBLIC_HTML_CDN_CACHE_CONTROL,
      })
    }
  }
})

test('resolveHtmlCacheHeaders keeps admin, oauth, unknown paths, query strings, auth cookies, and authenticated requests uncached', () => {
  for (const pathname of ['/admin', '/admin/photos', '/admin/photos/upload', '/oauth', '/oauth/error']) {
    assert.equal(isPublicCacheableHtmlPath(pathname), false)
    const headers = resolveHtmlCacheHeaders({
      pathname,
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
    })
    assert.deepEqual(headers, {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
      xRobotsTag: 'noindex, nofollow',
    })
  }

  // Non-allowlisted paths fail closed to no-store even if 200.
  for (const pathname of ['/api/comments', '/_nuxt/chunk.js', '/.well-known/matrix/client', '/preview', '/settings']) {
    assert.equal(isPublicCacheableHtmlPath(pathname), false)
    assert.deepEqual(
      resolveHtmlCacheHeaders({
        pathname,
        method: 'GET',
        statusCode: 200,
        negotiatedFormat: 'html',
      }),
      { cacheControl: 'no-store' },
    )
  }

  // Any query string disables shared caching.
  for (const search of ['?tag=street', '?date=2026-12-15', '?preview=1']) {
    assert.deepEqual(
      resolveHtmlCacheHeaders({
        pathname: '/notes',
        search,
        method: 'GET',
        statusCode: 200,
        negotiatedFormat: 'html',
      }),
      { cacheControl: 'no-store' },
    )
  }

  // Auth cookies keep responses private and uncached, while unrelated cookies stay publicly cacheable.
  for (const cookieName of AUTH_COOKIE_NAMES) {
    const headers = resolveHtmlCacheHeaders({
      pathname: '/notes',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      cookieHeader: `${cookieName}=value`,
    })
    assert.deepEqual(headers, {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
    })
  }

  for (const cookieHeader of ['unknown_cookie=value', 'theme=dark; locale=en']) {
    const headers = resolveHtmlCacheHeaders({
      pathname: '/notes',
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

  assert.equal(hasAuthCookie('foo=bar; nokiy_admin_session=secret'), true)
  assert.equal(hasAuthCookie('foo=bar; theme=dark'), false)
  assert.equal(hasAuthCookie(null), false)

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/posts',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      authorizationHeader: 'Bearer token',
    }),
    { cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL },
  )

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/posts',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'html',
      hasSetCookie: true,
    }),
    { cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL },
  )
})

test('resolveHtmlCacheHeaders disables caching on non-200 status, non-GET/HEAD methods, and non-HTML negotiation', () => {
  for (const statusCode of [404, 405, 406, 500, 503]) {
    assert.deepEqual(
      resolveHtmlCacheHeaders({
        pathname: '/posts/missing',
        method: 'GET',
        statusCode,
        negotiatedFormat: 'html',
      }),
      { cacheControl: 'no-store' },
    )
  }

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/',
      method: 'POST',
      statusCode: 200,
      negotiatedFormat: 'html',
    }),
    { cacheControl: 'no-store' },
  )

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: 'markdown',
    }),
    { cacheControl: 'no-store' },
  )

  assert.deepEqual(
    resolveHtmlCacheHeaders({
      pathname: '/',
      method: 'GET',
      statusCode: 200,
      negotiatedFormat: null,
    }),
    { cacheControl: 'no-store' },
  )
})
