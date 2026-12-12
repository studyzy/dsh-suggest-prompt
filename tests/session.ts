/**
 * Test double for the `dsh >= 0.3` session runtime.
 *
 * `dsh 0.3` moved the concrete `Session`/`SessionStore` implementations out of
 * `@deepseek-ai/dsh-session` (which now exports them as TYPES only) into
 * `@deepseek-ai/dsh-session-store`, a package this plugin deliberately does not
 * depend on: the host profile owns the store, and a bundle only ever sees it as
 * `ctx.sessions`. The unit lane has to run the host half without that profile,
 * so it provides the narrow face the plugin and the folds actually touch:
 *
 * - `createTestSession()` / `ctx.sessions.create()` — an append-only event log
 *   with contiguous `seq`s, deep-frozen events, and the `session/event`
 *   publication the ingestion tests listen for;
 * - `ctx.sessionProjections` — the eager registry reduced to the read faces the
 *   suite pins (`register()`, the deprecated `stateOf(session, key)`, and the
 *   client-visible `snapshot()`), folding on demand instead of driving cells.
 *
 * The doubles are deliberately shallow: they reproduce the contract the plugin
 * depends on and nothing else, so a test that reaches for behaviour the real
 * runtime does not have fails here first. Both are registered as real Cordis
 * services (not `ctx.provide` stubs) so loader composition mounts them exactly
 * the way a profile mounts the upstream ones.
 * @module tests/session
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'

/** Minimum wall-clock stamp carried by every appended event, as the runtime does. */
type Millis = number

/** Options accepted when a bare session (no store) is created. */
export interface TestSessionOptions {
  /** Context that receives `session/event`; omitted for pure fold tests. */
  readonly ctx?: Context
  /** Route the session already logged, for `requestHeader()` fallback. */
  readonly route?: { readonly provider: string; readonly model: string }
}

/** The subset of `Session` the suite and the plugin's folds actually use. */
export interface TestSession {
  readonly id: SessionId
  readonly header: { readonly version: number; readonly id: SessionId; readonly createdAt: Millis }
  readonly inheritedEventCount: number
  /** Log length, i.e. the seq the next append will take. */
  readonly seq: number
  append(type: string, data: unknown, opts?: { readonly surfaceOp?: unknown }): SessionEvent
  snapshotEvents(from?: number, to?: number): readonly SessionEvent[]
  requestHeader(): { readonly config: { readonly provider: string; readonly model: string } } | undefined
}

/** Recursively freeze one event graph, matching the runtime's immutability. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}

/**
 * Create one standalone in-memory session.
 *
 * Typed as the real {@link Session} so call sites need no cast; the runtime
 * object is only the {@link TestSession} face, so a test that reaches for a
 * member it does not model fails loudly at the call rather than getting a
 * silently different answer than the runtime would give.
 * @param id - raw session id (branded by {@link SessionId}).
 * @param options - publication context and pre-logged route.
 * @returns the session double, typed as a live session.
 */
export function createTestSession(id: string | SessionId, options: TestSessionOptions = {}): Session {
  return buildTestSession(id, options) as unknown as Session
}

/** Build the modelled subset behind a {@link createTestSession} cast. */
function buildTestSession(id: string | SessionId, options: TestSessionOptions): TestSession {
  const sessionId = typeof id === 'string' ? SessionId(id) : id
  const events: SessionEvent[] = []
  const createdAt = Date.now()
  let loggedRoute = options.route
  const header = Object.freeze({ version: 1, id: sessionId, createdAt })

  const session: TestSession = {
    id: sessionId,
    header,
    inheritedEventCount: 0,
    get seq() {
      return events.length
    },
    append(type: string, data: unknown, opts?: { readonly surfaceOp?: unknown }): SessionEvent {
      const event = {
        type,
        seq: events.length,
        time: Date.now(),
        data,
        ...(opts?.surfaceOp === undefined ? {} : { surfaceOp: opts.surfaceOp }),
      } as unknown as SessionEvent
      deepFreeze(event)
      events.push(event)
      if (type === 'request/header') {
        const headerData = data as { header?: { config?: { provider?: string; model?: string } } }
        const config = headerData.header?.config
        if (config?.provider !== undefined && config.model !== undefined) {
          loggedRoute = { provider: config.provider, model: config.model }
        }
      }
      options.ctx?.emit('session/event', session as unknown as Session, event)
      return event
    },
    snapshotEvents(from = 0, to = events.length - 1): readonly SessionEvent[] {
      return Object.freeze(events.slice(from, to + 1))
    },
    requestHeader() {
      return loggedRoute === undefined ? undefined : { config: loggedRoute }
    },
  }
  return session
}

/**
 * In-memory `ctx.sessions` service: creates, holds, and returns sessions.
 *
 * `create()` is a test-lane convenience standing in for the profile's
 * `prepare()` + `enter()` + `announce()` composition (which is what makes a
 * session live and appendable in `0.3`); the suite drives events directly, so
 * the two halves are fused here. `get()` is the real read face the plugin's
 * routes use.
 */
export class TestSessionStore extends Service {
  private readonly owned = new Map<string, Session>()

  /**
   * Install the store as `ctx.sessions`.
   * @param ctx - owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'sessions')
  }

  /**
   * Create and register one session.
   * @param id - the session id.
   * @returns the live session.
   */
  create(id: SessionId): Session {
    const key = String(id)
    if (this.owned.has(key)) throw new Error(`duplicate session id "${key}"`)
    const session = createTestSession(id, { ctx: this.ctx })
    this.owned.set(key, session)
    return session
  }

  /**
   * Look up a live session.
   * @param id - the session id.
   * @returns the session, or undefined.
   */
  get(id: SessionId): Session | undefined {
    return this.owned.get(String(id))
  }

  /** @returns every live session, in creation order. */
  list(): Session[] {
    return [...this.owned.values()]
  }
}

/** One registered projection unit, in the shape the plugin registers. */
interface ProjectionUnit {
  readonly key: string
  init(header: unknown, inheritedEventCount: number): unknown
  apply(state: unknown, event: SessionEvent): unknown
  /** Present only for client-visible units. */
  readonly wire?: unknown
}

/** The handle an awaited {@link TestSessionProjections.register} resolves to. */
export interface TestProjectionHandle {
  stateOf(session: Session): unknown
  readerFor(session: Session): () => unknown
  dispose(): Promise<void>
}

/**
 * `ctx.sessionProjections` double: registration plus the suite's read faces.
 *
 * The real registry drives each unit eagerly over committed events and caches
 * per-session cells; these folds are pure, so folding the same events on demand
 * is observationally identical for the assertions the suite makes (both units
 * are host-only and cheap). `snapshot()` still honours the rule the suite pins:
 * a unit appears there only when it declares a `wire` view.
 */
export class TestSessionProjections extends Service {
  private readonly units = new Map<string, ProjectionUnit>()

  /**
   * Install the registry as `ctx.sessionProjections`.
   * @param ctx - owning Cordis context.
   */
  constructor(ctx: Context) {
    super(ctx, 'sessionProjections')
  }

  /**
   * Register one fold unit.
   * @param unit - the definition, exactly as the plugin declares it.
   * @returns the handle whose `stateOf()` reads the fold.
   */
  async register(unit: ProjectionUnit): Promise<TestProjectionHandle> {
    this.units.set(unit.key, unit)
    const fold = (session: Session): unknown => this.fold(unit, session)
    return {
      stateOf: fold,
      readerFor: (session: Session) => () => fold(session),
      dispose: async () => { this.units.delete(unit.key) },
    }
  }

  /**
   * The deprecated registry-level read (`0.2.2`+, typed `unknown`).
   * @param session - session whose committed events are folded.
   * @param key - registered projection key.
   * @returns the fold state.
   */
  stateOf(session: Session, key: string): unknown {
    const unit = this.units.get(key)
    if (unit === undefined) throw new Error(`no projection registered for key "${key}"`)
    return this.fold(unit, session)
  }

  /**
   * Client-visible values only, keyed by unit.
   * @param session - session to snapshot.
   * @returns the snapshot; `values` is empty when no unit declares a view.
   */
  snapshot(session: Session): { readonly values: Record<string, unknown> } {
    const values: Record<string, unknown> = {}
    for (const unit of this.units.values()) {
      if (unit.wire !== undefined) values[unit.key] = this.fold(unit, session)
    }
    return { values }
  }

  /** Change-feed subscription: nothing is driven, so it never fires. */
  onChanged(): () => void {
    return () => undefined
  }

  /** Event-level change feed: same reasoning as {@link onChanged}. */
  onEventChanged(): () => void {
    return () => undefined
  }

  /** Fold every committed event of one session through one unit. */
  private fold(unit: ProjectionUnit, session: Session): unknown {
    const view = session as unknown as TestSession
    let state = unit.init(view.header, view.inheritedEventCount)
    for (const event of view.snapshotEvents()) state = unit.apply(state, event)
    return state
  }
}
