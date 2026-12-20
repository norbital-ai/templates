import { createHash } from 'node:crypto';
import { describe, expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import type { NativeActAnswer } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import {
	kingdeeCreditPolicy,
	kingdeeOrgCreditPolicy
} from '../src/integration/kingdee/configuration.js';
import {
	computeCreditExposure,
	evaluateCreditBlock,
	orderCreditAssessment,
	planCreditFormula,
	releaseMove,
	type DeliveryNow,
	type OpenRelease
} from '../src/lib/credit-release.js';
import { workspace } from './kit.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { firstRow, fixtureId } from './test-runtime.js';

const fields = (
	[
		[1, '当前单据金额', '+'],
		[2, '已审核发票金额', '+'],
		[4, '已审核的已收款发票金额', '-'],
		[64, '已审核未核销的应收退款单金额', '+'],
		[256, '已审核未核销的收款单金额', '-'],
		[1024, '已审核未核销的预收单金额', '-'],
		[16384, '已审核的销售出库单金额', '+'],
		[65536, '已钩稽的销售出库单金额', '-']
	] as const
).map(([bit, caption, operator]) => ({ bit, caption, operator }));

describe('what becomes of a release', () => {
	const blocked: OpenRelease = { state: 'blocked' };
	const approved: OpenRelease = { state: 'approved', approved_content_hash: 'as approved' };
	const unaudited = (isBlocked: boolean, content_hash = 'as approved'): DeliveryNow => ({
		kind: 'unaudited',
		content_hash,
		blocked: isBlocked
	});
	const audited = (content_hash = 'as approved'): DeliveryNow => ({
		kind: 'audited',
		content_hash
	});
	it('is opened only for a DO that is unaudited and would be refused', () => {
		expect(releaseMove(null, unaudited(true))).toBe('block');
		for (const now of [
			unaudited(false),
			audited(),
			{ kind: 'void' },
			{ kind: 'unjudged' }
		] as const)
			expect(releaseMove(null, now)).toBe('none');
	});
	it('closes on what Kingdee then shows, and an approval holds for the DO as it was approved', () => {
		expect([
			releaseMove(blocked, unaudited(true)),
			releaseMove(blocked, unaudited(false)),
			releaseMove(blocked, audited()),
			releaseMove(blocked, { kind: 'void' }),
			releaseMove(blocked, { kind: 'unjudged' })
		]).toEqual(['block', 'clear', 'bypass', 'withdraw', 'none']);
		expect([
			releaseMove(approved, unaudited(true)),
			// a raised limit lets it through, and it still waits for its audit
			releaseMove(approved, unaudited(false)),
			releaseMove(approved, unaudited(true, 'edited')),
			releaseMove(approved, unaudited(false, 'edited')),
			releaseMove(approved, audited()),
			releaseMove(approved, audited('edited')),
			releaseMove(approved, { kind: 'void' })
		]).toEqual(['none', 'none', 'block_again', 'clear', 'release', 'bypass', 'withdraw']);
	});
});

it("adds up what a customer owes by Kingdee's own formula, and refuses one it does not know", () => {
	const plan = planCreditFormula('83271', fields);
	if (!plan.ok) throw new Error(plan.reason);
	const owed = {
		invoices_audited: '100',
		invoices_paid: '30',
		refunds_unsettled: '5',
		receipts_unsettled: '10',
		advances_unsettled: '2',
		stock_out_audited: '50',
		stock_out_hooked: '20'
	};
	expect(computeCreditExposure(plan.items, owed, '7')).toBe('100.00');
	expect(computeCreditExposure(plan.items, owed, null)).toBe('93.00');
	expect(planCreditFormula('8', fields)).toMatchObject({ ok: false });
	const at = { limit: '100', creditDays: 30, today: '2026-10-15' };
	const late = [{ bill_no: 'INV-1', basis_date: '2026-09-14', amount: '1' }];
	expect(evaluateCreditBlock({ ...at, controlRange: 3, used: '100', overdueInvoices: [] })).toEqual(
		{
			blocked: false
		}
	);
	expect(
		evaluateCreditBlock({ ...at, controlRange: 3, used: '100.01', overdueInvoices: late })
	).toEqual({
		blocked: true,
		reasons: ['over_limit', 'overdue'],
		over_limit: '0.01',
		overdue_days: 1,
		oldest_overdue_bill: 'INV-1'
	});
});

type Do = {
	readonly fid: string;
	amount: string;
	version: number;
	checker: number;
	cancelled: boolean;
};
const held = (outcome: NativeActAnswer) => {
	if (outcome.kind !== 'pending_approval') throw new Error(JSON.stringify(outcome));
	return outcome.request_id;
};

/** A Kingdee that keeps one customer's limit and its DOs, audits when asked, and can be short of stock or lose a reply. */
const setup = Effect.fnUntraced(function* (over: { policy?: string; writes?: boolean } = {}) {
	const fixture = kingdeeFixture();
	const kingdee = {
		enabled: '1',
		/** 1 the balance, 2 overdue receivables, 3 both. */
		range: '1',
		/** 0 off, 1 warns, 2 asks a password, 3 refuses. */
		control: 3,
		managed: true,
		limit: '1000.00',
		days: 30,
		owed: '900.00',
		overdue: new Array<{ bill_no: string; basis_date: string; amount: string }>(),
		dos: new Array<Do>(),
		stock: true,
		/** How often a DO really was audited, and the limit really raised. */
		audits: 0,
		raises: 0,
		losesReply: false
	};
	const version = (n: number) => `0x${n.toString(16).padStart(16, '0')}`;
	const shown = (one: Do) => ({
		fid: one.fid,
		checker_id: one.checker,
		checker: one.checker > 0 ? 'warehouse' : '',
		cancelled: one.cancelled,
		bill_no: `XOUT${one.fid}`,
		bill_on: '2026-10-15',
		customer_id: '101',
		oper_date: version(one.version),
		lines: [
			{
				entry_id: 1,
				item_id: '301',
				quantity: '1',
				amount: one.amount,
				order_fid: null,
				settle_name: ''
			}
		]
	});
	const t = yield* workspace({
		now: '2026-10-15T04:00:00.000Z',
		source: (op) => {
			if (op.op !== 'call') return fixture.request(op);
			const { stmt, ...args } = op.arguments;
			const statement = String(stmt);
			const answer = (rows: readonly Record<string, string | boolean | null>[]) => {
				if (!kingdee.losesReply) return Effect.succeed({ rows });
				kingdee.losesReply = false;
				return Effect.fail(new FacilityFailure({ kind: 'timeout', message: 'the reply was lost' }));
			};
			if (statement.includes('kingdee-credit-release')) {
				const watched = new Set(
					[...String(args['ids']).matchAll(/<id>(\d+)<\/id>/g)].map(([, fid]) => fid)
				);
				const unaudited = kingdee.managed
					? kingdee.dos.filter(({ checker, cancelled }) => checker === 0 && !cancelled)
					: [];
				const entries = JSON.stringify({
					today: '2026-10-15',
					credit_enabled: kingdee.enabled,
					options: [
						{
							mask: '83271',
							control_range: kingdee.range,
							control: kingdee.control,
							credit_object: 1
						}
					],
					fields,
					customers:
						unaudited.length === 0
							? []
							: [
									{
										customer_id: '101',
										currency: 'CNY',
										credit_limit: kingdee.limit,
										credit_days: kingdee.days,
										day_control: true,
										invoices_audited: kingdee.owed,
										invoices_paid: '0',
										refunds_unsettled: '0',
										receipts_unsettled: '0',
										advances_unsettled: '0',
										stock_out_audited: '0',
										stock_out_hooked: '0',
										invalid_terms: 0,
										overdue_invoices: kingdee.overdue
									}
								],
					unaudited: unaudited.map(shown),
					watched: kingdee.dos.filter(({ fid }) => watched.has(fid)).map(shown)
				});
				const fingerprint = createHash('sha256').update(entries).digest('hex').toUpperCase();
				return Effect.succeed({
					rows: [
						{
							fingerprint,
							oversized: false,
							entries: fingerprint === args['prior'] ? null : entries,
							observed_at: '2026-10-15T04:00:00.000Z'
						}
					]
				});
			}
			if (statement.includes('kingdee-credit-limit-write')) {
				const asked = String(args['amount']);
				if (Number(asked) > Number(kingdee.limit)) {
					kingdee.limit = asked;
					kingdee.raises += 1;
				}
				return answer([
					{
						status: 'ok',
						detail: '',
						customer_id: '101',
						credit_limit: kingdee.limit,
						credit_days: '30'
					}
				]);
			}
			if (statement.includes('kingdee-delivery-audit')) {
				const one = kingdee.dos.find(({ fid }) => fid === args['fid']);
				if (!one) return answer([{ outcome: 'gone' }]);
				if (one.cancelled) return answer([{ outcome: 'void' }]);
				if (one.checker > 0) return answer([{ outcome: 'already_audited' }]);
				if (args['seen'] !== version(one.version)) return answer([{ outcome: 'changed' }]);
				if (!kingdee.stock) return answer([{ outcome: 'no_stock' }]);
				one.checker = Number(args['auditor']);
				one.version += 1;
				kingdee.audits += 1;
				return answer([{ outcome: 'audited' }]);
			}
			return fixture.request(op);
		}
	});
	const admin = yield* t.as(t.admin);
	const crc = yield* t.as(t.member(['crc'], { teams: ['crc'] }));
	const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
	const instance = fixtureId('sys_integration', 'kingdee');
	yield* admin.act({
		'sys_integration.update': [
			{
				target: { id: instance },
				set: {
					configuration: {
						...fixture.configuration(),
						creditAccount: fixture.configuration().writeAccount,
						creditPolicy: over.policy ?? kingdeeOrgCreditPolicy,
						directWriteCreditLimit: over.writes ?? true
					}
				}
			}
		]
	});
	yield* t.pull('parties');
	const add = (fid: string, amount = '200.00') => {
		const one: Do = { fid, amount, version: 1, checker: 0, cancelled: false };
		kingdee.dos.push(one);
		return one;
	};
	const releases = admin
		.query({ credit_releases: { order_by: { delivery_fid: 'asc' } } })
		.pipe(Effect.map(({ credit_releases }) => credit_releases.rows));
	const stands = releases.pipe(
		Effect.map((rows) => rows.map((row) => `${row.delivery_fid} ${row.status}`))
	);
	const read = Effect.andThen(t.pull('credit_releases'), stands);
	const approve = Effect.fnUntraced(function* (
		set: { route: 'one_time' } | { route: 'permanent'; proposed_limit: string } = {
			route: 'one_time'
		}
	) {
		const release = firstRow((yield* releases).filter(({ status }) => status === 'blocked'));
		const request = held(
			yield* crc.act({
				'credit_releases.update': [
					{
						target: yield* t.at('credit_releases', release.id),
						set: { approval_status: 'approved', reason: 'A good customer', ...set }
					}
				]
			})
		);
		// nothing reaches Kingdee while its approvers decide
		yield* t.deliver();
		expect([kingdee.audits, kingdee.raises]).toEqual([0, 0]);
		yield* manager.approvals.decide(request, { decision: 'approve' });
	});
	return { t, kingdee, add, admin, crc, releases, stands, read, approve };
});

it.live(
	'judges an unaudited DO by the setting Kingdee itself goes by, and one it lets through opens nothing',
	() =>
		Effect.gen(function* () {
			const late = [{ bill_no: 'INV-1', basis_date: '2026-08-01', amount: '1.00' }];
			for (const policy of [kingdeeOrgCreditPolicy, kingdeeCreditPolicy]) {
				const s = yield* setup({ policy });
				const settings = { ...s.kingdee };
				let next = 9000;
				// each case is one DO alone: the one before is voided first
				const asked = Effect.fnUntraced(function* (set: Partial<typeof settings>) {
					for (const one of s.kingdee.dos) one.cancelled = true;
					Object.assign(s.kingdee, settings, { dos: s.kingdee.dos }, set);
					const fid = String((next += 1));
					s.add(fid);
					yield* s.read;
					return (yield* s.releases).flatMap((row) =>
						row.delivery_fid === fid ? [row.block_reasons] : []
					);
				});
				// 900 owed and a DO of 200, against a limit of 1,000
				expect(yield* asked({}), policy).toEqual([['over_limit']]);
				expect(yield* asked({ owed: '800.00' }), 'exactly at the limit').toEqual([]);
				// by the balance alone, an overdue invoice is no reason
				expect(yield* asked({ owed: '0', overdue: late })).toEqual([]);
				expect(yield* asked({ range: '2', overdue: late })).toEqual([['overdue']]);
				expect(yield* asked({ range: '3', overdue: late })).toEqual([['over_limit', 'overdue']]);
				for (const off of [{ enabled: '0' }, { control: 0 }, { control: 1 }, { managed: false }])
					expect(yield* asked(off), JSON.stringify(off)).toEqual([]);
			}
		})
);

it.live(
	'a one-time release audits that DO alone and leaves the limit as it is, however often it is sent',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			s.add('9001');
			s.add('9002');
			expect(yield* s.read).toEqual(['9001 blocked', '9002 blocked']);
			yield* s.approve();
			expect(yield* s.stands).toEqual(['9001 approved', '9002 blocked']);
			// the first reply is lost after Kingdee has audited it: sent again, it finds its work done
			s.kingdee.losesReply = true;
			yield* s.t.deliver();
			s.t.clock.advance('1h');
			yield* s.t.deliver();
			expect([s.kingdee.audits, s.kingdee.limit]).toEqual([1, '1000.00']);
			expect(yield* s.read).toEqual(['9001 released', '9002 blocked']);
			expect(firstRow(yield* s.releases)).toMatchObject({ released_by: 'warehouse' });
			// read and sent once more, nothing moves
			yield* s.t.deliver();
			expect(yield* s.read).toEqual(['9001 released', '9002 blocked']);
			expect(s.kingdee.audits).toBe(1);
		})
);

it.live('a permanent release raises the limit, never lowers one, and then audits the DO', () =>
	Effect.gen(function* () {
		const s = yield* setup();
		s.add('9001');
		yield* s.read;
		yield* s.approve({ route: 'permanent', proposed_limit: '5000.00' });
		yield* s.t.deliver();
		expect([s.kingdee.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['5000.00', 1, 1]);
		expect(yield* s.read).toEqual(['9001 released']);

		const higher = yield* setup();
		higher.add('9001');
		yield* higher.read;
		yield* higher.approve({ route: 'permanent', proposed_limit: '5000.00' });
		// someone raised it further in Kingdee meanwhile
		higher.kingdee.limit = '9000.00';
		yield* higher.t.deliver();
		expect([higher.kingdee.limit, higher.kingdee.raises, higher.kingdee.audits]).toEqual([
			'9000.00',
			0,
			1
		]);
	})
);

it.live('what Kingdee will not audit stays approved with the reason, until it is asked again', () =>
	Effect.gen(function* () {
		const s = yield* setup();
		s.add('9001');
		yield* s.read;
		yield* s.approve();
		s.kingdee.stock = false;
		yield* s.t.deliver();
		const waiting = firstRow(yield* s.releases);
		expect(waiting.status).toBe('approved');
		expect(waiting.$sync?.kingdee).toMatchObject({
			status: 'failed',
			message: expect.stringContaining('does not have the stock')
		});
		s.kingdee.stock = true;
		yield* s.crc.act({
			'credit_releases.update': [
				{
					target: yield* s.t.at('credit_releases', waiting.id),
					set: { audit_asked_at: Instant.unsafe('2026-10-15T05:00:00.000Z') }
				}
			]
		});
		yield* s.t.deliver();
		expect(s.kingdee.audits).toBe(1);
		expect(yield* s.read).toEqual(['9001 released']);
	})
);

it.live(
	'an approval is for the DO as it was: one changed since is not audited, and asks for another',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			const one = s.add('9001');
			yield* s.read;
			yield* s.approve();
			one.amount = '900.00';
			one.version += 1;
			yield* s.t.deliver();
			expect(s.kingdee.audits).toBe(0);
			expect(yield* s.read).toEqual(['9001 blocked']);
			expect(firstRow(yield* s.releases)).toMatchObject({
				bill_amount: '900.00',
				approval_status: 'none',
				route: null
			});
		})
);

it.live(
	'a release closes on what Kingdee shows, and its DO blocked once more opens the same one',
	() =>
		Effect.gen(function* () {
			const s = yield* setup();
			const [audited, voided, paid] = [s.add('9001'), s.add('9002'), s.add('9003')];
			expect(yield* s.read).toEqual(['9001 blocked', '9002 blocked', '9003 blocked']);
			// audited in Kingdee with nobody's approval here, and one never seen before its audit
			audited.checker = 7;
			s.add('9004').checker = 7;
			voided.cancelled = true;
			expect(yield* s.read).toEqual(['9001 bypassed', '9002 withdrawn', '9003 blocked']);
			s.kingdee.owed = '0';
			expect(yield* s.read).toEqual(['9001 bypassed', '9002 withdrawn', '9003 cleared']);
			// an audited DO is never judged by what its customer owes later
			s.kingdee.owed = '99999.00';
			paid.checker = 7;
			audited.checker = 0;
			audited.version += 1;
			expect(yield* s.read).toEqual(['9001 blocked', '9002 withdrawn', '9003 cleared']);
		})
);

it.live('sends nothing while writing to Kingdee is off, and tells who is to act', () =>
	Effect.gen(function* () {
		const s = yield* setup({ writes: false });
		s.add('9001');
		yield* s.read;
		yield* s.approve({ route: 'permanent', proposed_limit: '5000.00' });
		yield* s.t.deliver();
		expect([s.kingdee.limit, s.kingdee.audits]).toEqual(['1000.00', 0]);
		expect(yield* s.stands).toEqual(['9001 approved']);
		const titles = yield* s.t.db.rows(Schema.Struct({ title: Schema.String }), {
			text: 'SELECT DISTINCT title FROM sys_notification ORDER BY title',
			params: []
		});
		expect(titles.length).toBeGreaterThan(0);
	})
);

it('warns on an order that its customer has no room for, in the currency the limit is in', () => {
	const position = {
		currency: 'CNY',
		credit_limit: '10000.00',
		credit_used: '4000.00',
		credit_hold: false
	};
	expect(orderCreditAssessment(position, 'CNY', '5000.00')).toBeNull();
	expect(orderCreditAssessment(position, 'USD', '50000.00')).toBeNull();
	expect(orderCreditAssessment(position, 'CNY', '6500.00')).toEqual({
		held: false,
		currency: 'CNY',
		creditLimit: '10000.00',
		creditUsed: '4000.00',
		currentOver: null,
		projectedUsed: '10500.00',
		projectedOver: '500.00'
	});
	expect(
		orderCreditAssessment({ ...position, credit_used: '12500.00', credit_hold: true }, 'CNY', null)
	).toEqual({
		held: true,
		currency: 'CNY',
		creditLimit: '10000.00',
		creditUsed: '12500.00',
		currentOver: '2500.00',
		projectedUsed: null,
		projectedOver: null
	});
});
