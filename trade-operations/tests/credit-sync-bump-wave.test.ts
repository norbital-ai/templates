import { createHash } from 'node:crypto';
import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { kingdeeCreditPolicy } from '../src/integration/kingdee/configuration.js';
import { workspace } from './kit.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';

const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

const creditFields = [
	{ bit: 1, caption: '当前单据金额合计', operator: '+' },
	{ bit: 2, caption: '已审核发票金额', operator: '+' },
	{ bit: 4, caption: '已审核的已收款发票金额', operator: '-' },
	{ bit: 8, caption: '已审核未核销的应收退款单金额', operator: '+' },
	{ bit: 16, caption: '已审核未核销的收款单金额', operator: '-' },
	{ bit: 32, caption: '已审核未核销的预收单金额', operator: '-' },
	{ bit: 64, caption: '已审核的销售出库单金额', operator: '+' },
	{ bit: 128, caption: '已钩稽的销售出库单金额', operator: '-' }
];

const bill = (fid: string, amount: string) => ({
	fid,
	bill_no: `XOUT-WAVE-${fid}`,
	bill_on: '2026-10-15',
	customer_id: '101',
	oper_date: `0x000000000000${fid}`,
	lines: [
		{
			entry_id: 1,
			item_id: '301',
			quantity: '1',
			amount,
			source_type: '81',
			source_fid: null,
			settle_name: 'Net 30'
		}
	]
});

it.live(
	'raises the Kingdee limit by the whole wave of one-time bumps however much closed approval history the customer has',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const later: (readonly [string, string])[] = [];
			const state = { limit: 100 };
			const t = yield* workspace({
				now: '2026-10-15T04:00:00.000Z',
				source: (op) => {
					if (op.op === 'call') {
						const stmt = String(op.arguments.stmt ?? '');
						if (stmt.includes('kingdee-temp-credit-bump-apply')) {
							const target = op.arguments.amount ? Number(op.arguments.amount) : null;
							if (target !== null && state.limit < target) state.limit = target;
							return Effect.succeed({
								rows: [
									{
										status: 'ok',
										detail: '',
										customer_id: '101',
										credit_limit: state.limit.toFixed(2),
										credit_days: '30'
									}
								]
							});
						}
						if (stmt.includes('kingdee-credit-release-log-'))
							return Effect.succeed({ rows: [{ max_log_id: '0', entries: '[]' }] });
						if (stmt.includes('kingdee-credit-release')) {
							const unaudited = [
								bill('7301', '300.00'),
								...later.map(([fid, amount]) => bill(fid, amount))
							];
							const payload = JSON.stringify({
								today: '2026-10-15',
								credit_enabled: '1',
								options: [{ mask: '255', control_range: '1', control: 2 }],
								fields: creditFields,
								unaudited,
								customers: [
									{
										customer_id: '101',
										currency: 'CNY',
										credit_limit: state.limit.toFixed(2),
										credit_days: 30,
										invoices_audited: '0.00',
										invoices_paid: '0.00',
										refunds_unsettled: '0.00',
										receipts_unsettled: '0.00',
										advances_unsettled: '0.00',
										stock_out_audited: '0.00',
										stock_out_hooked: '0.00',
										invalid_terms: 0,
										overdue_invoices: []
									}
								],
								watched: unaudited.map((row) => ({ ...row, status: 0, cancelled: false }))
							});
							return Effect.succeed({
								rows: [
									{
										fingerprint: createHash('sha256').update(payload).digest('hex').toUpperCase(),
										oversized: false,
										entries: payload,
										observed_at: '2026-10-15T04:05:00.000Z'
									}
								]
							});
						}
					}
					return fixture.request(op);
				}
			});
			const admin = yield* t.as(t.admin);
			const financeAs = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
			const managerAs = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const instance = fixtureId('sys_integration', 'kingdee');
			const cfg = fixture.configuration();
			yield* admin.act({
				'sys_integration.update': [
					{
						target: { id: instance },
						set: {
							configuration: {
								...cfg,
								creditAccount: cfg.writeAccount,
								creditPolicy: kingdeeCreditPolicy,
								directWriteCreditLimit: true
							}
						}
					}
				]
			});
			yield* t.pull('parties');
			const party = firstRow(
				(yield* admin.query({ parties: { where: { external_code: { eq: '101' } } } })).parties.rows
			).id;
			// 500 closed one-time approvals of the customer, whose ids sort ahead of every live release
			yield* t.db.write({
				text: `INSERT INTO credit_releases (id, external_code, delivery_fid, bill_number, currency, source_status,
						approval_status, route, temp_bump_status, credit_limit, observed_at, source, party)
					SELECT ('00000000-0000-7000-8000-' || lpad(g::text, 12, '0'))::uuid, 'do:' || (600000 + g), (600000 + g)::text,
						'XOUT-OLD-' || g, 'CNY', 'cleared', 'approved', 'one_time', 'none', 1, '2026-09-01T00:00:00Z'::timestamptz, $1, $2::uuid
					FROM generate_series(1, 500) g`,
				params: [instance, party]
			});
			const request = Effect.fnUntraced(function* (deliveryFid: string) {
				const row = firstRow(
					(yield* admin.query({
						credit_releases: { where: { delivery_fid: { eq: deliveryFid } } }
					})).credit_releases.rows
				);
				return held(
					yield* financeAs.act({
						'credit_releases.update': [
							{
								target: yield* t.at('credit_releases', row.id),
								set: { approval_status: 'approved', route: 'one_time', reason: 'Wave' }
							}
						]
					})
				);
			});
			const approve = Effect.fnUntraced(function* (deliveryFid: string) {
				yield* managerAs.approvals.decide(yield* request(deliveryFid), { decision: 'approve' });
				yield* t.deliver();
			});

			// DO-1 is 200 over the 100 limit: its bump raises Kingdee to 300
			yield* t.pull('credit_releases');
			yield* approve('7301');
			expect(state.limit).toBe(300);

			// DO-2, 150 over the true 100 baseline, joins the wave: Kingdee must hold 100 + 200 + 150
			later.push(['7302', '250.00']);
			yield* t.pull('credit_releases');
			yield* approve('7302');
			expect(state.limit).toBe(450);

			// DO-3 is only asked for, so DO-4 raises the limit by its own 50 alone
			later.push(['7303', '400.00'], ['7304', '150.00']);
			yield* t.pull('credit_releases');
			yield* request('7303');
			yield* approve('7304');
			expect(state.limit).toBe(500);
		})
);
