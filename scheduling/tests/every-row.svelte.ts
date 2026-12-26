import type { Cursor, Page } from '@norbital-ai/fuselage';
import { reactive_query } from '@norbital-ai/ui/effect';
import { Effect, Stream } from 'effect';
import { flushSync } from 'svelte';
import { everyRow } from '../src/lib/every-row.svelte.js';

/** A component's `everyRow` over a source whose pages `load` answers; `version` stands for a change in the records. */
export function everyRowView(
	load: (after: Cursor | null, version: number) => Effect.Effect<Page<number>, string>
) {
	let version = $state<number | null>(null);
	let result: ReturnType<typeof everyRow<number, string>> | undefined;
	const dispose = $effect.root(() => {
		const every = everyRow(() => {
			const now = version;
			return now === null
				? null
				: (after) => {
						const page = load(after, now);
						return reactive_query(page, Stream.fromEffect(Effect.result(page)));
					};
		});
		result = every;
		$effect(() => {
			void every.rows;
			void every.error;
		});
	});
	flushSync();
	return {
		dispose,
		set(next: number | null) {
			flushSync(() => {
				version = next;
			});
		},
		get rows() {
			return result?.rows;
		},
		get error() {
			return result?.error;
		}
	};
}
