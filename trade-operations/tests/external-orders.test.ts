import { firstRow } from './test-runtime.js';
import { Effect } from 'effect';
import { randomUUID } from 'node:crypto';
import { expect, it } from '@effect/vitest';
import { workspace, draft, confirm } from './kit.js';
import { setKingdeeOrder, sourceOrder, writtenId, sync as write } from './synced-kit.js';
const NOW = '2026-10-10T00:00:00Z';
