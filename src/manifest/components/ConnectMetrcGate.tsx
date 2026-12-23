import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Check, ExternalLink, KeyRound, Loader2, LogIn, LogOut, RefreshCw } from 'lucide-react'
import { Button, Card, Field, Input, Notice, Select } from './ui'
import { DEPLOY_NAME, useManifestAuth } from '../lib/authContext'
import { decideGate, T3_DASHBOARD_URL, T3_SECRET_KEY_URL, type GateDecision } from '../lib/connectionGate'
import { connectMetrc, fetchMetrcConnection } from '../lib/t3api'
import type { MetrcConnectionStatus, MetrcConnectRequest } from '../../../shared/manifest/metrcConnection'
import type { T3Mode } from '../../../shared/manifest/t3'
import { hostNeedsEmail, hostNeedsOtpSeed, METRC_HOSTS, metrcLoginProblem } from '../../../shared/manifest/metrcHosts'

type State = { kind: 'checking' } | GateDecision

/**
 * Sits between sign-in and the picker. A company that can't reach Metrc
 * (no T3 key of its own and not allowlisted for a deploy key) sees how to
 * connect — and a director can do it right here, on the tablet, without
 * leaving for the main app's Settings. Two ways in: their Metrc username and
 * password (T3 mints the key via API) or a T3 secret key they generated themselves.
 */
export function ConnectMetrcGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'checking' })

  const check = () => {
    setState({ kind: 'checking' })
    void fetchMetrcConnection().then((r) => setState(decideGate(r)))
  }

  useEffect(() => {
    let cancelled = false
    void fetchMetrcConnection().then((r) => {
      if (!cancelled) setState(decideGate(r))
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (state.kind === 'open') return <>{children}</>

  return (
    <div className="min-h-dvh bg-gray-100 flex items-start sm:items-center justify-center px-4 py-6">
      <Card className="w-full max-w-md p-6 space-y-4">
        <div className="text-center">
          <img src="/logo.png" alt="" className="h-12 w-12 mx-auto" />
          <h1 className="text-xl font-black text-gray-900 mt-2">Manifest Picker</h1>
          {DEPLOY_NAME && <p className="text-xs text-gray-500 mt-1">{DEPLOY_NAME}</p>}
        </div>
        {state.kind === 'checking' ? (
          <p className="text-sm text-gray-500 flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking your Metrc connection…
          </p>
        ) : (
          <ConnectPanel status={state.status} onRecheck={check} onConnected={(status) => setState({ kind: 'open', status })} />
        )}
      </Card>
    </div>
  )
}

type Method = 'login' | 'key'

const OTHER_HOST = '__other__'

/**
 * Reading and validating here is free for everyone once the company is
 * connected; *submitting* a transfer to Metrc needs a Metrc Writer seat and
 * the submitter's own Metrc login. Said up front so nobody finds out at the
 * submit button. Only rendered when the server reports seat facts (§2.7).
 */
function WriterSeatNote({ status }: { status: MetrcConnectionStatus }) {
  if (status.canConnectPersonal === undefined && status.metrcWriteSeat === undefined) return null
  const seated = status.metrcWriteSeat === true
  const hasPersonal = Boolean(status.personal)
  return (
    <Notice tone={seated ? 'green' : 'blue'}>
      <p className="text-sm">
        {status.canManage
          ? 'This connection is the company\u2019s shared read key: it powers the sync and lets the whole team pick and validate for free.'
          : 'Once the company is connected, picking and validating here is free for everyone.'}{' '}
        {seated
          ? hasPersonal
            ? 'You hold a Metrc Writer seat and your own Metrc login is connected, so you can submit transfers from here under your name.'
            : 'You hold a Metrc Writer seat; connect your own Metrc login in NeuroCann → Settings → Metrc and transfers you submit from here will be filed under your name.'
          : 'Submitting a transfer to Metrc from here needs a Metrc Writer seat ($20/mo per named user, assigned under Settings → Team) and your own Metrc login.'}
      </p>
    </Notice>
  )
}

export function ConnectPanel({
  status,
  onRecheck,
  onConnected,
  inline = false,
  onCancel,
}: {
  status: MetrcConnectionStatus
  onRecheck: () => void
  onConnected: (s: MetrcConnectionStatus) => void
  inline?: boolean
  onCancel?: () => void
}) {
  const auth = useManifestAuth()
  const [method, setMethod] = useState<Method>(status.metrcLoginAvailable ? 'login' : 'key')
  const [apiKey, setApiKey] = useState('')
  const [hostChoice, setHostChoice] = useState('')
  const [customHost, setCustomHost] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [email, setEmail] = useState('')
  const [otpSeed, setOtpSeed] = useState('')
  const [mode, setMode] = useState<T3Mode>('read-only')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ status: MetrcConnectionStatus; warnings: string[] } | null>(null)

  const hostname = hostChoice === OTHER_HOST ? customHost.trim().toLowerCase() : hostChoice
  const loginDraft = { username, password, hostname, email, otpSeed }
  const loginProblem = metrcLoginProblem(loginDraft)
  const keyTrimmed = apiKey.trim()
  const keyProblem = keyTrimmed.length < 16 || /\s/.test(keyTrimmed) ? 'Paste the whole T3 secret key: one long string, no spaces.' : null
  const canSubmit = method === 'login' ? !loginProblem : !keyProblem

  const submit = async () => {
    const problem = method === 'login' ? loginProblem : keyProblem
    if (problem) {
      setError(problem)
      return
    }
    const body: MetrcConnectRequest =
      method === 'login'
        ? {
            metrcLogin: {
              username: username.trim(),
              password,
              hostname,
              ...(hostNeedsEmail(hostname) ? { email: email.trim() } : {}),
              ...(hostNeedsOtpSeed(hostname) ? { otpSeed: otpSeed.replace(/\s+/g, '') } : {}),
            },
            mode,
          }
        : { apiKey: keyTrimmed, mode }
    setBusy(true)
    setError(null)
    const r = await connectMetrc(body)
    setBusy(false)
    // Whatever happened, the password does not stay in memory longer than the request.
    setPassword('')
    if (!r.ok) {
      setError(r.message)
      return
    }
    setApiKey('')
    if (inline && r.data.warnings.length === 0) {
      onConnected(r.data)
      return
    }
    setDone({ status: r.data, warnings: r.data.warnings })
  }

  if (done) {
    const c = done.status.connection
    return (
      <div className="space-y-3">
        <Notice tone="green">
          <p className="font-bold flex items-center gap-2">
            <Check className="h-4 w-4" /> Metrc is connected
          </p>
          {c && (
            <p className="text-xs mt-1">
              {c.username ? `${c.username} on ${c.hostname ?? 'Metrc'}` : 'Key accepted'} · {c.licenses.length} licence{c.licenses.length === 1 ? '' : 's'} · {c.mode}
            </p>
          )}
        </Notice>
        {done.warnings.map((w) => (
          <Notice key={w} tone="amber">
            {w}
          </Notice>
        ))}
        <Button block onClick={() => onConnected(done.status)}>
          {inline ? 'Done' : 'Start picking'} <ArrowRight className="h-5 w-5" />
        </Button>
      </div>
    )
  }

  const showEmail = hostNeedsEmail(hostname)
  const showOtp = hostNeedsOtpSeed(hostname)
  const canConnectHere = status.canManage && status.selfServeAvailable

  return (
    <div className="space-y-4">
      {!inline && (
        <div>
          <h2 className="text-subhead flex items-center gap-2">
            {method === 'login' ? <LogIn className="h-5 w-5 text-emerald-600" /> : <KeyRound className="h-5 w-5 text-emerald-600" />} Connect your Metrc first
          </h2>
          <p className="text-sm text-gray-600 mt-1">
            The picker checks every case you scan against your facility's Metrc, through Track &amp; Trace Tools (T3). Your company isn't connected yet.{' '}
            {method === 'login'
              ? 'Sign in with your Metrc login once; T3 turns it into a key, which is stored encrypted on the server and never on this device.'
              : "It takes one key, once; it's stored encrypted on the server and never on this device."}
          </p>
        </div>
      )}

      {canConnectHere &&
        (method === 'login' ? (
          <Notice tone="blue">
            Your Metrc username and password go straight to T3 over an encrypted connection, the same as signing in at dash.trackandtrace.tools. T3 keeps them encrypted and hands NeuroCann a key; NeuroCann never stores your password.
          </Notice>
        ) : (
          <ol className="space-y-2 text-sm text-gray-700">
            <li className="flex gap-2">
              <span className="font-bold text-gray-400 w-4 shrink-0">1</span>
              <span>
                Sign in to{' '}
                <a href={T3_DASHBOARD_URL} target="_blank" rel="noreferrer" className="font-bold text-emerald-700 inline-flex items-center gap-1">
                  T3 <ExternalLink className="h-3 w-3" />
                </a>{' '}
                with your <span className="font-bold">Metrc</span> username and password and make sure T3+ is active.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-bold text-gray-400 w-4 shrink-0">2</span>
              <span>
                Open{' '}
                <a href={T3_SECRET_KEY_URL} target="_blank" rel="noreferrer" className="font-bold text-emerald-700 inline-flex items-center gap-1">
                  Secret key <ExternalLink className="h-3 w-3" />
                </a>{' '}
                and generate one. It's tied to that Metrc login; changing the Metrc password invalidates it.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-bold text-gray-400 w-4 shrink-0">3</span>
              <span>Paste it below.</span>
            </li>
          </ol>
        ))}

      <WriterSeatNote status={status} />

      {status.canManage ? (
        status.selfServeAvailable ? (
          <form
            className="space-y-3"
            aria-label={method === 'login' ? 'Sign in with Metrc' : 'Connect with a T3 secret key'}
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            {method === 'login' ? (
              <>
                <Field label="Metrc state">
                  <Select
                    value={hostChoice}
                    onChange={(e) => {
                      setHostChoice(e.target.value)
                      setError(null)
                    }}
                  >
                    <option value="">Choose your state…</option>
                    {METRC_HOSTS.map((h) => (
                      <option key={h.hostname} value={h.hostname}>
                        {h.state} ({h.hostname})
                      </option>
                    ))}
                    <option value={OTHER_HOST}>Other Metrc host…</option>
                  </Select>
                </Field>
                {hostChoice === OTHER_HOST && (
                  <Field label="Metrc hostname">
                    <Input value={customHost} onChange={(e) => setCustomHost(e.target.value)} placeholder="xx.metrc.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="font-mono" />
                  </Field>
                )}
                <Field label="Metrc username">
                  <Input value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="username" spellCheck={false} />
                </Field>
                <Field label="Metrc password">
                  <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
                </Field>
                {showEmail && (
                  <Field label="Metrc login email" hint="Colorado asks for this as well.">
                    <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="email" />
                  </Field>
                )}
                {showOtp && (
                  <Field label="Authenticator seed" hint="Michigan: the secret your authenticator app was set up with, not today's 6-digit code.">
                    <Input value={otpSeed} onChange={(e) => setOtpSeed(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} className="font-mono" />
                  </Field>
                )}
              </>
            ) : (
              <Field label="T3 secret key">
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste the key"
                  className="font-mono"
                />
              </Field>
            )}
            <Field label="What this picker may do in Metrc" hint="Read-only still validates transfers against Metrc; nothing is submitted. Switch to live later from Settings → Metrc in NeuroCann.">
              <Select value={mode} onChange={(e) => setMode(e.target.value as T3Mode)}>
                <option value="read-only">Read-only (recommended to start)</option>
                <option value="live">Live: create real transfers</option>
              </Select>
            </Field>
            {error && <Notice tone="red">{error}</Notice>}
            <Button block type="submit" disabled={busy || !canSubmit}>
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : method === 'login' ? <LogIn className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
              {busy ? (method === 'login' ? 'Signing in to Metrc through T3…' : 'Checking the key with T3…') : method === 'login' ? 'Sign in with Metrc' : 'Connect Metrc'}
            </Button>
            {status.metrcLoginAvailable && (
              <button
                type="button"
                className="block w-full text-center text-sm font-bold text-emerald-700"
                onClick={() => {
                  setMethod(method === 'login' ? 'key' : 'login')
                  setError(null)
                }}
              >
                {method === 'login' ? 'Have a T3 secret key already? Paste it instead' : 'Sign in with your Metrc login instead'}
              </button>
            )}
          </form>
        ) : (
          <Notice tone="amber">This server can't store Metrc keys yet (METRC_CONNECTION_KEY is unset). Ask NeuroCann to enable self-serve connections.</Notice>
        )
      ) : (
        <Notice tone="blue">
          Only a director or admin can connect Metrc. Ask one to sign in here or in NeuroCann → Settings → Metrc, then check again.
        </Notice>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        <button type="button" onClick={onRecheck} className="text-sm font-bold text-gray-600 inline-flex items-center gap-1">
          <RefreshCw className="h-4 w-4" /> Check again
        </button>
        {inline ? (
          onCancel && (
            <button type="button" onClick={onCancel} className="text-sm text-gray-500">
              Cancel
            </button>
          )
        ) : (
          <button type="button" onClick={auth.logout} className="text-sm text-gray-500 inline-flex items-center gap-1">
            <LogOut className="h-4 w-4" /> {auth.email ? `Not ${auth.email}?` : 'Sign out'}
          </button>
        )}
      </div>
    </div>
  )
}

type InlineState =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'open'; status: MetrcConnectionStatus }

/**
 * Inline Metrc sign-in / key-connect panel for Settings and Review, so a
 * director already mid-order can connect Metrc without reloading or leaving
 * the picker.
 */
export function InlineMetrcConnect({ onConnected }: { onConnected: () => void }) {
  const [state, setState] = useState<InlineState>({ kind: 'closed' })

  const open = () => {
    setState({ kind: 'loading' })
    void fetchMetrcConnection().then((r) => {
      if (!r.ok) {
        setState({ kind: 'error', message: r.message })
        return
      }
      if (r.data.connected) {
        setState({ kind: 'closed' })
        onConnected()
        return
      }
      setState({ kind: 'open', status: r.data })
    })
  }

  if (state.kind === 'closed') {
    return (
      <Button block onClick={open}>
        <LogIn className="h-5 w-5" /> Connect Metrc
      </Button>
    )
  }

  if (state.kind === 'loading') {
    return (
      <p className="text-xs text-gray-500 flex items-center gap-2 py-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading Metrc sign-in…
      </p>
    )
  }

  if (state.kind === 'error') {
    return (
      <div className="space-y-2">
        <Notice tone="amber">{state.message}</Notice>
        <div className="flex gap-2">
          <Button block variant="secondary" onClick={open}>
            Try again
          </Button>
          <Button variant="secondary" onClick={() => setState({ kind: 'closed' })}>
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
      <ConnectPanel
        status={state.status}
        inline
        onRecheck={open}
        onCancel={() => setState({ kind: 'closed' })}
        onConnected={() => {
          setState({ kind: 'closed' })
          onConnected()
        }}
      />
    </div>
  )
}
