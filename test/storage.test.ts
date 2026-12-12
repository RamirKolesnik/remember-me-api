// The S3 adapter against a tiny local server that plays the bucket, and the
// STORAGE settings. No real bucket is needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createObjectStore, newStoryObject } from '../src/adapters/storage.ts'
import { loadConfig } from '../src/config.ts'

interface Seen { method: string; url: string; headers: IncomingMessage['headers']; body: Buffer }

async function fakeBucket() {
  const objects = new Map<string, Buffer>()
  const seen: Seen[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
    if (req.url!.includes('broken')) return res.writeHead(500).end('nope')
    if (req.method === 'PUT') {
      objects.set(req.url!, body)
      return res.writeHead(200).end()
    }
    const o = objects.get(req.url!)
    if (!o) return res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>')
    res.writeHead(200).end(o)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { endpoint, seen, close: () => new Promise((ok) => server.close(ok)) }
}

test('s3 store: signed path-style writes and reads, public links on the CDN', async () => {
  const bucket = await fakeBucket()
  try {
    const store = createObjectStore({
      endpoint: bucket.endpoint, bucket: 'wall', region: 'auto',
      accessKeyId: 'AKID', secretAccessKey: 'secret', publicUrl: 'https://cdn.test',
    })!
    assert.equal(store.url('photos/abc'), 'https://cdn.test/photos/abc')

    const data = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3])
    await store.put('photos/abc', data, { mime: 'image/jpeg', cacheControl: 'public, max-age=1' })
    const put = bucket.seen[0]!
    assert.equal(put.method, 'PUT')
    assert.equal(put.url, '/wall/photos/abc')
    assert.deepEqual(put.body, data)
    assert.equal(put.headers['content-type'], 'image/jpeg')
    assert.equal(put.headers['cache-control'], 'public, max-age=1')
    assert.match(String(put.headers.authorization), /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/)
    assert.ok(put.headers['x-amz-date'])

    assert.deepEqual(await store.get('photos/abc'), data)
    assert.equal(await store.get('photos/none'), null)
    await assert.rejects(store.put('broken', data, { mime: 'image/jpeg', cacheControl: '' }), /storage put broken: 500/)
    await assert.rejects(store.get('broken'), /storage get broken: 500/)
  } finally {
    await bucket.close()
  }
})

test('no storage configured: no store', () => {
  assert.equal(createObjectStore(null), null)
})

test('story objects get a new name each time', () => {
  const a = newStoryObject(7)
  assert.match(a, /^stories\/7-[A-Za-z0-9_-]{12}\.jpg$/)
  assert.notEqual(a, newStoryObject(7))
})

test('STORAGE settings', () => {
  const S3 = {
    S3_ENDPOINT: 'https://acc.r2.cloudflarestorage.com/', S3_BUCKET: 'wall',
    S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'key', S3_PUBLIC_URL: 'https://pub.r2.dev/',
  }
  const keys = ['STORAGE', 'S3_REGION', ...Object.keys(S3)]
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  const withEnv = (env: Record<string, string>) => {
    for (const k of keys) delete process.env[k]
    Object.assign(process.env, env)
    return loadConfig().storage
  }
  try {
    assert.equal(withEnv({}), null)
    assert.deepEqual(withEnv({ STORAGE: 's3', ...S3 }), {
      endpoint: 'https://acc.r2.cloudflarestorage.com', bucket: 'wall', region: 'auto',
      accessKeyId: 'id', secretAccessKey: 'key', publicUrl: 'https://pub.r2.dev',
    })
    assert.equal(withEnv({ STORAGE: 's3', S3_REGION: 'eu', ...S3 })!.region, 'eu')
    assert.throws(() => withEnv({ STORAGE: 's3', ...S3, S3_BUCKET: '' }), /STORAGE=s3 needs S3_BUCKET/)
    assert.throws(() => withEnv({ STORAGE: 'disk' }), /STORAGE must be empty or "s3"/)
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
})
