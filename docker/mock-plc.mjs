import { createServer } from 'node:http'

const port = Number(process.env.PORT || 2582)
const docs = new Map()
const logs = new Map()

function buildDidDoc(did, op) {
  const alsoKnownAs = Array.isArray(op.alsoKnownAs) ? op.alsoKnownAs : []
  const verificationMethod = Object.entries(op.verificationMethods ?? {}).map(([id, multikey]) => ({
    id: `${did}#${id}`,
    type: 'Multikey',
    controller: did,
    publicKeyMultibase: String(multikey).replace(/^did:key:/, ''),
  }))
  const service = Object.entries(op.services ?? {}).map(([id, svc]) => ({
    id: `#${id}`,
    type: svc.type,
    serviceEndpoint: svc.endpoint,
  }))
  return {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://w3id.org/security/multikey/v1',
      'https://w3id.org/security/suites/secp256k1-2019/v1',
    ],
    'id': did,
    alsoKnownAs,
    verificationMethod,
    service,
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`)

  if (url.pathname === '/_health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  const parts = url.pathname.split('/').filter(Boolean)
  const did = parts[0] ? decodeURIComponent(parts[0]) : ''

  if (req.method === 'POST' && did.startsWith('did:plc:')) {
    const chunks = []
    for await (const chunk of req)
      chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const doc = buildDidDoc(did, body)
    docs.set(did, doc)
    const entry = logs.get(did) ?? []
    entry.push(body)
    logs.set(did, entry)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (req.method === 'GET' && did.startsWith('did:plc:')) {
    if (parts[1] === 'log') {
      const entry = logs.get(did)
      if (!entry) {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(entry))
      return
    }
    const doc = docs.get(did)
    if (!doc) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(doc))
    return
  }

  res.writeHead(404)
  res.end('Not found')
})

server.listen(port, '0.0.0.0', () => {
  process.stdout.write(`Local mock PLC listening on :${port}\n`)
})
