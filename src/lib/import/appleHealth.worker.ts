// Parses an Apple Health export off the main thread (the XML can be 0.5 GB+).

import { iterateStream, readAppleHealthExport } from '@shared/apple-health-reader.ts';

export type WorkerIn = { file: File };
export type WorkerOut =
  | { type: 'progress'; bytesRead: number; totalBytes: number; xmlBytes: number }
  | { type: 'done'; batch: Awaited<ReturnType<typeof readAppleHealthExport>> }
  | { type: 'error'; message: string };

const ctx = self as unknown as { postMessage(msg: WorkerOut): void; onmessage: ((e: MessageEvent<WorkerIn>) => void) | null };

ctx.onmessage = async (e) => {
  try {
    const { file } = e.data;
    const batch = await readAppleHealthExport(iterateStream(file.stream()), file.size, (p) => ctx.postMessage({ type: 'progress', ...p }));
    ctx.postMessage({ type: 'done', batch });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
