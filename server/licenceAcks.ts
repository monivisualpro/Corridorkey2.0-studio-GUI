import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir } from './env';

/**
 * Which models the person confirmed they have read the licence of. Needed for models whose licence is not plain
 * permissive: non-commercial ones, and ones with use restrictions or gated access. Kept in the data folder.
 */
export class LicenceAcks {
  private acks: Record<string, string> = {};

  constructor(private file = path.join(DATA_DIR, 'licence-acks.json')) {
    try {
      this.acks = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, string>;
    } catch {
      this.acks = {};
    }
  }

  has(id: string): boolean {
    return typeof this.acks[id] === 'string';
  }

  set(id: string, accepted: boolean): void {
    if (accepted) this.acks[id] = new Date().toISOString();
    else delete this.acks[id];
    ensureDir(path.dirname(this.file));
    fs.writeFileSync(this.file, JSON.stringify(this.acks, null, 2));
  }
}
