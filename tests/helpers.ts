/** Shared Playwright helpers for driving the app's UI. */
import { expect, type Page } from '@playwright/test';

/** Open the Options panel (if closed) and pick Simple or Professional. */
export async function setLevel(page: Page, level: 'simple' | 'pro'): Promise<void> {
  if (await page.locator('#opts').isHidden()) await page.locator('#opt-btn').click();
  await page.locator(`label:has(input[name=level][value=${level}])`).click();
}

export async function closeOptions(page: Page): Promise<void> {
  if (await page.locator('#opts').isVisible()) await page.keyboard.press('Escape');
}

/** Professional → Run on: auto | webgpu | wasm. */
export async function setBackend(page: Page, backend: string): Promise<void> {
  await setLevel(page, 'pro');
  await page.locator('#p-backend').selectOption(backend);
  await closeOptions(page);
}

/** Choose a file on the Add page and wait until the page has read its length. */
export async function chooseFile(page: Page, path: string, name: string, clock: string): Promise<void> {
  await page.locator('#file').setInputFiles(path);
  await expect(page.locator('#chip-nm')).toHaveText(name);
  await expect(page.locator('#chip-mt')).toContainText(clock);
}

/** Open the Compare dialog through Options → Professional → Tools. */
export async function openCompare(page: Page): Promise<void> {
  await setLevel(page, 'pro');
  await page.locator('#tool-compare').click();
  await expect(page.locator('#compare')).toBeVisible();
}

export interface ZipEntry {
  name: string;
  size: number;
}

/** List the entries of a stored ZIP through its central directory. */
export function listZip(buf: Buffer): ZipEntry[] {
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('not a zip (no end record)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    out.push({ name: buf.toString('utf8', p + 46, p + 46 + nameLen), size });
    p += 46 + nameLen;
  }
  return out;
}

/** A silent mono 8 kHz 16-bit WAV of the given length (small file, long duration). */
export function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const data = seconds * rate * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}
