// @vitest-environment happy-dom
import { expect, it } from '@effect/vitest';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { mount_edge } from '@norbital-ai/ui/effect';
import { reportSelection } from './report-selection.svelte.js';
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

it('returning to a cached report cancels late successes and failures, including a changed revision', async () => {
	const close = mount_edge(ManagedRuntime.make(Layer.empty));
	const requests: Array<(reply: Effect.Effect<string, string>) => void> = [];
	const view = reportSelection(() =>
		Effect.callback<string, string>((resume) => {
			requests.push(resume);
		})
	);
	try {
		for (let seed = 1; seed <= 1000; seed++) {
			const size = 1 + (seed % 6);
			for (let i = 0; i < size; i++) view.select('B' + i, String(seed));
			view.select('A', '1');
			expect(requests, String(seed)).toHaveLength(size);
			for (let i = 0; i < size; i++) {
				const [reply] = requests.splice((seed * 7919) % requests.length, 1);
				if (!reply) throw new Error('Missing report request');
				reply((seed + i) % 2 ? Effect.succeed('late') : Effect.fail('stale'));
				expect(view.current, String(seed)).toBe('cached A');
				expect(view.error, String(seed)).toBeUndefined();
			}
		}
		view.select('A', null);
		expect(view.current).toBeUndefined();
		view.select('A', '2');
		expect(requests).toHaveLength(2);
		const [unknown, fresh] = requests;
		if (!unknown || !fresh) throw new Error('Expected two independent revisions');
		unknown(Effect.succeed('unknown'));
		// what was told stands while it is read again, and gives way to the new answer or to why there is none
		expect(view.current).toBe('cached A');
		fresh(Effect.succeed('new'));
		expect(view.current).toBe('new');
		view.select('A', '3');
		expect(view.current).toBe('new');
		requests.at(-1)?.(Effect.fail('broken'));
		expect(view.current).toBeUndefined();
		expect(view.error).toBe('broken');
	} finally {
		view.dispose();
		await close();
	}
});
