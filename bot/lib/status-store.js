import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// The path can be overridden with STATUS_STATE_PATH (useful in tests).
const DEFAULT_STATE_PATH = '.office-status-state.json';

// Persistent state = map: Slack user ID -> last set status text.
// This tells us what to change and what to leave alone on the next sync.
export const createFileStatusStore = (filePath = process.env.STATUS_STATE_PATH || DEFAULT_STATE_PATH) => ({
  read: () => {
    try {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
      // Missing file / broken JSON = treat as an empty state.
      return {};
    }
  },
  write: (state) => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`);
  },
});

// In-memory version - used in tests.
export const createMemoryStatusStore = (initial = {}) => {
  let state = { ...initial };

  return {
    read: () => ({ ...state }),
    write: (next) => {
      state = { ...next };
    },
    snapshot: () => ({ ...state }),
  };
};
