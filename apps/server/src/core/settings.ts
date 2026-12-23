import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS, type Settings } from '@tvm/shared';
import type { SettingsStore } from './contracts.ts';
import { transaction } from './db.ts';

export function createSettingsStore(db: DatabaseSync): SettingsStore {
  const read = db.prepare('SELECT key, value FROM settings');
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');

  const load = (): Settings => {
    const saved = Object.fromEntries(
      read
        .all()
        .filter((row) => (row.key as string) in DEFAULT_SETTINGS)
        .map((row) => [row.key, JSON.parse(row.value as string)]),
    );
    return { ...DEFAULT_SETTINGS, ...saved };
  };

  let current = load();
  return {
    get: () => current,
    update(patch) {
      transaction(db, () => {
        for (const [key, value] of Object.entries(patch)) {
          if (key in DEFAULT_SETTINGS && value !== undefined) write.run(key, JSON.stringify(value));
        }
      });
      current = load();
      return current;
    },
  };
}
