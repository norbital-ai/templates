// @vitest-environment happy-dom
import { expect, it } from '@effect/vitest';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { mount_edge } from '@norbital-ai/ui/effect';
import { flushSync } from 'svelte';
import { reportSelection, type Worked } from './report-selection.svelte.js';
import { workspaceKingdeeSummary } from '../src/integration/kingdee/connection-status.js';

it('a failed active ledger remains visible among healthy ledgers in any position', () => {
	const good = { active: true, status: { state: 'connected', databaseVerified: true } };
	const bad = { name: 'West', active: true, status: { state: 'error', error: 'Offline' } };
	for (let seed = 1; seed <= 1000; seed++) {
		const count = 1 + ((seed * 7919) % 41);
		const position = (seed * 997) % (count + 1);
		const ledgers = Array.from({ length: count + 1 }, (_, i) => (i === position ? bad : good));
		expect(workspaceKingdeeSummary(ledgers), String(seed)).toMatchObject({
			state: 'connected',
			health: { status: 'failing', detail: 'West · Offline' }
		});
	}
});

it('a held report paints at once and is worked out again only when what it was read from changes', async () => {
	const close = mount_edge(ManagedRuntime.make(Layer.empty));
	const requests: { first: string; reply: (answer: Effect.Effect<Worked, string>) => void }[] = [];
	const view = reportSelection((first) =>
		Effect.callback<Worked, string>((reply) => {
			requests.push({ first, reply });
		})
	);
	const answer = (index: number, reply: Effect.Effect<Worked, string>) => {
		const request = requests[index];
		if (!request) throw new Error(`no request ${index}`);
		request.reply(reply);
		flushSync();
	};
	try {
		// nothing is asked before its first read
		expect(requests).toHaveLength(0);
		view.set({ first: 'f1' });
		expect(requests.map(({ first }) => first)).toEqual(['f1']);
		expect(view.current).toBeUndefined();
		answer(0, Effect.succeed({ mark: 'm1', value: 'one' }));
		expect([view.current, view.pending]).toEqual(['one', false]);
		// what it was read from, unchanged: nothing more is asked
		view.set({ now: 'm1' });
		expect(requests).toHaveLength(1);
		// a change behind it: worked out again, and what was told stands meanwhile
		view.set({ now: 'm2' });
		expect(requests).toHaveLength(2);
		expect([view.current, view.pending]).toEqual(['one', true]);
		// a new first read takes over; the answer it replaced never lands
		view.set({ first: 'f2' });
		expect(requests.map(({ first }) => first)).toEqual(['f1', 'f1', 'f2']);
		answer(1, Effect.succeed({ mark: 'late', value: 'late' }));
		expect(view.current).toBe('one');
		view.set({ now: undefined });
		answer(2, Effect.succeed({ mark: 'm3', value: 'two' }));
		expect([view.current, view.pending]).toEqual(['two', false]);
		// another report, and back: the held one paints at once and nothing is asked again
		view.set({ key: 'B' });
		expect(requests).toHaveLength(4);
		expect(view.current).toBeUndefined();
		view.set({ key: 'A' });
		expect([view.current, view.pending]).toEqual(['two', false]);
		answer(3, Effect.succeed({ mark: 'b', value: 'late B' }));
		expect(view.current).toBe('two');
		expect(requests).toHaveLength(4);
		// why there is none takes its place
		view.set({ now: 'm4' });
		answer(4, Effect.fail('broken'));
		expect([view.current, view.error]).toEqual([undefined, 'broken']);
		// a read on its way tells nothing yet
		view.set({ first: undefined });
		expect([view.current, view.pending]).toEqual([undefined, false]);
	} finally {
		view.dispose();
		await close();
	}
});
