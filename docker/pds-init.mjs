import { writeFile } from 'node:fs/promises'

const pdsUrl = (process.env.PDS_URL || 'http://pds:3000').replace(/\/+$/, '')
const mainHandle = process.env.MAIN_HANDLE || 'nokiy.pds.test'
const mainPassword = process.env.MAIN_PASSWORD || 'local-main-password-123'
const guestHandle = process.env.GUESTBOOK_HANDLE || 'guestbook.pds.test'
const guestPassword = process.env.GUESTBOOK_PASSWORD || 'local-guestbook-password-123'
const envOutPath = process.env.ENV_OUT_PATH || '/shared/pds-accounts.env'

async function waitForHealth(url, label) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url)
      if (res.ok)
        return
    }
    catch {}
    await new Promise(r => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`)
}

async function ensureAccount(handle, email, password) {
  // Try logging in first (idempotent across compose restarts)
  const loginRes = await fetch(`${pdsUrl}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: handle, password }),
  })
  if (loginRes.ok) {
    const data = await loginRes.json()
    return { did: data.did, handle: data.handle, accessJwt: data.accessJwt }
  }

  const createRes = await fetch(`${pdsUrl}/xrpc/com.atproto.server.createAccount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle, email, password }),
  })
  if (!createRes.ok) {
    const text = await createRes.text()
    throw new Error(`createAccount(${handle}) failed (${createRes.status}): ${text}`)
  }
  const created = await createRes.json()
  return { did: created.did, handle: created.handle, accessJwt: created.accessJwt }
}

async function main() {
  await waitForHealth(`${pdsUrl}/xrpc/_health`, 'PDS')

  const mainAccount = await ensureAccount(mainHandle, 'main@pds.test', mainPassword)
  const guestAccount = await ensureAccount(guestHandle, 'guestbook@pds.test', guestPassword)

  const envContent = [
    `ATPROTO_MAIN_DID=${mainAccount.did}`,
    `ATPROTO_BSKY_HANDLE=${mainAccount.handle}`,
    `MAIN_PDS_PASSWORD=${mainPassword}`,
    `GUESTBOOK_DID=${guestAccount.did}`,
    `GUESTBOOK_IDENTIFIER=${guestAccount.handle}`,
    `GUESTBOOK_APP_PASSWORD=${guestPassword}`,
  ].join('\n')

  await writeFile(envOutPath, `${envContent}\n`, 'utf8')
  process.stdout.write(`Initialized local PDS accounts:\n  main: ${mainAccount.handle} (${mainAccount.did})\n  guestbook: ${guestAccount.handle} (${guestAccount.did})\n`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
