import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createAuthDiagnosticWriter } from '../auth-diagnostic-writer.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'budget-auth-writer-'));
  directories.push(directory);
  return directory;
}

describe('auth diagnostic durable writer', () => {
  it('rejects memory queue overflow and remains usable for a later bounded batch', async () => {
    const directory = await temporaryDirectory();
    const writer = createAuthDiagnosticWriter({ directory });
    await expect(
      writer.append(
        Array.from({ length: 201 }, () => ({ event: 'page_loaded' }))
      )
    ).rejects.toThrow();
    await writer.append([{ event: 'page_loaded', sequence: 999 }]);
    await writer.close();
    const files = await readdir(directory);
    const records = (
      await readFile(
        join(directory, files.find((name) => name.endsWith('.jsonl')) ?? ''),
        'utf8'
      )
    )
      .trim()
      .split('\n');
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0])).toMatchObject({ sequence: 999 });
  });

  it('rejects UTF-8 bytes over the memory queue bound', async () => {
    const directory = await temporaryDirectory();
    const writer = createAuthDiagnosticWriter({ directory });
    await expect(
      writer.append([{ event: 'я'.repeat(140_000) }])
    ).rejects.toThrow();
    await writer.close();
    expect(await readdir(directory)).toEqual([]);
  });
  it('serializes parallel producers into complete JSONL records', async () => {
    const directory = await temporaryDirectory();
    const writer = createAuthDiagnosticWriter({
      directory,
      now: () => new Date('2026-12-12T12:00:00Z')
    });
    await Promise.all(
      Array.from({ length: 30 }, (_, sequence) =>
        writer.append([{ event: 'page_loaded', sequence }])
      )
    );
    await writer.close();
    const records = (
      await readFile(join(directory, '2026-12-12.jsonl'), 'utf8')
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(records).toHaveLength(30);
    expect(new Set(records.map((record) => record.sequence)).size).toBe(30);
  });

  it('keeps six previous UTC dates and preserves current files after restarting the writer', async () => {
    const directory = await temporaryDirectory();
    await writeFile(join(directory, '2026-12-05.jsonl'), '{}\n');
    await writeFile(join(directory, '2026-12-06.jsonl'), '{}\n');
    const first = createAuthDiagnosticWriter({
      directory,
      now: () => new Date('2026-12-12T23:59:59Z')
    });
    await first.append([{ event: 'before_restart' }]);
    await first.close();
    const restarted = createAuthDiagnosticWriter({
      directory,
      now: () => new Date('2026-12-12T23:59:59Z')
    });
    await restarted.append([{ event: 'after_restart' }]);
    await restarted.close();
    expect(await readdir(directory)).toEqual(
      expect.arrayContaining(['2026-12-06.jsonl', '2026-12-12.jsonl'])
    );
    expect(await readdir(directory)).not.toContain('2026-12-05.jsonl');
    expect(
      await readFile(join(directory, '2026-12-12.jsonl'), 'utf8')
    ).toContain('before_restart');
  });

  it('honors persisted daily size after restart and recovers when the UTC date changes', async () => {
    const directory = await temporaryDirectory();
    await writeFile(join(directory, '2026-12-12.jsonl'), '{}\n'.repeat(10));
    let now = new Date('2026-12-12T23:59:59Z');
    const writer = createAuthDiagnosticWriter({
      directory,
      maxBytesPerDay: 40,
      now: () => now
    });
    await expect(writer.append([{ event: 'limit' }])).rejects.toThrow();
    expect((await stat(join(directory, '2026-12-12.jsonl'))).size).toBe(30);
    now = new Date('2026-12-13T00:00:00Z');
    await expect(
      writer.append([{ event: 'new_day' }])
    ).resolves.toBeUndefined();
    await writer.close();
    expect(
      await readFile(join(directory, '2026-12-13.jsonl'), 'utf8')
    ).toContain('new_day');
  });
});
