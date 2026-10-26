// Reads an Apple Health export (.zip or bare export.xml) from a byte stream and parses it.
// Shared by the browser Web Worker and the Node CLI importer.

import { Unzip, UnzipInflate } from 'fflate';
import { AppleHealthParser, isAppleHealthXmlEntry } from './apple-health.ts';
import type { NormalizedBatch } from './types.ts';

export interface ReadProgress {
  /** Compressed bytes consumed from the input. */
  bytesRead: number;
  totalBytes: number;
  /** Uncompressed XML bytes parsed so far. */
  xmlBytes: number;
}

export async function readAppleHealthExport(
  chunks: AsyncIterable<Uint8Array>,
  totalBytes: number,
  onProgress?: (p: ReadProgress) => void,
): Promise<NormalizedBatch> {
  const parser = new AppleHealthParser();
  const decoder = new TextDecoder('utf-8');
  let bytesRead = 0;
  let xmlBytes = 0;
  let mode: 'unknown' | 'zip' | 'xml' = 'unknown';
  let foundEntry = false;
  let pendingError: unknown = null;
  let lastReport = 0;

  const feedXml = (chunk: Uint8Array, final: boolean) => {
    xmlBytes += chunk.length;
    const text = decoder.decode(chunk, { stream: !final });
    if (text) parser.write(text);
  };

  const unzip = new Unzip((file) => {
    if (foundEntry || !isAppleHealthXmlEntry(file.name)) return;
    foundEntry = true;
    file.ondata = (err, data, final) => {
      if (err) {
        pendingError = err;
        return;
      }
      try {
        feedXml(data, final);
      } catch (e) {
        pendingError = e;
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);

  for await (const chunk of chunks) {
    if (mode === 'unknown') {
      // ZIP local file header starts with "PK\x03\x04"
      mode = chunk[0] === 0x50 && chunk[1] === 0x4b ? 'zip' : 'xml';
    }
    if (mode === 'zip') unzip.push(chunk);
    else feedXml(chunk, false);
    if (pendingError) throw pendingError;
    bytesRead += chunk.length;
    const now = Date.now();
    if (onProgress && now - lastReport > 200) {
      lastReport = now;
      onProgress({ bytesRead, totalBytes, xmlBytes });
    }
  }
  if (mode === 'zip') {
    unzip.push(new Uint8Array(0), true);
    if (!foundEntry) throw new Error('В архиве не найден export.xml — это точно экспорт Apple Health?');
  } else {
    feedXml(new Uint8Array(0), true);
  }
  if (pendingError) throw pendingError;
  onProgress?.({ bytesRead, totalBytes, xmlBytes });
  return parser.finish();
}

/** Adapts a WHATWG ReadableStream (File.stream()) to an async iterable (Safari lacks the native one). */
export async function* iterateStream(stream: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
