import { Effect, Exit, Schema } from 'effect';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { expect, it, layer } from '@effect/vitest';
import { Ledger, kingdeeSale, ledger } from './kingdee-fixture.js';
import { fixtureId } from './test-runtime.js';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import { kingdeeOrderStatusSql } from '../src/integration/kingdee/submission.js';

/** How Kingdee answers this test's status statements, and the ones it received. */
const status: {
	reply: (updated: SqlRow) => readonly SqlRow[];
	refusal: FacilityFailure | undefined;
	calls: string[];
} = { reply: () => [], refusal: undefined, calls: [] };
const statuses = ledger({
	source: (fixture) => (op) => {
		if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
			const match = /kingdee-order-status-sales-(approve|void|close)/.exec(op.arguments.stmt);
			if (match) {
				const fid = String(op.arguments.source_id ?? '');
				status.calls.push(match[1] ?? '');
				if (status.refusal) return Effect.fail(status.refusal);
				const existing = fixture.tables.SEOrder?.find((r) => r.fid === fid && !r.archive);
				if (!existing) return Effect.succeed({ rows: [] });
				const updated: SqlRow = {
					...existing,
					checker: String(op.arguments.approver ?? '701'),
					checked_on: String(op.arguments.check_date ?? '2026-10-15')
				};
				fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((r) =>
					r.fid === fid && !r.archive ? updated : r
				);
				return Effect.succeed({ rows: status.reply(updated) });
			}
		}
		return fixture.request(op);
	}
});

/** A synced unaudited SO, and the status statements Kingdee received; `reply` answers each one. */
const statusSetup = Effect.fnUntraced(function* (
	reply: (updated: SqlRow) => readonly SqlRow[],
	refusal?: FacilityFailure
) {
	const { t, fixture } = yield* Ledger;
	const statusCalls: string[] = [];
	Object.assign(status, { reply, refusal, calls: statusCalls });
	const finance = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
	const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
	const admin = yield* t.as(t.admin);
	const sale = yield* kingdeeSale(t, fixture);
	const known = new Set(fixture.submissions.keys());
	yield* t.deliver();
	const fid = [...fixture.submissions].find(([correlation]) => !known.has(correlation))?.[1].remote;
	if (!fid) throw new Error('The writer must create the SO');
	fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
		row.fid === fid ? { ...row, checker: '0', checked_on: null } : row
	);
	yield* t.pull('orders');
	const kingdee = () =>
		admin
			.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } })
			.pipe(Effect.map(({ orders }) => orders.rows[0]?.kingdee));
	return { fixture, statusCalls, finance, manager, admin, sale, kingdee };
});

// One workspace and one scripted Kingdee: each test changes the status of its own SO, and each test's sale sets the
// ledger's configuration back
layer(statuses, { excludeTestServices: true })('a Kingdee order status change', (it) => {
	it.effect(
		'refuses a status change the ledger cannot write with its own key and reason, before Kingdee is touched',
		() =>
			Effect.gen(function* () {
				const s = yield* statusSetup(() => []);
				// a non-numeric approver is a configuration problem found before the write
				yield* s.admin.act({
					'sys_integration.update': [
						{
							target: { id: fixtureId('sys_integration', 'kingdee') },
							set: { configuration: { ...s.fixture.configuration(), approverId: 'kis-approver' } }
						}
					]
				});
				const refused = yield* Effect.flip(
					s.finance.run(
						'kingdee_order_status',
						{ order: s.sale.order, action: 'approve' },
						Schema.Unknown
					)
				);
				expect(refused).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.kingdee_status_configuration'
				});
				expect(s.statusCalls).toEqual([]);
				expect(yield* s.kingdee()).toMatchObject({ status: 'draft' });
			})
	);

	it.effect(
		'fails, never refuses, when Kingdee applied the transition but its reply cannot be read',
		() =>
			Effect.gen(function* () {
				// Kingdee commits the audit, then answers a row without the order's columns
				const s = yield* statusSetup((updated) => [{ fid: String(updated.fid) }]);
				const exit = yield* Effect.exit(
					s.finance.run(
						'kingdee_order_status',
						{ order: s.sale.order, action: 'approve' },
						Schema.Unknown
					)
				);
				expect(Exit.isFailure(exit)).toBe(true);
				expect(JSON.stringify(exit)).not.toContain('kingdee_status_action_invalid');
				expect(JSON.stringify(exit)).not.toContain('ActRefused');
				expect(s.statusCalls).toEqual(['approve']);
				// nothing unreadable is mirrored: the order keeps what the last read brought in
				expect(yield* s.kingdee()).toMatchObject({ status: 'draft' });
			})
	);

	it.effect('gives Kingdee’s own reason when it refuses the transition', () =>
		Effect.gen(function* () {
			const s = yield* statusSetup(
				() => [],
				new FacilityFailure({
					kind: 'invalid',
					message: 'Cannot void a Kingdee order with deliveries'
				})
			);
			const refused = yield* Effect.flip(
				s.finance.run(
					'kingdee_order_status',
					{ order: s.sale.order, action: 'approve' },
					Schema.Unknown
				)
			);
			expect(refused).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.kingdee_status_configuration',
				message: expect.stringContaining('Cannot void a Kingdee order with deliveries')
			});
			expect(yield* s.kingdee()).toMatchObject({ status: 'draft' });
		})
	);
});

it('finds a PO by its FTplOrderID: Kingdee has no FUUID on one', () => {
	for (const action of ['approve', 'void', 'close'] as const)
		expect(kingdeeOrderStatusSql('purchasing', action)).not.toContain('FUUID');
});
