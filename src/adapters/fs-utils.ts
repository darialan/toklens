import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { decompress as fzstdDecompress } from 'fzstd';

export function walkFiles(
  rootDir: string,
  predicate: (fullPath: string, entryName: string) => boolean,
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;

  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        if (ent.isSymbolicLink()) {
          try {
            const st = fs.statSync(full);
            if (st.isDirectory()) {
              stack.push(full);
            } else if (st.isFile() && predicate(full, ent.name)) {
              results.push(full);
            }
          } catch {
            continue;
          }
        } else {
          stack.push(full);
        }
      } else if (ent.isFile() && predicate(full, ent.name)) {
        results.push(full);
      }
    }
  }
  return results;
}

const nativeZstdDecompress = (zlib as unknown as {
  zstdDecompressSync?: (buf: Uint8Array) => Buffer;
}).zstdDecompressSync;

// Zstandard frame magic number: 0xFD2FB528 (little-endian: 28 B5 2F FD)
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;

function decompressMultiFrameFzstd(raw: Buffer): Buffer {
  const offsets: number[] = [];
  for (let i = 0; i <= raw.length - 4; i++) {
    if (
      raw[i] === ZSTD_MAGIC[0] &&
      raw[i + 1] === ZSTD_MAGIC[1] &&
      raw[i + 2] === ZSTD_MAGIC[2] &&
      raw[i + 3] === ZSTD_MAGIC[3]
    ) {
      offsets.push(i);
    }
  }
  if (offsets.length <= 1) {
    const out = fzstdDecompress(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
  }
  const chunks: Buffer[] = [];
  for (let idx = 0; idx < offsets.length; idx++) {
    const start = offsets[idx]!;
    const end = idx + 1 < offsets.length ? offsets[idx + 1]! : raw.length;
    const slice = raw.subarray(start, end);
    try {
      const out = fzstdDecompress(new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength));
      chunks.push(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
    } catch {
      // Skip false-positive magic occurrences inside compressed payload
    }
  }
  return Buffer.concat(chunks);
}

export function isZstdPath(filepath: string): boolean {
  return filepath.endsWith('.zst') || filepath.endsWith('.zstd');
}

export function readTextMaybeZstd(filepath: string): string {
  if (!isZstdPath(filepath)) {
    return fs.readFileSync(filepath, 'utf8');
  }
  const raw = fs.readFileSync(filepath);
  if (typeof nativeZstdDecompress === 'function') {
    return nativeZstdDecompress(raw).toString('utf8');
  }
  return decompressMultiFrameFzstd(raw).toString('utf8');
}
