// Google OAuth services: loopback PKCE flow, token file persistence (0600), status/disconnect.
import { app, shell } from 'electron'
import fs from 'fs'
import http from 'http'
import path from 'path'
import { randomBytes } from 'crypto'
import type { GoogleKind as Kind } from '../agent/google'
import { buildAuthUrl, exchangeCode, fetchUserEmail, GOOGLE_KINDS as KINDS, GOOGLE_SCOPES, pkcePair, revokeToken, type GoogleTokenStore } from '../agent/google'
import { getConfigSync } from '../store'
import { log } from './log'

function tokensFile(): string { return path.join(app.getPath('userData'), 'google-tokens.json') }

export function loadGoogleTokens(): GoogleTokenStore {
  try {
    const v = JSON.parse(fs.readFileSync(tokensFile(), 'utf8'))
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

export function saveGoogleTokens(store: GoogleTokenStore): void {
  const file = tokensFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1), { mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* ignore */ }
}

export function googleCreds(): { clientId: string; clientSecret: string } {
  const c = getConfigSync().capabilities.googleConnectors || { clientId: '', clientSecret: '' }
  return { clientId: c.clientId || '', clientSecret: c.clientSecret || '' }
}

export function googleStatus(): { gmail: { connected: boolean; email?: string }; calendar: { connected: boolean; email?: string }; drive: { connected: boolean; email?: string } } {
  const store = loadGoogleTokens()
  const out = {} as any
  for (const kind of KINDS) {
    const t = store[kind]
    out[kind] = { connected: Boolean(t && t.refreshToken), email: t && t.email ? t.email : undefined }
  }
  return out
}

export async function googleDisconnect(kind: Kind): Promise<void> {
  const store = loadGoogleTokens()
  const tok = store[kind]
  if (tok) {
    void revokeToken(tok.refreshToken || tok.accessToken)
    delete store[kind]
    saveGoogleTokens(store)
  }
}

export function googleConnect(kind: Kind): Promise<{ ok: boolean; email?: string; error?: string }> {
  const creds = googleCreds()
  if (!creds.clientId || !creds.clientSecret) {
    return Promise.resolve({ ok: false, error: 'Add your Google Client ID and Client Secret in Settings \u2192 Plugins \u2192 Google connectors first' })
  }
  return new Promise((resolve) => {
    const { verifier, challenge } = pkcePair()
    const state = randomBytes(16).toString('hex')
    let settled = false
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
        if (reqUrl.pathname !== '/oauth2/callback') { res.writeHead(404); res.end('not found'); return }
        const done = (html: string, status: number): void => {
          cleanup()
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
          res.end(html)
        }
        const err = reqUrl.searchParams.get('error')
        if (err) { const desc = reqUrl.searchParams.get('error_description') || err; done(errorHtml(desc), 400); fail(desc); return }
        if (reqUrl.searchParams.get('state') !== state) { done(errorHtml('State mismatch \u2014 please retry the sign-in.'), 400); fail('OAuth state mismatch'); return }
        const code = reqUrl.searchParams.get('code')
        if (!code) { done(errorHtml('No authorization code returned.'), 400); fail('No authorization code returned'); return }
        void (async () => {
          try {
            const tokens = await exchangeCode({ code, clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri, codeVerifier: verifier })
            const email = await fetchUserEmail(tokens.accessToken)
            const store = loadGoogleTokens()
            store[kind] = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt, email, scope: tokens.scope }
            saveGoogleTokens(store)
            done(simpleHtml('Nimbus is connected \u2014 you can close this tab.'), 200)
            succeed(email)
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            done(errorHtml(msg), 500)
            fail(msg)
          }
        })()
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain' }); res.end('error')
      }
    })
    let redirectUri = ''
    const cleanup = (): void => { try { server.close() } catch { /* ignore */ } clearTimeout(timer) }
    const fail = (error: string): void => { if (settled) return; settled = true; cleanup(); resolve({ ok: false, error }) }
    const succeed = (email?: string): void => { if (settled) return; settled = true; cleanup(); resolve({ ok: true, email }) }
    const timer = setTimeout(() => fail('Sign-in timed out after 5 minutes \u2014 try again from Settings.'), 5 * 60 * 1000)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any
      redirectUri = 'http://127.0.0.1:' + addr.port + '/oauth2/callback'
      const authUrl = buildAuthUrl({ clientId: creds.clientId, redirectUri, scope: GOOGLE_SCOPES[kind].join(' '), state, codeChallenge: challenge })
      void shell.openExternal(authUrl).catch((e) => log.warn('openExternal auth url failed', e))
    })
    server.on('error', (e) => fail('Could not start the OAuth callback server: ' + e.message))
  })
}

function simpleHtml(msg: string): string {
  return '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center"><h1>' + msg + '</h1></body></html>'
}
function errorHtml(msg: string): string {
  return '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center;color:#b3261e"><h1>Sign-in failed</h1><p>' + msg.replace(/</g, '&lt;') + '</p></body></html>'
}
