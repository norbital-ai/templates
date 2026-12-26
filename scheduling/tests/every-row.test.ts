// @vitest-environment happy-dom
import { expect, it } from '@effect/vitest';
import type { Cursor, Page } from '@norbital-ai/fuselage';
import { mount_edge } from '@norbital-ai/ui/effect';
import { Effect, Layer, ManagedRuntime, Schema } from 'effect';
import { flushSync } from 'svelte';
import { everyRowView } from './every-row.svelte.js';

const cursor = Schema.decodeUnknownSync(
	Schema.declare<Cursor>((value): value is Cursor => typeof value === 'string')
);

it('a read misses no row past its first page, and shows none until the last page is in', async () => {
	const close = mount_edge(ManagedRuntime.make(Layer.empty));
	const asked: {
		after: Cursor | null;
		version: number;
		reply: (answer: Effect.Effect<Page<number>, string>) => void;
	}[] = [];
	const view = everyRowView((after, version) =>
		Effect.callback<Page<number>, string>((reply) => {
			asked.push({ after, version, reply });
		})
	);
	const answer = (index: number, reply: Effect.Effect<Page<number>, string>) => {
		const request = asked[index];
		if (!request) throw new Error(`no request ${index}`);
		request.reply(reply);
		flushSync();
	};
	const page = (rows: readonly number[], next: string | null) =>
		Effect.succeed({ rows, next: next === null ? null : cursor(next) });
	try {
		expect(asked).toHaveLength(0);
		expect(view.rows).toBeUndefined();

		view.set(1);
		expect(asked.map(({ after }) => after)).toEqual([null]);
		answer(0, page([1, 2, 3], 'after 3'));
		expect(view.rows).toBeUndefined();
		answer(1, page([4, 5, 6], 'after 6'));
		expect(view.rows).toBeUndefined();
		answer(2, page([7], null));
		expect(asked.map(({ after }) => after)).toEqual([null, 'after 3', 'after 6']);
		expect(view.rows).toEqual([1, 2, 3, 4, 5, 6, 7]);

		// a change reads the later pages again; a later page that fails leaves no shortened list
		view.set(2);
		answer(3, page([1, 2], 'after 2'));
		expect(asked.at(-1)).toMatchObject({ after: 'after 2', version: 2 });
		answer(4, Effect.fail('offline'));
		expect([view.rows, view.error]).toEqual([undefined, 'offline']);

		// one page holds them all: nothing more is asked
		view.set(3);
		answer(5, page([1], null));
		expect([view.rows, view.error]).toEqual([[1], undefined]);
		expect(asked).toHaveLength(6);
	} finally {
		view.dispose();
		await close();
	}
});
