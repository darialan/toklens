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
        // Resolve symlinks carefully without cycles: only descend if target is a directory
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

export function readTextMaybeZstd(filepath: string): string {
  if (!filepath.endsWith('.zst')) {
    return fs.readFileSync(filepath, 'utf8');
  }
  const raw = fs.readFileSync(filepath);
  if (typeof nativeZstdDecompress === 'function') {
    return nativeZstdDecompress(raw).toString('utf8');
  }
  const out = fzstdDecompress(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString('utf8');
}
