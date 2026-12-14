/**
 * Full browser e2e for dsh-suggest-prompt through the REAL dsh CLI chain:
 *
 *   1.  an isolated $DSH_HOME is created (never touches the user's ~/.dsh);
 *   2.  `dsh plugin --profile web add <this repo>` installs the bundle
 *       (reconcilePlugins appends it to the profile's bundles list);
 *   3.  `dsh web --port <free> --no-open` is spawned against that home;
 *   4.  Playwright drives the WebUI: walks the first-run onboarding to store
 *       the DeepSeek key, connects a workspace, sets the suggestion model to
 *       DeepSeek Flash on the "建议提示词" card of the sidebar's 插件 page (its
 *       detail page, reached through `plugins.item` — no settings dialog), then
 *       sends a math question and asserts that a ghost next-prompt suggestion
 *       appears in the composer after the agent finishes.
 *   5.  It then asserts the two composer regressions stay fixed: the native
 *       placeholder is hidden while a suggestion shows (no double ghost text),
 *       and Tab adopts the suggestion into the draft.
 *
 * The `DEEPSEEK_API_KEY` env var is used both to gate the suite
 * (`skipIf(!DEEPSEEK_API_KEY)`) and as the value typed into the onboarding
 * dialog — it is deliberately NOT forwarded to the spawned `dsh web`, so the
 * first-run credential step mounts and we exercise the real UI path.
 *
 * Targets `dsh >= 0.2.0-rc.2`, whose composer is a Lexical `contenteditable`
 * host (not a `<textarea>`) and whose plugin settings surface is the sidebar's
 * 插件 panel (`plugins.item` / `plugins.bundle.config` slot contributions), not a
 * settings-dialog tab.
 *
 * Run: `pnpm test:e2e` (requires a real DEEPSEEK_API_KEY; skipped otherwise).
 * Excluded from the default `pnpm test` via vitest.e2e.config.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  composerEditor, probeFreePort, resolvePnpmBinDir, saveFailureShot, setSuggestionModel, waitForReadyLine,
} from './helpers.ts'

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/**
 * Walk the first-run onboarding to store the DeepSeek credential through the UI.
 *
 * Dialog titles are asserted by their copy: the preview notice is 预览版说明
 * (`welcomeTitle`, previously 内测声明). Since `dsh 0.2.1`, the credential form is
 * no longer the second step — an interstitial 开始使用 chooser (`startTitle`) now
 * offers 登录 / 添加 API Key and must be answered first, and only then does
 * 添加一个 API Key 开始使用 (`onboardingTitle`) mount. These strings live in the
 * harness's `ui-settings-models` locale dictionary and move with its releases.
 */
async function configureKeyThroughOnboarding(page: Page, apiKey: string): Promise<void> {
  const welcome = page.getByRole('dialog', { name: '预览版说明' })
  await welcome.waitFor({ timeout: 30_000 })
  await welcome.getByRole('button', { name: '继续' }).click()
  await welcome.waitFor({ state: 'detached', timeout: 15_000 })

  // Interstitial sign-in chooser. It is absent on harness builds that go
  // straight from the notice to the credential form, so tolerate its absence.
  const chooser = page.getByRole('dialog', { name: '开始使用' })
  const chooserAppeared = await chooser
    .waitFor({ timeout: 15_000 })
    .then(() => true, () => false)
  if (chooserAppeared) {
    await chooser.getByRole('button', { name: '添加 API Key' }).click()
  }

  const credentialStep = page.getByRole('dialog', { name: '添加一个 API Key 开始使用' })
  await credentialStep.waitFor({ timeout: 15_000 })
  const keyInput = credentialStep.getByLabel('API 密钥', { exact: true })
  await keyInput.waitFor({ timeout: 10_000 })
  await keyInput.fill(apiKey)
  await credentialStep.getByRole('button', { name: '保存并继续' }).click()
  await credentialStep.waitFor({ state: 'detached', timeout: 15_000 })
}

/**
 * Connect a fresh workspace through the in-browser browse directory picker so
 * the composer textarea unlocks from its inert workspace-trigger state. A cold
 * world with no listed workspace opens the picker directly (see
 * WorkspacePickFlow.addIsTheOnlyEntry in dsh-ui-workspace).
 */
async function connectWorkspace(page: Page, root: string, name = 'workspace'): Promise<void> {
  mkdirSync(join(root, name), { recursive: true })
  // A cold world with no listed workspace opens the in-browser browse
  // directory picker directly (see WorkspacePickFlow.addIsTheOnlyEntry in
  // dsh-ui-workspace), so the picker dialog appears right after the click.
  await page.getByRole('button', { name: '选择工作区' }).click()
  const dialog = page.getByRole('dialog', { name: '选择工作区目录' })
  await dialog.waitFor({ timeout: 15_000 })
  await dialog.getByRole('button', { name: '编辑路径' }).click()
  const pathInput = dialog.getByRole('textbox', { name: '编辑路径' })
  await pathInput.fill(join(root, name))
  await pathInput.press('Enter')
  await dialog.getByRole('button', { name: '打开', exact: true }).click()
  // The pick connects the workspace: the inert workspace-trigger becomes a live
  // composer editor. `dsh >= 0.2.0` renders a contenteditable host rather than a
  // textarea, so the editor layer's own marker identifies it.
  await composerEditor(page).waitFor({ timeout: 15_000 })
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('suggest-prompt browser e2e (real dsh CLI)', () => {
  let child: ChildProcess
  let home: string
  let baseUrl: string
  let browser: Browser
  let page: Page
  const pageErrors: string[] = []
  // Browser console errors — a crashed React tree leaves no host log, so this
  // captures the frontend bundle's own voice for a failing ghost assertion.
  const consoleErrors: string[] = []
  // The spawned `dsh web`'s own output (stdout+stderr), printed on failure so
  // a ghost timeout reveals whether generation errored or was silently skipped.
  const webLog: string[] = []

  beforeAll(async () => {
    // Isolated world: never touches the real ~/.dsh.
    home = mkdtempSync(join(tmpdir(), 'dsh-suggest-e2e-'))
    // dsh manages a profile's plugins with `pnpm` resolved from PATH. The
    // vitest process is launched by `pnpm run`, which pins PATH to this repo's
    // package-manager (pnpm@9) — and pnpm 9 rejects adding to a workspace
    // root. Prepend a pnpm ≥10 bin dir so dsh's pnpm installs cleanly.
    const spawnEnv = { ...process.env, DSH_HOME: home }
    const pnpmBin = resolvePnpmBinDir()
    if (pnpmBin !== '') spawnEnv.PATH = `${pnpmBin}:${spawnEnv.PATH ?? ''}`
    // Install the bundle into a fresh profile via the real dsh CLI.
    const install = spawn('dsh', ['plugin', '--profile', 'web', 'add', REPO_ROOT], {
      cwd: home,
      env: spawnEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const installOut: string[] = []
    install.stdout?.on('data', chunk => installOut.push(chunk.toString()))
    install.stderr?.on('data', chunk => installOut.push(chunk.toString()))
    const code = await new Promise<number | null>(resolve => install.on('exit', resolve))
    if (code !== 0) {
      throw new Error(`dsh plugin add failed (exit ${code}):\n${installOut.join('')}`)
    }

    const port = await probeFreePort()
    // Deliberately drop the key so the first-run credential step mounts and
    // the test types it through the UI (the step the user asked to exercise).
    delete spawnEnv.DEEPSEEK_API_KEY
    child = spawn('dsh', [
      'web',
      // The shipped `directory-picker` row is `-auto` → native OS chooser on
      // a loopback bind, which a Playwright page cannot drive. The overlay
      // appends a test-only trusted host so it resolves the in-browser browse
      // picker (mirrors harness apps/web/tests/pin-browse-picker.overlay.yml).
      // `--patch` must lead the web-app flags: the launcher consumes it only
      // before the first positional/unknown option (enablePositionalOptions).
      '--patch', fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      '--no-open', '--host', '127.0.0.1', '--port', String(port),
    ], {
      cwd: home,
      env: spawnEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', chunk => webLog.push(chunk.toString()))
    child.stderr?.on('data', chunk => webLog.push(chunk.toString()))
    baseUrl = await waitForReadyLine(child)

    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
    page.on('pageerror', error => pageErrors.push(String(error)))
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(`${message.type()}: ${message.text()}`)
    })
    await page.goto(baseUrl, { waitUntil: 'load' })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    if (child !== undefined && child.exitCode === null) {
      const gone = new Promise<void>(resolve => child.once('exit', () => resolve()))
      child.kill('SIGTERM')
      await Promise.race([gone, new Promise(resolve => setTimeout(resolve, 10_000).unref())])
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    if (home !== undefined) rmSync(home, { recursive: true, force: true })
  })

  it('suggests a next prompt after the assistant answers a math question', async () => {
    onTestFailed(async () => {
      // Failure evidence: a screenshot + page-state JSON, plus the frontend's
      // own errors and the host's stdout/stderr — together they distinguish a
      // crashed React tree, a generation error, and a silently skipped turn.
      await saveFailureShot(page, 'suggest-e2e').catch((error: unknown) => {
        console.error(`--- saveFailureShot failed: ${String(error)} ---`)
      })
      console.error(`--- browser console errors (${consoleErrors.length}) ---`)
      for (const line of consoleErrors) console.error(line)
      console.error(`--- page errors (${pageErrors.length}) ---`)
      for (const line of pageErrors) console.error(line)
      const hostLog = webLog.join('').split('\n').filter(Boolean)
      console.error(`--- dsh web log tail (${hostLog.length} lines) ---\n${hostLog.slice(-80).join('\n')}`)
      // Split the generation half from the browser half: a stored record with
      // no ghost means the overlay/poll path; no record means the auxiliary
      // call or its config never landed.
      const storeDir = join(home, 'storages', 'suggest_prompt', 'sessions')
      const routeProbe = await page.evaluate(async () => {
        const response = await fetch('/api/suggest-prompt', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: 'route-probe' }),
        })
        return `${response.status} ${await response.text()}`
      })
      console.error(`--- read route liveness: ${routeProbe}`)
      try {
        const state = await page.evaluate(() => ({
          bodyTail: (document.body.innerText ?? '').slice(-1800),
          composer: document.querySelector('[data-composer-card]')?.outerHTML.slice(0, 900) ?? null,
          buttons: [...document.querySelectorAll('button')]
            .map(button => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim())
            .filter(Boolean).slice(-30),
        }))
        console.error(`--- page state ---\n${JSON.stringify(state, null, 2)}`)
      } catch (error) {
        console.error(`--- no page state: ${String(error)} ---`)
      }
      try {
        const files = readdirSync(storeDir)
        console.error(`--- suggestion store (${files.length} records) ---`)
        for (const file of files) {
          const record = readFileSync(join(storeDir, file), 'utf8')
          console.error(file, record)
          const served = await page.evaluate(async (id) => {
            const response = await fetch('/api/suggest-prompt', {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId: id }),
            })
            return `${response.status} ${await response.text()}`
          }, file.replace(/\.json$/, ''))
          console.error(`--- read route for ${file}: ${served}`)
        }
      } catch (error) {
        console.error(`--- no suggestion store: ${String(error)} ---`)
      }
      try {
        const patch = readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8').split('\n')
        const at = patch.findIndex(line => line.includes('@studyzy/dsh-suggest-prompt'))
        console.error(`--- configured entry ---\n${patch.slice(at, at + 16).join('\n')}`)
      } catch (error) {
        console.error(`--- no profile patch: ${String(error)} ---`)
      }
    })
    const apiKey = process.env.DEEPSEEK_API_KEY as string

    // First-run onboarding: store the DeepSeek key through the UI.
    await configureKeyThroughOnboarding(page, apiKey)

    // Connect a workspace so the composer unlocks (before a pick, the composer is
    // an inert workspace trigger).
    await connectWorkspace(page, home)
    const input = composerEditor(page)
    await input.waitFor({ timeout: 15_000 })

    // Route the suggestion model to DeepSeek Flash (deepseek-flash). The
    // default `deepseek-official` catalog kept V4.1 Flash + V4 Pro only since
    // dsh 0.1.6-alpha.2 (V4 Flash defaults were removed), and the GUI select
    // requires catalog membership — pick an id the dropdown actually lists.
    await setSuggestionModel(page, 'deepseek-official', 'deepseek-flash')

    // Ask a math question. The base layer's default agent model is already
    // deepseek-official/deepseek-v4-flash, so the agent answers with real API.
    // A contenteditable host has no `.fill()`; type into it and submit.
    await input.click()
    await page.keyboard.type('出一道小学数学题给我')
    await page.keyboard.press('Enter')

    // The ghost suggestion renders only after the turn completes (agent idle)
    // and the suggestion generation returns. `[data-suggest-prompt-ghost]` is
    // the suggestion's surface marker; assert its text is non-empty.
    const ghost = page.locator('[data-suggest-prompt-ghost] .dsh-suggest-prompt-ghost')
    await ghost.waitFor({ timeout: 180_000 })
    const text = await ghost.textContent()
    expect(text?.trim().length).toBeGreaterThan(0)

    // The native placeholder must NOT be visible underneath the ghost: painting
    // both on the same text origin is the duplicate-ghost regression this
    // suite guards (`dsh >= 0.2.0` renders the placeholder as a real element,
    // so hiding it is a CSS rule rather than a ::placeholder pseudo-element).
    // Asserted with a plain visibility read rather than a matcher, since this
    // suite's `expect` is vitest's, not @playwright/test's.
    const placeholder = page.locator('[data-composer-card] [data-composer-placeholder]')
    if (await placeholder.count() > 0) {
      expect(await placeholder.first().isVisible()).toBe(false)
    }

    // Tab adopts the suggestion into the draft. This is the accept-path
    // regression guard: focus detection must recognize the contenteditable
    // composer, not only a textarea.
    await input.click()
    await page.keyboard.press('Tab')
    await expect
      .poll(async () => (await input.textContent())?.trim() ?? '', { timeout: 10_000 })
      .toContain(text?.trim() ?? '\u0000')

    expect(pageErrors).toEqual([])
  }, 240_000)
})
