import { appendFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type AuthDiagnosticRecord = Record<string, string | number | boolean | undefined>;

let sharedWriter: { directory: string; writer: ReturnType<typeof createAuthDiagnosticWriter> } | undefined;
const WARNING_INTERVAL_MS = 60_000;
let lastWarningAt = 0;

export function getAuthDiagnosticWriter() {
  const directory =
    process.env.AUTH_DIAGNOSTICS_DIRECTORY ??
    (process.env.NODE_ENV === 'production'
      ? '/app/data/auth-diagnostics'
      : resolve(process.cwd(), 'data/auth-diagnostics'));
  if (!sharedWriter || sharedWriter.directory !== directory) {
    sharedWriter = { directory, writer: createAuthDiagnosticWriter({ directory }) };
  }
  return sharedWriter.writer;
}

export function warnAuthDiagnosticWriteFailure(log: { warn: (fields: object) => void }) {
  const now = Date.now();
  if (now - lastWarningAt < WARNING_INTERVAL_MS) return;
  lastWarningAt = now;
  log.warn({ event: 'auth_diagnostic_write_failed' });
}

const MAX_RECORDS = 200;
const MAX_QUEUE_BYTES = 256 * 1024;
const DEFAULT_DAILY_LIMIT_BYTES = 10 * 1024 * 1024;
const RETENTION_DAYS = 7;

type WriterOptions = {
  directory: string;
  maxBytesPerDay?: number;
  now?: () => Date;
};

export function createAuthDiagnosticWriter({
  directory,
  maxBytesPerDay = DEFAULT_DAILY_LIMIT_BYTES,
  now = () => new Date()
}: WriterOptions) {
  let queue: AuthDiagnosticRecord[] = [];
  let pendingRecords = 0;
  let pendingBytes = 0;
  let writing = Promise.resolve();
  async function prune(currentDate: string) {
    const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const cutoff = new Date(`${currentDate}T00:00:00.000Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - (RETENTION_DAYS - 1));
    const oldestDate = cutoff.toISOString().slice(0, 10);

    await Promise.all(
      files
        .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .filter((name) => name.slice(0, 10) < oldestDate)
        .map((name) =>
          unlink(join(directory, name)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
          })
        )
    );
  }

  async function flush() {
    const batch = queue;
    queue = [];
    if (batch.length === 0) return;
    const batchBytes = batch.reduce(
      (total, record) => total + Buffer.byteLength(JSON.stringify(record)),
      0
    );

    const operation = writing.catch(() => undefined).then(async () => {
      await mkdir(directory, { recursive: true });
      const date = now().toISOString().slice(0, 10);
      await prune(date);
      const path = join(directory, `${date}.jsonl`);
      const contents = batch.map((record) => JSON.stringify(record)).join('\n') + '\n';
      const currentSize = await stat(path).then((value) => value.size).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return 0;
        throw error;
      });
      if (currentSize + Buffer.byteLength(contents) > maxBytesPerDay) {
        throw new Error('Auth diagnostic daily file limit exceeded');
      }
      await appendFile(path, contents, { encoding: 'utf8', flag: 'a' });
    });
    writing = operation;
    try {
      await operation;
    } finally {
      pendingRecords -= batch.length;
      pendingBytes -= batchBytes;
    }
  }

  return {
    async append(records: AuthDiagnosticRecord[]) {
      const size = records.reduce(
        (total, record) => total + Buffer.byteLength(JSON.stringify(record)),
        0
      );
      if (
        pendingRecords + records.length > MAX_RECORDS ||
        pendingBytes + size > MAX_QUEUE_BYTES
      ) {
        throw new Error('Auth diagnostic writer queue is full');
      }
      queue.push(...records);
      pendingRecords += records.length;
      pendingBytes += size;
      await flush();
    },
    async close() {
      await flush();
      await writing;
    }
  };
}
