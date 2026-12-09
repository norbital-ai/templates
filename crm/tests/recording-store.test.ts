import { afterEach, describe, expect, it, vi } from '@effect/vitest';
import { Effect } from 'effect';
import {
	clearRecordingDraft,
	loadRecordingDraft,
	saveRecordingDraft,
	type PersistedRecording
} from '../src/lib/recording-store.js';

/**
 * Unfinished recordings are kept in this browser's IndexedDB. Each draft operation opens one connection and closes it
 * when it ends, and the forms' operations run one at a time, so a later save never overtakes an earlier one.
 */
type Handler = (() => void) | null;

/** An IndexedDB holding one `drafts` store in memory; `events` lists connections opened and closed, in order. */
function indexedDb() {
	const drafts = new Map<string, unknown>();
	const events: string[] = [];
	const database = {
		objectStoreNames: { contains: () => true },
		createObjectStore: () => undefined,
		close: () => {
			events.push('close');
		},
		transaction: () => {
			const tx: { oncomplete: Handler; onabort: Handler; error: null; objectStore: () => object } =
				{
					oncomplete: null,
					onabort: null,
					error: null,
					objectStore: () => ({
						get: (key: string) => completed(drafts.get(key)),
						put: (value: { readonly key: string }) => {
							drafts.set(value.key, value);
							return completed(value.key);
						},
						delete: (key: string) => {
							drafts.delete(key);
							return completed(undefined);
						}
					})
				};
			const completed = (result: unknown) => {
				queueMicrotask(() => tx.oncomplete?.());
				return { result };
			};
			return tx;
		}
	};
	return {
		events,
		factory: {
			open: () => {
				const request: {
					result: typeof database;
					error: null;
					onupgradeneeded: Handler;
					onsuccess: Handler;
					onerror: Handler;
				} = {
					result: database,
					error: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null
				};
				queueMicrotask(() => {
					events.push('open');
					request.onsuccess?.();
				});
				return request;
			}
		}
	};
}

const draft = (key: string): PersistedRecording => ({
	key,
	startedAt: '2026-10-01T02:00:00.000Z',
	elapsedSeconds: 3,
	mimeType: 'audio/webm',
	segments: [[new Blob(['voice'])]],
	updatedAt: '2026-10-01T02:00:03.000Z'
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('recording drafts', () => {
	it.effect('closes the connection each draft operation opens', () =>
		Effect.gen(function* () {
			const store = indexedDb();
			vi.stubGlobal('indexedDB', store.factory);
			yield* saveRecordingDraft(draft('create:company:a'));
			expect(yield* loadRecordingDraft('create:company:a')).toMatchObject({ elapsedSeconds: 3 });
			yield* clearRecordingDraft('create:company:a');
			expect(yield* loadRecordingDraft('create:company:a')).toBeNull();
			expect(store.events).toEqual([
				'open',
				'close',
				'open',
				'close',
				'open',
				'close',
				'open',
				'close'
			]);
		})
	);
	it.effect('runs the drafts of every form one operation at a time', () =>
		Effect.gen(function* () {
			const store = indexedDb();
			vi.stubGlobal('indexedDB', store.factory);
			yield* Effect.all(
				[saveRecordingDraft(draft('create:company:a')), saveRecordingDraft(draft('activity:b'))],
				{ concurrency: 'unbounded' }
			);
			expect(store.events).toEqual(['open', 'close', 'open', 'close']);
			expect(yield* loadRecordingDraft('activity:b')).toMatchObject({ key: 'activity:b' });
		})
	);
	it.effect('keeps no draft where the browser has no IndexedDB, and says so', () =>
		Effect.gen(function* () {
			vi.stubGlobal('indexedDB', undefined);
			const failure = yield* Effect.flip(saveRecordingDraft(draft('create:company:a')));
			expect(failure._tag).toBe('DraftStoreUnavailable');
		})
	);
});
