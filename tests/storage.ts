/**
 * Test support for the durable suggestion store.
 *
 * The plugin persists through `ctx.storageDomain.open(spec)`, which
 * `@deepseek-ai/dsh-base` provides in every real profile. Unit tests need the
 * same seam without booting a storage backend, so this module installs a
 * minimal in-memory `storageDomain` service whose `open` returns a domain with
 * the `table(name)` face the plugin uses (`get` / `put` / `delete`).
 *
 * The double is deliberately shallow: it reproduces the contract the plugin
 * depends on (keyed whole-value records) and nothing else, so a test that
 * reaches for behaviour the real domain does not have fails here first.
 * @module tests/storage
 */
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { SuggestPromptStorageRecord } from '../src/domain.ts'

/** One in-memory table of whole-value records keyed by string. */
export interface FakeTable {
  get(key: string): unknown
  keys(): string[]
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
}

/** The in-memory store a test can inspect after the plugin has written. */
export interface FakeStorageDomain {
  /** The `sessions` table, keyed by session id. */
  table(name: string): FakeTable
  /** Every record written, for assertions. */
  readonly records: Map<string, SuggestPromptStorageRecord>
  /** Count of `put` calls, to assert a write did (or did not) happen. */
  puts: number
  /** Count of `delete` calls, to assert a stale record was retired. */
  deletes: number
  /** Count of successful `open` calls, to assert a reload reopened the domain. */
  readonly opens: number
  /** Count of `close` calls, to assert the plugin released its handle. */
  readonly closes: number
  /** Whether the domain is currently open. */
  readonly opened: boolean
  /** Reserve the domain, rejecting a second open like the real facility. */
  open(): Promise<void>
  /** Close the domain the way the real facility's handle does. */
  close(): Promise<void>
  /** Reject every `put` when set — the store-failure path. */
  failWrites?: Error
}

/**
 * Create an in-memory suggestion domain double.
 * @returns the fake domain plus its inspection surface.
 */
export function createFakeDomain(): FakeStorageDomain {
  const records = new Map<string, SuggestPromptStorageRecord>()
  const state = {
    records,
    puts: 0,
    deletes: 0,
    opens: 0,
    closes: 0,
    opened: false,
    failWrites: undefined as Error | undefined,
  }
  const table: FakeTable = {
    get: (key: string) => records.get(key),
    keys: () => [...records.keys()],
    put: async (key: string, value: unknown) => {
      if (state.failWrites !== undefined) throw state.failWrites
      state.puts += 1
      records.set(key, value as SuggestPromptStorageRecord)
    },
    delete: async (key: string) => {
      state.deletes += 1
      return records.delete(key)
    },
  }
  return {
    table: (name: string) => {
      if (name !== 'sessions') throw new Error(`unexpected table ${name}`)
      return table
    },
    get records() {
      return records
    },
    get puts() {
      return state.puts
    },
    set puts(value: number) {
      state.puts = value
    },
    get deletes() {
      return state.deletes
    },
    set deletes(value: number) {
      state.deletes = value
    },
    get opens() {
      return state.opens
    },
    get closes() {
      return state.closes
    },
    get opened() {
      return state.opened
    },
    open: async () => {
      if (state.opened) throw Object.assign(new Error('already-open'), { code: 'already-open' })
      state.opened = true
      state.opens += 1
    },
    close: async () => {
      state.opened = false
      state.closes += 1
    },
    get failWrites() {
      return state.failWrites
    },
    set failWrites(value: Error | undefined) {
      state.failWrites = value
    },
  }
}

/**
 * Install the in-memory domain as `ctx.storageDomain`, so the plugin's
 * `open(spec)` resolves to {@link createFakeDomain}.
 *
 * The service is registered on the plugin's own context: the plugin declares
 * `storageDomain` in its inject list, so a test that mounts it through the
 * loader must provide the service before the plugin activates.
 * @param ctx - the context the plugin will be mounted on.
 * @param domain - the fake to serve, already created by the caller so the test
 *   keeps a handle for assertions.
 */
export function installFakeStorage(ctx: Context, domain: FakeStorageDomain): void {
  ctx.provide('storageDomain', {
    async open() {
      // The real facility reserves a domain name until its handle closes; an
      // unclosed handle from a previous mount makes the next `open` reject.
      await domain.open()
      return domain
    },
    get() {
      return domain.opened ? domain : undefined
    },
  } as never)
}

/**
 * Mount the host session services a bench needs, in `dsh >= 0.3.0` order:
 * `ctx.sessionData` must exist before the Session Store (whose kernel states
 * register on it) and before `SessionProjectionRegistry` (which injects it).
 * `LlmRuntime` comes first only because the plugin injects `llm`.
 */
export async function mountSessionBench(ctx: Context): Promise<void> {
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
}

/**
 * Create an independent in-memory Session for pure fold / generation tests.
 * `0.3.0` removed `Session.create`; the fixture constructs its data through
 * the `sessionData` provider and publishes no `session/*` events.
 * @param ctx - context that owns the memory provider (mounted here if absent).
 * @param id - explicit session id.
 */
export async function createFixtureSession(ctx: Context, id: SessionId): Promise<Session> {
  if (ctx.get('sessionData') === undefined) await ctx.plugin(MemorySessionDataService)
  // The Store registers the kernel `requestHeader` state on `sessionData`;
  // without it an independent Session has no route for generation to inherit.
  if (ctx.get('sessions') === undefined) await ctx.plugin(SessionStore)
  return createUnpublishedSession(ctx, { id })
}

/**
 * Publish a Session through the real Store lifecycle, so its appends emit the
 * `session/event` the mounted plugin listens to. Replaces `ctx.sessions.create`.
 * @param ctx - context with `SessionStore` and `sessionData` mounted.
 * @param id - explicit session id.
 */
export function createBenchSession(ctx: Context, id: SessionId): Promise<Session> {
  return createLiveSession(ctx, { id })
}

export { MemorySessionDataService, SessionStore, SessionProjectionRegistry }
