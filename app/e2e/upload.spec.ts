import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Fork: uploads (main/files/): a file becomes a note of its own, its words read out, the original kept with it. */

async function launch() {
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: {
    ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: mkdtempSync(join(tmpdir(), 'yogurt-upload-')),
  } })
  const page = await app.firstWindow()
  await expect(page.getByTestId('home')).toBeVisible()
  return { app, page }
}
async function folderPage(page: Page) {
  const folder = await page.evaluate(async () => {
    const folder = (await window.yogurt.folders.create('Acme'))!
    window.yogurt.nav.go(`/folder/${folder.id}`)
    return folder
  })
  await expect(page.getByTestId('folder-title')).toHaveText('Acme')
  return folder
}

test('uploading a PDF in a folder makes a note there, with its words and the original', async () => {
  const { app, page } = await launch()
  try {
    const folder = await folderPage(page)
    await expect(page.getByRole('button', { name: 'New note', exact: true }).first()).toBeVisible()
    const file = join(mkdtempSync(join(tmpdir(), 'yogurt-upload-file-')), 'Acme_MSA.pdf')
    copyFileSync(join(import.meta.dirname, 'fixtures/agreement.pdf'), file)
    await page.getByTestId('file-upload-input').setInputFiles(file)
    // one file opens its note
    await expect(page.getByTestId('note-title')).toHaveText('Acme MSA')
    await expect(page.getByTestId('note-file')).toContainText('Acme_MSA.pdf')
    const id = await page.evaluate(async () => (await window.yogurt.nav.current()).slice('/note/'.length))
    expect(await page.evaluate(id => window.yogurt.folders.of(id), id)).toMatchObject([{ id: folder.id }])
    await expect(page.getByText('Term: 24 months')).toBeVisible()
  } finally { await app.close() }
})

test('a file attached in Ask becomes a note the conversation is about', async () => {
  const { app, page } = await launch()
  try {
    await page.evaluate(() => window.yogurt.nav.go('/chat'))
    await expect(page.getByTestId('ask-attach')).toBeEnabled()
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-upload-file-'))
    const file = join(dir, 'pricing.md')
    writeFileSync(file, '# Pricing\n\nGold tier is $40 a seat.')
    await page.locator('.ask-box [data-testid="file-upload-input"]').setInputFiles(file)
    await expect(page.getByTestId('ask-scope')).toContainText('pricing')
  } finally { await app.close() }
})
