import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ParsedSourceData } from '../types.js';

const CACHE_SCHEMA_VERSION = 1;

export function getCacheDbPath(): string {
  return path.join(os.homedir(), '.cache', 'toklens', `cache-v${CACHE_SCHEMA_VERSION}.sqlite`);
}

export class IncrementalCache {
  private readonly db: DatabaseSync | null;
  private readonly enabled: boolean;
  hits = 0;
  misses = 0;

  constructor(enabled = true, dbPath = getCacheDbPath()) {
    this.enabled = enabled;
    if (!enabled) {
      this.db = null;
      return;
    }
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS file_cache (
        adapter TEXT NOT NULL,
        filepath TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        size INTEGER NOT NULL,
        min_ts_ms INTEGER,
        max_ts_ms INTEGER,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (adapter, filepath)
      );
      CREATE INDEX IF NOT EXISTS idx_file_cache_ts ON file_cache(adapter, min_ts_ms, max_ts_ms);
    `);
  }

  getOrParse(
    adapter: string,
    filepath: string,
    mtimeMs: number,
    size: number,
    parseFn: () => ParsedSourceData,
  ): ParsedSourceData {
    if (!this.enabled || !this.db) {
      this.misses++;
      return parseFn();
    }

    const intMtime = Math.trunc(mtimeMs);
    const stmt = this.db.prepare(
      'SELECT mtime_ms, size, payload_json FROM file_cache WHERE adapter = ? AND filepath = ?',
    );
    const row = stmt.get(adapter, filepath) as
      | { mtime_ms: number; size: number; payload_json: string }
      | undefined;

    if (row && row.mtime_ms === intMtime && row.size === size) {
      this.hits++;
      try {
        return JSON.parse(row.payload_json) as ParsedSourceData;
      } catch {
        // fall through to re-parse on corrupt entry
      }
    }

    this.misses++;
    const parsed = parseFn();

    let minTs: number | null = null;
    let maxTs: number | null = null;
    for (const e of parsed.usageEvents) {
      if (minTs === null || e.tsMs < minTs) minTs = e.tsMs;
      if (maxTs === null || e.tsMs > maxTs) maxTs = e.tsMs;
    }
    for (const t of parsed.turnEvents) {
      if (minTs === null || t.tsMs < minTs) minTs = t.tsMs;
      if (maxTs === null || t.tsMs > maxTs) maxTs = t.tsMs;
    }

    const upsert = this.db.prepare(`
      INSERT INTO file_cache (adapter, filepath, mtime_ms, size, min_ts_ms, max_ts_ms, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(adapter, filepath) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        size = excluded.size,
        min_ts_ms = excluded.min_ts_ms,
        max_ts_ms = excluded.max_ts_ms,
        payload_json = excluded.payload_json
    `);
    upsert.run(adapter, filepath, intMtime, size, minTs, maxTs, JSON.stringify(parsed));
    return parsed;
  }

  close(): void {
    this.db?.close();
  }
}

export function clearCacheFile(dbPath = getCacheDbPath()): boolean {
  let removed = false;
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      removed = true;
    }
  }
  return removed;
}
