// Google OAuth services: one unified credential for Gmail / Calendar / Sheets /
// Docs / Drive (the GrizzyBot model), fixed loopback redirect on 127.0.0.1:8765,
// token file persistence (0600), status/disconnect. Old per-kind token files are
// migrated to the unified shape on load.
import { app, shell, safeStorage } from 'electron'
import fs from 'fs'
import http from 'http'
import path from 'path'
import { randomBytes } from 'crypto'
import type { GoogleKind as Kind } from '../agent/google'
import {
  buildAuthUrl, coversScopes, credentialOf, exchangeCode, fetchUserEmail, GOOGLE_KINDS as KINDS,
  LOOPBACK_PORT, LOOPBACK_REDIRECT_URI, migrateLegacyTokenStore, pkcePair, revokeToken, scopesFor,
  setCredential, type GoogleTokenStore
} from '../agent/google'
import { getConfigSync } from '../store'
import { log } from './log'

export { LOOPBACK_PORT, LOOPBACK_REDIRECT_URI }

function tokensFile(): string { return path.join(app.getPath('userData'), 'google-tokens.json') }
const TOK_ENC = 'enc:v1:'
function encodeTokens(store: GoogleTokenStore): string {
  const raw = JSON.stringify(store)
  try { if (safeStorage.isEncryptionAvailable()) return JSON.stringify({ [TOK_ENC]: safeStorage.encryptString(raw).toString('base64') }) } catch { /* plaintext fallback */ }
  return raw
}
function decodeTokens(text: string): GoogleTokenStore {
  const parsed = JSON.parse(text)
  if (parsed && typeof parsed[TOK_ENC] === 'string') {
    if (!safeStorage.isEncryptionAvailable()) return {}
    return JSON.parse(safeStorage.decryptString(Buffer.from(parsed[TOK_ENC], 'base64')))
  }
  return parsed
}

export function loadGoogleTokens(): GoogleTokenStore {
  try {
    const raw = decodeTokens(fs.readFileSync(tokensFile(), 'utf8'))
    const migrated = migrateLegacyTokenStore(raw)
    // Persist the migration once so later loads (and getAccessToken's scope
    // checks) see the unified credential, not a stale per-kind entry.
    if (raw && typeof raw === 'object' && !('credential' in raw) && migrated.credential) {
      try { saveGoogleTokens(migrated) } catch { /* next save will persist it */ }
    }
    return migrated
  } catch { return {} }
}

export function saveGoogleTokens(store: GoogleTokenStore): void {
  const file = tokensFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const cred = credentialOf(store)
  const clean: GoogleTokenStore = cred ? { credential: cred } : {}
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, encodeTokens(clean), { mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* ignore */ }
}

export function googleCreds(): { clientId: string; clientSecret: string } {
  const c = getConfigSync().capabilities.googleConnectors || { clientId: '', clientSecret: '' }
  return { clientId: (c.clientId || '').trim(), clientSecret: (c.clientSecret || '').trim() }
}

export type GoogleStatus = Record<Kind, { connected: boolean; email?: string }>

export function googleStatus(): GoogleStatus {
  const cred = credentialOf(loadGoogleTokens())
  const out = {} as GoogleStatus
  for (const kind of KINDS) {
    const connected = Boolean(cred && cred.refreshToken && coversScopes(cred, scopesFor([kind])))
    out[kind] = { connected, email: connected && cred?.email ? cred.email : undefined }
  }
  return out
}

/** Revoke the shared Google credential (all five services sign out together — it is one grant). */
export async function googleDisconnect(): Promise<void> {
  const store = loadGoogleTokens()
  const cred = credentialOf(store)
  if (cred) {
    void revokeToken(cred.refreshToken || cred.accessToken)
    saveGoogleTokens({})
  }
}

let connectInFlight = false

function simpleHtml(msg: string): string {
  return '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center"><h1>' + msg + '</h1><p>You can close this tab and return to the app.</p></body></html>'
}
function errorHtml(msg: string): string {
  const hint = /redirect_uri/.test(msg)
    ? 'Add exactly <b>' + LOOPBACK_REDIRECT_URI + '</b> (no trailing slash) under Authorized redirect URIs for this Client ID, Save, then try again.'
    : /client secret|Client ID \/ Client Secret pair/i.test(msg)
      ? 'In Google Cloud Console → Credentials, re-copy the Client ID <b>and</b> Client Secret from the same OAuth client, paste both in Nimbus Settings → Plugins → Google connectors, then try again.'
      : 'Return to Nimbus and try again. If it keeps failing, re-check the Client ID and Client Secret in Settings → Plugins → Google connectors.'
  return '<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:48px;text-align:center;color:#b3261e"><h1>Sign-in failed</h1><p>' + msg.replace(/</g, '&lt;') + '</p><p style="color:#5f6368">' + hint + '</p></body></html>'
}

/**
 * One Google sign-in for Gmail + Calendar + Sheets + Docs + Drive (or, when a
 * kind is given, just that service — previously granted scopes are preserved
 * in the request, as in GrizzyBot). Fixed loopback port 8765 so the redirect
 * URI registered in Google Cloud Console never changes.
 */
export function googleConnect(kind?: Kind): Promise<{ ok: boolean; email?: string; error?: string }> {
  const creds = googleCreds()
  if (!creds.clientId || !creds.clientSecret) {
    return Promise.resolve({ ok: false, error: 'Add your Google Client ID and Client Secret in Settings → Plugins → Google connectors first' })
  }
  if (connectInFlight) {
    return Promise.resolve({ ok: false, error: 'A Google sign-in is already in progress — finish it in the browser, then try again.' })
  }
  const targets: Kind[] = kind ? [kind] : [...KINDS]
  connectInFlight = true
  return new Promise((resolve) => {
    const { verifier, challenge } = pkcePair()
    const state = randomBytes(16).toString('hex')
    let settled = false
    const finish = (result: { ok: boolean; email?: string; error?: string }): void => {
      if (settled) return
      settled = true
      connectInFlight = false
      cleanup()
      resolve(result)
    }
    const fail = (error: string): void => finish({ ok: false, error })
    const succeed = (email?: string): void => finish({ ok: true, email })

    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
        if (reqUrl.pathname === '/favicon.ico') { res.writeHead(404); res.end(); return }
        const done = (html: string, status: number): void => {
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
          res.end(html)
        }
        const err = reqUrl.searchParams.get('error')
        if (err) {
          const desc = reqUrl.searchParams.get('error_description') || err
          done(errorHtml(/redirect_uri/.test(desc) ? desc : `Google sign-in denied (${desc}).`), 400)
          fail(/redirect_uri/.test(desc)
            ? `Google rejected the redirect URI. In Cloud Console → your OAuth client → Authorized redirect URIs, add exactly ${LOOPBACK_REDIRECT_URI} (no trailing slash), Save, wait ~1 minute, try again. (${desc})`
            : `Google sign-in denied (${desc}).`)
          return
        }
        if (reqUrl.searchParams.get('state') !== state) { done(errorHtml('State mismatch — please retry the sign-in.'), 400); fail('OAuth state mismatch'); return }
        const code = reqUrl.searchParams.get('code')
        if (!code) { done(errorHtml('No authorization code returned.'), 400); fail('No authorization code returned'); return }
        void (async () => {
          try {
            const tokens = await exchangeCode({ code, clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri: LOOPBACK_REDIRECT_URI, codeVerifier: verifier })
            const email = await fetchUserEmail(tokens.accessToken)
            // Preserve previously granted scopes in the request (done at auth-url
            // build time); the granted scope string from Google is what we store.
            const cred = {
              accessToken: tokens.accessToken,
              refreshToken: tokens.refreshToken,
              expiresAt: tokens.expiresAt,
              email,
              scope: tokens.scope || scopes.join(' ')
            }
            const store = loadGoogleTokens()
            setCredential(store, cred)
            saveGoogleTokens(store)
            done(simpleHtml('Nimbus is signed in'), 200)
            succeed(email)
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            done(errorHtml(msg), 400)
            fail(msg)
          }
        })()
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain' }); res.end('error')
      }
    })
    const timer = setTimeout(() => fail(`Timed out waiting for Google sign-in. If the browser showed redirect_uri_mismatch, add exactly ${LOOPBACK_REDIRECT_URI} under Authorized redirect URIs for this Client ID, Save, then try again.`), 180000)
    const cleanup = (): void => { try { server.close() } catch { /* ignore */ } clearTimeout(timer) }
    // Requested scopes: the target services, unioned with whatever a previous
    // sign-in granted so re-consenting for one service never drops the others.
    const existing = credentialOf(loadGoogleTokens())
    const scopes = scopesFor(targets)
    for (const scope of String(existing?.scope || '').split(/\s+/).filter(Boolean)) {
      if (!scopes.includes(scope)) scopes.push(scope)
    }
    server.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') {
        fail(`Port ${LOOPBACK_PORT} is in use. Quit whatever is using it (another app may be signed in to Google right now), then try Sign in with Google again.`)
      } else {
        fail('Could not start the local Google redirect listener on this Mac: ' + e.message)
      }
    })
    server.listen(LOOPBACK_PORT, '127.0.0.1', () => {
      const authUrl = buildAuthUrl({ clientId: creds.clientId, redirectUri: LOOPBACK_REDIRECT_URI, scope: scopes.join(' '), state, codeChallenge: challenge })
      void shell.openExternal(authUrl).catch((e) => log.warn('openExternal auth url failed', e))
    })
  })
}