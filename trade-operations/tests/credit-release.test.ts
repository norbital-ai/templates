import { createHash } from 'node:crypto';
import { describe, expect, it, layer } from '@effect/vitest';
import { Instant, type SnapshotQuery, type SyncCtx } from '@norbital-ai/fuselage';
import type { DatabaseResult } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { committed, held } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import {
	kingdeeCreditPolicy,
	kingdeeOrgCreditPolicy
} from '../src/integration/kingdee/configuration.js';
import {
	judge,
	readCreditReleaseSource
} from '../src/integration/kingdee/credit-release-source.js';
import {
	computeCreditExposure,
	creditBlockReasons,
	orderCreditAssessment,
	planCreditFormula,
	raiseAgreed,
	raiseToFit,
	releaseMove,
	resolveGlobalCreditPolicy,
	type DeliveryNow,
	type OpenRelease
} from '../src/lib/credit-release.js';
import { releaseAsker } from '../src/lib/order-review.js';
import { kingdeeCatalogue, kingdeeFixture, Ledger, ledger } from './kingdee-fixture.js';
import { settle } from './office.js';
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
	const unaudited = (
		isBlocked: boolean,
		content_hash = 'as approved',
		agreed = true
	): DeliveryNow => ({ kind: 'unaudited', content_hash, blocked: isBlocked, agreed });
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
			// the same DO, and its customer needs more than was agreed
			releaseMove(approved, unaudited(true, 'as approved', false)),
			releaseMove(approved, audited()),
			releaseMove(approved, audited('edited')),
			releaseMove(approved, { kind: 'void' })
		]).toEqual(['none', 'none', 'block', 'clear', 'block', 'release', 'bypass', 'withdraw']);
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
	const at = { limit: '100', creditDays: 30, controlRange: 3 };
	expect(creditBlockReasons({ ...at, used: '100', oldestDays: 30 })).toEqual([]);
	expect(creditBlockReasons({ ...at, used: '100.01', oldestDays: 31 })).toEqual([
		'over_limit',
		'overdue'
	]);
});

it('raises a limit just enough, only as far as was agreed, and never one lowered since', () => {
	expect(
		raiseToFit({ credit_limit: '1000.00', credit_used: '900.10' }, ['200.20', '0.05'])
	).toEqual({ raise_from: '1000.00', raise_to: '1100.35' });
	// what there is room for needs no raise
	expect(raiseToFit({ credit_limit: '1000.00', credit_used: '-50.00' }, ['200.00'])).toEqual({
		raise_from: '1000.00',
		raise_to: '1000.00'
	});
	const agreed = [{ raise_from: '1000.00', raise_to: '1100.00' }];
	expect([
		raiseAgreed('1000.00', '1100.00', agreed),
		raiseAgreed('1050.00', '1100.00', agreed),
		raiseAgreed('1000.00', '1100.01', agreed),
		raiseAgreed('999.99', '1100.00', agreed),
		raiseAgreed('999.99', '999.99', []),
		raiseAgreed('1000.00', '1000.01', [])
	]).toEqual([true, true, false, false, true, false]);
});

type Do = {
	readonly fid: string;
	readonly customer: Customer;
	amount: string;
	/** How often it was saved: Kingdee stamps every save, whether or not anything on it changed. */
	saves: number;
	status: number;
	checker: number;
	cancelled: boolean;
};
type Customer = '101' | '102';

/** What Kingdee keeps of one customer. */
type Account = {
	managed: boolean;
	limit: string;
	days: number;
	owed: string;
	/** The age of its oldest open receivable. */
	oldest: number | null;
};
const account = (): Account => ({
	managed: true,
	limit: '1000.00',
	days: 30,
	owed: '900.00',
	oldest: null
});
/** A Kingdee that keeps two customers' limits and DOs, releases one when asked, and can be short of stock or lose a reply. */
const fresh = () => ({
	enabled: '1',
	/** 1 the balance, 2 overdue receivables, 3 both. */
	range: '1',
	/** 0 off, 1 warns, 2 asks a password, 3 refuses. */
	control: 3,
	customers: { '101': account(), '102': account() },
	dos: new Array<Do>(),
	/** Release IDs already stamped in `t_Log.FDescription` by an earlier audit. */
	auditLog: new Set<string>(),
	stock: true,
	/** How often a DO really was audited, and a limit really raised. */
	audits: 0,
	raises: 0,
	losesReply: false
});
/** This test's Kingdee: each test starts from a fresh one, and the DOs of the tests before are gone from it. */
const kingdee = fresh();
const sha = (text: string) => createHash('sha256').update(text).digest('hex').toUpperCase();
const contents = (one: Do) => sha(`${one.customer}|${one.amount}`);
const shown = (one: Do) => ({
	fid: one.fid,
	checker_id: one.checker,
	checker: one.checker > 0 ? 'warehouse' : '',
	cancelled: one.cancelled,
	bill_no: `XOUT${one.fid}`,
	bill_on: '2026-10-15',
	customer_id: one.customer,
	stamp: one.saves,
	contents: contents(one),
	total: one.amount,
	order_fid: null
});
/** One customer's credit as Kingdee reads it to judge a DO. */
const credit = (customer_id: string, holds: Account) => ({
	customer_id,
	known_customer: true,
	currency: 'CNY',
	credit_limit: holds.limit,
	credit_days: holds.days,
	day_control: true,
	invoices_audited: holds.owed,
	invoices_paid: '0',
	refunds_unsettled: '0',
	receipts_unsettled: '0',
	advances_unsettled: '0',
	stock_out_audited: '0',
	stock_out_hooked: '0',
	oldest_days: holds.oldest,
	invalid_terms: 0
});
const waiting = (one: Do) => one.status === 0 && one.checker === 0 && !one.cancelled;
/** What the write does in Kingdee, by the rule its SQL goes by. */
const release = (args: Readonly<Record<string, unknown>>) => {
	const one = kingdee.dos.find(({ fid }) => fid === args['fid']);
	if (!one) return 'gone';
	if (one.cancelled) return 'void';
	if (one.status > 0 || one.checker > 0) return 'already_audited';
	const tag = `[release:${String(args['release_id'])}]`;
	if (kingdee.auditLog.has(tag)) return 'already_used';
	if (args['seen'] !== contents(one)) return 'changed';
	if (!kingdee.stock) return 'no_stock';
	const holds = kingdee.customers[one.customer];
	const approved = [
		...String(args['approved']).matchAll(
			/<do id="(\d+)" contents="([0-9A-F]{64})"(?: from="([\d.]+)" to="([\d.]+)")?\/>/g
		)
	].map(([, fid, seen, from, to]) => ({ fid, seen, from, to }));
	if (holds.managed && approved.some(({ fid, to }) => fid === one.fid && to !== undefined)) {
		const standing = approved.flatMap((agreed) => {
			const its = kingdee.dos.find(({ fid }) => fid === agreed.fid);
			return its && waiting(its) && its.customer === one.customer && contents(its) === agreed.seen
				? [{ ...agreed, amount: Number(its.amount) }]
				: [];
		});
		const limit = Number(holds.limit);
		const needed = standing.reduce((sum, { amount }) => sum + amount, Number(holds.owed));
		if (needed > limit) {
			const still = standing.filter(({ from }) => from !== undefined && Number(from) <= limit);
			if (still.length === 0) return 'limit_lowered';
			if (!still.some(({ to }) => Number(to) >= needed)) return 'more_needed';
			holds.limit = needed.toFixed(2);
			kingdee.raises += 1;
		}
	}
	one.status = 1;
	one.checker = Number(args['auditor']);
	kingdee.auditLog.add(tag);
	holds.owed = (Number(holds.owed) + Number(one.amount)).toFixed(2);
	kingdee.audits += 1;
	return 'audited';
};
let answers = 0;
const releasing = ledger({
	now: '2026-10-15T04:00:00.000Z',
	fixture: () =>
		kingdeeFixture(() => {
			const catalogue = kingdeeCatalogue();
			const [customer] = catalogue['/parties'] ?? [];
			if (customer === null || typeof customer !== 'object') throw new Error('No customer');
			return {
				...catalogue,
				'/parties': [
					...(catalogue['/parties'] ?? []),
					{ ...customer, external_code: '102', source_number: 'CUST-102', customer_name: 'Other' }
				]
			};
		}),
	source: (fixture) => (op) => {
		if (op.op !== 'call') return fixture.request(op);
		const { stmt, ...args } = op.arguments;
		const statement = String(stmt);
		/** A snapshot travels only when it is not the one the caller has. */
		const snapshot = (payload: object): Effect.Effect<DatabaseResult> => {
			const entries = JSON.stringify(payload);
			const fingerprint = sha(entries);
			answers += 1;
			return Effect.succeed({
				rows: [
					{
						fingerprint,
						oversized: false,
						entries: fingerprint === args['prior'] ? null : entries,
						observed_at: new Date(Date.UTC(2026, 9, 15, 4, 0, answers)).toISOString()
					}
				]
			});
		};
		const settings = {
			credit_enabled: kingdee.enabled,
			options: [
				{ mask: '83271', control_range: kingdee.range, control: kingdee.control, credit_object: 1 }
			],
			fields
		};
		const managed = Object.entries(kingdee.customers).filter(([, holds]) => holds.managed);
		if (statement.includes('kingdee-credit-control')) return snapshot(settings);
		if (/kingdee-(?:org|native)-credit/.test(statement))
			return snapshot({
				...settings,
				customers: managed.map(([code, holds]) => credit(code, holds))
			});
		if (statement.includes('kingdee-credit-release')) {
			// Kingdee moves a DO's stamp at every save: nothing here goes by it
			expect(statement).not.toContain('FOperDate');
			expect(op.transaction).toBe('serializable');
			const watched = new Set(
				[...String(args['ids']).matchAll(/<id>(\d+)<\/id>/g)].map(([, fid]) => fid)
			);
			const judged = kingdee.dos.filter(
				(one) => waiting(one) && kingdee.customers[one.customer].managed
			);
			return snapshot({
				...settings,
				customers: managed
					.filter(([code]) => judged.some(({ customer }) => customer === code))
					.map(([code, holds]) => credit(code, holds)),
				unaudited: judged.map(shown),
				watched: kingdee.dos.filter(({ fid }) => watched.has(fid)).map(shown)
			});
		}
		if (statement.includes('/* kingdee-credit-write */')) {
			// the limit and the audit are one Kingdee transaction, guarded against reuse across un-audits
			expect(op.transaction).toBe('serializable');
			expect(statement).toContain('IF @status>0 OR @checker>0');
			expect(statement).toContain("FFunctionID='K030501' AND CHARINDEX(@tag,FDescription)>0");
			expect(args['release_id']).toEqual(expect.any(String));
			const outcome = release(args);
			if (!kingdee.losesReply) return Effect.succeed({ rows: [{ outcome }] });
			kingdee.losesReply = false;
			return Effect.fail(new FacilityFailure({ kind: 'timeout', message: 'the reply was lost' }));
		}
		return fixture.request(op);
	}
});

const setup = Effect.fnUntraced(function* (over: { policy?: string; writes?: boolean } = {}) {
	const { t, fixture } = yield* Ledger;
	Object.assign(kingdee, fresh());
	const admin = yield* t.as(t.admin);
	const finance = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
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
	/** The DOs this test made: it reads only their releases. */
	const mine = new Set<string>();
	const add = (fid: string, amount = '200.00', customer: Customer = '101') => {
		const one: Do = { fid, customer, amount, saves: 1, status: 0, checker: 0, cancelled: false };
		kingdee.dos.push(one);
		mine.add(fid);
		return one;
	};
	const releases = admin
		.query({ credit_releases: { order_by: [{ delivery_fid: 'asc' }, { external_code: 'asc' }] } })
		.pipe(
			Effect.map(({ credit_releases }) =>
				credit_releases.rows.filter(({ delivery_fid }) => mine.has(delivery_fid))
			)
		);
	const stands = releases.pipe(
		Effect.map((rows) => rows.map((row) => `${row.delivery_fid} ${row.status}`))
	);
	const read = Effect.gen(function* () {
		yield* t.pull('credit_snapshots');
		yield* t.pull('credit_releases');
		return yield* stands;
	});
	const one = Effect.fnUntraced(function* (fid: string) {
		const matching = (yield* releases).filter(({ delivery_fid }) => delivery_fid === fid);
		const active = matching.find(({ source_status }) => source_status === 'blocked');
		return firstRow(active ? [active] : matching.slice(-1));
	});
	/** Asks for these DOs' release, together. */
	const ask = Effect.fnUntraced(function* (
		fids: readonly string[],
		route: 'one_time' | 'permanent' = 'one_time'
	) {
		const targets = yield* Effect.forEach(fids, (fid) =>
			Effect.flatMap(one(fid), ({ id }) => t.target('credit_releases', id))
		);
		return yield* finance.act({
			'credit_releases.update': targets.map((target) => ({
				target,
				set: { approval_status: 'approved' as const, route, reason: 'A good customer' }
			}))
		});
	});
	const approve = Effect.fnUntraced(function* (...asked: Parameters<typeof ask>) {
		const done = [kingdee.audits, kingdee.raises];
		const request = held(yield* ask(...asked));
		// nothing reaches Kingdee while its approvers decide
		yield* t.deliver();
		expect([kingdee.audits, kingdee.raises]).toEqual(done);
		yield* manager.approvals.decide(request, { decision: 'approve' });
	});
	/** Kingdee is asked once more to let an approved DO through. */
	const again = Effect.fnUntraced(function* (fid: string) {
		const { id } = yield* one(fid);
		yield* finance.act({
			'credit_releases.update': [
				{
					target: yield* t.target('credit_releases', id),
					set: { audit_asked_at: Instant.unsafe('2026-10-15T05:00:00.000Z') }
				}
			]
		});
		yield* t.deliver();
	});
	/** What Kingdee said the last time it would not. */
	const refusal = (fid: string) =>
		Effect.map(one(fid), ({ $sync }) => $sync?.kingdee?.message ?? null);
	const { '101': customer } = kingdee.customers;
	return {
		t,
		fixture,
		instance,
		kingdee,
		customer,
		add,
		admin,
		finance,
		manager,
		releases,
		one,
		stands,
		read,
		ask,
		approve,
		again,
		refusal
	};
});

// One workspace and one scripted Kingdee: each test judges its own DOs, of their own numbers. Writing to Kingdee
// switched off leaves its approval unsent, so that test runs last.
layer(releasing, { excludeTestServices: true })('a credit release', (it) => {
	it.effect(
		'a release its approvers hold stops no other, and its customer’s figures stay live',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const asked = s.add('9001');
				s.add('9002', '200.00', '102');
				expect(yield* s.read).toEqual(['9001 blocked', '9002 blocked']);
				const request = held(yield* s.ask(['9001'], 'permanent'));
				// the customer pays part of what it owes, and another customer's DO is saved
				s.customer.owed = '850.00';
				s.add('9003', '300.00', '102');
				expect(yield* s.read).toEqual(['9001 approved', '9002 blocked', '9003 blocked']);
				const waits = yield* s.one('9001');
				expect(waits.$approval).toBeDefined();
				const { credit_snapshots } = yield* s.admin.query({
					credit_snapshots: { where: { party: { eq: waits.party } } }
				});
				expect(firstRow(credit_snapshots.rows).credit_used).toBe('850.00');
				s.kingdee.customers['102'].owed = '0';
				expect(yield* s.read).toEqual(['9001 approved', '9002 cleared', '9003 cleared']);
				// what is approved is what was asked for: the DO grew meanwhile
				asked.amount = '260.00';
				yield* s.read;
				yield* s.manager.approvals.decide(request, { decision: 'approve' });
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.customer.limit]).toEqual([0, '1000.00']);
				expect((yield* s.read)[0]).toBe('9001 blocked');
				expect(yield* s.one('9001')).toMatchObject({
					approval_status: 'none',
					bill_amount: '260.00',
					raise_to: null
				});
			})
	);

	it.effect('a DO saved again as it was keeps its approval, and one changed asks for another', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			const same = s.add('9101');
			const changed = s.add('9102');
			yield* s.read;
			yield* s.approve(['9101', '9102']);
			same.saves += 1;
			changed.saves += 1;
			changed.amount = '900.00';
			yield* s.t.deliver();
			expect([s.kingdee.audits, same.checker > 0, changed.checker]).toEqual([1, true, 0]);
			expect(yield* s.refusal('9102')).toContain('changed in Kingdee');
			expect(yield* s.read).toEqual(['9101 released', '9102 blocked']);
			expect(yield* s.one('9102')).toMatchObject({
				bill_amount: '900.00',
				approval_status: 'none',
				route: null
			});
			// and it can be approved again
			yield* s.approve(['9102']);
			yield* s.t.deliver();
			expect(yield* s.read).toEqual(['9101 released', '9102 released']);
		})
	);

	it.effect('raises of one customer end at a limit that lets all of its DOs through', () =>
		Effect.gen(function* () {
			// asked for together, they are one request
			const s = yield* setup();
			s.add('9201', '200.00');
			s.add('9202', '300.00');
			yield* s.read;
			yield* s.approve(['9201', '9202'], 'permanent');
			expect((yield* s.releases).map(({ raise_from, raise_to }) => [raise_from, raise_to])).toEqual(
				[
					['1000.00', '1400.00'],
					['1000.00', '1400.00']
				]
			);
			yield* s.t.deliver();
			expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['1400.00', 1, 2]);
			expect(yield* s.read).toEqual(['9201 released', '9202 released']);

			// asked for one after the other, the second counts the first, which still waits for its stock
			const later = yield* setup();
			later.add('9211', '200.00');
			later.add('9212', '300.00');
			yield* later.read;
			later.kingdee.stock = false;
			yield* later.approve(['9211'], 'permanent');
			yield* later.t.deliver();
			expect(later.customer.limit).toBe('1000.00');
			yield* later.approve(['9212'], 'permanent');
			expect(yield* later.one('9212')).toMatchObject({ raise_to: '1400.00' });
			later.kingdee.stock = true;
			yield* later.t.deliver();
			yield* later.again('9211');
			expect([later.customer.limit, later.kingdee.audits]).toEqual(['1400.00', 2]);
			expect(yield* later.read).toEqual(['9211 released', '9212 released']);
		})
	);

	it.effect(
		'a limit finance lowered on purpose is never raised again by an approval of before',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				s.add('9301');
				yield* s.read;
				s.kingdee.stock = false;
				yield* s.approve(['9301'], 'permanent');
				yield* s.t.deliver();
				expect(yield* s.refusal('9301')).toContain('does not have the stock');
				s.kingdee.stock = true;
				s.customer.limit = '500.00';
				yield* s.again('9301');
				expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['500.00', 0, 0]);
				expect(yield* s.refusal('9301')).toContain('lowered in Kingdee');
				expect(yield* s.read).toEqual(['9301 blocked']);
				// asked again, it starts from the limit there is now
				yield* s.approve(['9301'], 'permanent');
				expect(yield* s.one('9301')).toMatchObject({ raise_from: '500.00', raise_to: '1100.00' });
				yield* s.t.deliver();
				expect([s.customer.limit, s.kingdee.audits]).toEqual(['1100.00', 1]);

				// a limit that went up after the approval and came down again was lowered too
				const seen = yield* setup();
				seen.add('9311', '400.00');
				yield* seen.read;
				seen.kingdee.stock = false;
				yield* seen.approve(['9311'], 'permanent');
				yield* seen.t.deliver();
				seen.customer.limit = '1200.00';
				expect(yield* seen.read).toEqual(['9311 approved']);
				expect(yield* seen.one('9311')).toMatchObject({ raise_from: '1200.00' });
				seen.customer.limit = '1000.00';
				seen.kingdee.stock = true;
				expect(yield* seen.read).toEqual(['9311 blocked']);
				yield* seen.t.deliver();
				expect([seen.customer.limit, seen.kingdee.audits]).toEqual(['1000.00', 0]);
			})
	);

	it.effect(
		'a raise goes no further than was agreed: more needed writes nothing and asks again',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				s.add('9401');
				yield* s.read;
				yield* s.approve(['9401'], 'permanent');
				s.customer.owed = '950.00';
				yield* s.t.deliver();
				expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['1000.00', 0, 0]);
				expect(yield* s.refusal('9401')).toContain('higher credit limit than was approved');
				expect(yield* s.read).toEqual(['9401 blocked']);

				// less than agreed is raised by just that, and a limit raised further meanwhile stays
				const less = yield* setup();
				less.add('9411');
				yield* less.read;
				yield* less.approve(['9411'], 'permanent');
				less.customer.owed = '850.00';
				yield* less.t.deliver();
				expect([less.customer.limit, less.kingdee.audits]).toEqual(['1050.00', 1]);
				const higher = yield* setup();
				higher.add('9421');
				yield* higher.read;
				yield* higher.approve(['9421'], 'permanent');
				higher.customer.limit = '9000.00';
				yield* higher.t.deliver();
				expect([higher.customer.limit, higher.kingdee.raises, higher.kingdee.audits]).toEqual([
					'9000.00',
					0,
					1
				]);
			})
	);

	it.effect('sent twice, or with its reply lost, a release changes Kingdee once', () =>
		Effect.gen(function* () {
			for (const [route, fid, limit, raises] of [
				['one_time', '9501', '1000.00', 0],
				['permanent', '9511', '1100.00', 1]
			] as const) {
				const s = yield* setup();
				s.add(fid);
				yield* s.read;
				yield* s.approve([fid], route);
				// the first reply is lost after Kingdee has done it: sent again, it finds its work done
				s.kingdee.losesReply = true;
				yield* s.t.deliver();
				s.t.clock.advance('1h');
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.kingdee.raises, s.customer.limit]).toEqual([1, raises, limit]);
				expect(yield* s.read).toEqual([`${fid} released`]);
				expect(yield* s.one(fid)).toMatchObject({ released_by: 'warehouse' });
				yield* s.t.deliver();
				expect(s.kingdee.audits).toBe(1);
			}
		})
	);

	it.effect(
		'offers a raise only where a higher limit helps, and one request of a customer at a time',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				Object.assign(s.kingdee, { range: '3' });
				Object.assign(s.customer, { owed: '0', oldest: 90 });
				s.add('9601');
				s.add('9602');
				yield* s.read;
				expect((yield* s.one('9601')).block_reasons).toEqual(['overdue']);
				expect(yield* Effect.flip(s.ask(['9601'], 'permanent'))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.credit_raise_overdue_only'
				});
				const request = held(yield* s.ask(['9601']));
				expect(yield* Effect.flip(s.ask(['9602']))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.credit_release_open_request'
				});
				yield* s.manager.approvals.decide(request, { decision: 'approve' });
				yield* s.t.deliver();
				// the other DO of the customer is no part of it, and the limit stays
				expect(yield* s.read).toEqual(['9601 released', '9602 blocked']);
				expect([s.kingdee.audits, s.customer.limit]).toEqual([1, '1000.00']);
			})
	);

	it.effect(
		'judges an unaudited DO by the setting Kingdee itself goes by, and one it lets through opens nothing',
		() =>
			Effect.gen(function* () {
				let next = 9700;
				for (const policy of [kingdeeOrgCreditPolicy, kingdeeCreditPolicy]) {
					const s = yield* setup({ policy });
					// each case is one DO alone: the one before is voided first
					const asked = Effect.fnUntraced(function* (owed: string) {
						for (const one of s.kingdee.dos) one.cancelled = true;
						s.customer.owed = owed;
						const fid = String((next += 1));
						s.add(fid);
						yield* s.read;
						return (yield* s.releases).flatMap((row) =>
							row.delivery_fid === fid ? [row.block_reasons] : []
						);
					});
					// a DO of 200, against a limit of 1,000
					expect(yield* asked('900.00'), policy).toEqual([['over_limit']]);
					expect(yield* asked('800.00'), 'exactly at the limit').toEqual([]);
				}
				// each setting, as the read judges a DO of 200 by it under either policy
				for (const isOrgPolicy of [true, false]) {
					const asked = (
						set: Partial<ReturnType<typeof fresh>>,
						customer: Partial<Account> = {}
					) => {
						const holds = { ...fresh(), ...set };
						const policy = resolveGlobalCreditPolicy({
							isOrgPolicy,
							creditEnabled: holds.enabled,
							options: [
								{
									mask: '83271',
									control_range: holds.range,
									control: holds.control,
									credit_object: 1
								}
							],
							fields
						});
						if (!policy.ok) throw new Error(policy.reason);
						const of = { ...account(), ...customer };
						const said = judge(policy, of.managed ? credit('101', of) : undefined, '200.00');
						return said.kind === 'judged' ? said.reasons : said.reason;
					};
					expect(asked({}), String(isOrgPolicy)).toEqual(['over_limit']);
					expect(asked({}, { owed: '800.00' }), 'exactly at the limit').toEqual([]);
					// by the balance alone, an overdue invoice is no reason
					expect(asked({}, { owed: '0', oldest: 45 })).toEqual([]);
					expect(asked({ range: '2' }, { oldest: 45 })).toEqual(['overdue']);
					expect(asked({ range: '3' }, { oldest: 45 })).toEqual(['over_limit', 'overdue']);
					expect(asked({}, { managed: false })).toEqual([]);
					for (const off of [{ enabled: '0' }, { control: 0 }, { control: 1 }])
						expect(asked(off), JSON.stringify(off)).toEqual([]);
				}
			})
	);

	it.effect(
		'what Kingdee will not audit stays approved with the reason, until it is asked again',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				s.add('9801');
				yield* s.read;
				yield* s.approve(['9801']);
				s.kingdee.stock = false;
				yield* s.t.deliver();
				const waits = yield* s.one('9801');
				expect(waits.status).toBe('approved');
				expect(waits.$sync?.kingdee).toMatchObject({
					status: 'failed',
					message: expect.stringContaining('does not have the stock')
				});
				s.kingdee.stock = true;
				yield* s.again('9801');
				expect(s.kingdee.audits).toBe(1);
				expect(yield* s.read).toEqual(['9801 released']);
			})
	);

	it.effect('un-auditing leaves applied releases locked and opens a fresh block cycle', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			const [audited, voided, paid, releasedDo] = [
				s.add('9901'),
				s.add('9902'),
				s.add('9903'),
				s.add('9905')
			];
			expect(yield* s.read).toEqual([
				'9901 blocked',
				'9902 blocked',
				'9903 blocked',
				'9905 blocked'
			]);
			// 9905 is formally approved and audited in Kingdee
			yield* s.approve(['9905']);
			yield* s.t.deliver();
			// 9901 is audited in Kingdee without approval here; 9904 was never seen before audit
			audited.status = 1;
			audited.checker = 7;
			const neverBlocked = s.add('9904');
			neverBlocked.status = 1;
			neverBlocked.checker = 7;
			voided.cancelled = true;
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9902 withdrawn',
				'9903 blocked',
				'9905 released'
			]);
			const firstBypass = yield* s.one('9901');
			const firstRelease = yield* s.one('9905');
			s.customer.owed = '0';
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9902 withdrawn',
				'9903 cleared',
				'9905 released'
			]);
			// an audited DO is never judged by what its customer owes later; un-auditing opens fresh cycles
			s.customer.owed = '99999.00';
			paid.status = 1;
			paid.checker = 7;
			audited.status = 0;
			audited.checker = 0;
			releasedDo.status = 0;
			releasedDo.checker = 0;
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9901 blocked',
				'9902 withdrawn',
				'9903 cleared',
				'9905 released',
				'9905 blocked'
			]);
			const all9901 = (yield* s.releases).filter(({ delivery_fid }) => delivery_fid === '9901');
			const all9905 = (yield* s.releases).filter(({ delivery_fid }) => delivery_fid === '9905');
			expect(
				all9901.map(({ external_code, source_status }) => [external_code, source_status])
			).toEqual([
				['do:9901', 'bypassed'],
				['do:9901:2', 'blocked']
			]);
			expect(
				all9905.map(({ external_code, source_status, approval_status }) => [
					external_code,
					source_status,
					approval_status
				])
			).toEqual([
				['do:9905', 'released', 'approved'],
				['do:9905:2', 'blocked', 'none']
			]);
			expect(all9901[0]?.id).toBe(firstBypass.id);
			expect(all9905[0]?.id).toBe(firstRelease.id);
			expect(all9905[1]?.id).not.toBe(firstRelease.id);
			// the new cycle has a fresh release ID, so approving it audits Kingdee once more without touching cycle 1
			yield* s.approve(['9905']);
			yield* s.t.deliver();
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9901 blocked',
				'9902 withdrawn',
				'9903 cleared',
				'9905 released',
				'9905 released'
			]);
			expect(s.kingdee.audits).toBe(2);
		})
	);

	it.effect(
		'locks applied releases and sync fields against administrators, sync writes, and duplicate open blocks',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const [releasedDo, bypassedDo, blockedDo] = [s.add('9921'), s.add('9922'), s.add('9923')];
				yield* s.read;
				yield* s.approve(['9921']);
				yield* s.t.deliver();
				bypassedDo.status = 1;
				bypassedDo.checker = 7;
				expect(yield* s.read).toEqual(['9921 released', '9922 bypassed', '9923 blocked']);

				const releasedRow = yield* s.one('9921');
				const bypassedRow = yield* s.one('9922');
				const blockedRow = yield* s.one('9923');

				// Administrator cannot edit released or bypassed rows
				expect(
					yield* Effect.flip(
						s.admin.act({
							'credit_releases.update': [
								{
									target: yield* s.t.target('credit_releases', releasedRow.id),
									set: { reason: 'tamper' }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_release_locked' });
				expect(
					yield* Effect.flip(
						s.admin.act({
							'credit_releases.update': [
								{
									target: yield* s.t.target('credit_releases', bypassedRow.id),
									set: { source_status: 'blocked' }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_release_locked' });

				// Administrator cannot edit sync-owned fields on an open blocked row
				for (const set of [
					{ source_status: 'cleared' as const },
					{ bill_amount: '1.00' },
					{ released_by: 'someone' },
					{ content_hash: '0'.repeat(64) },
					{ approved_content_hash: '0'.repeat(64) },
					{ external_code: 'do:9923:fake' }
				]) {
					expect(
						yield* Effect.flip(
							s.admin.act({
								'credit_releases.update': [
									{ target: yield* s.t.target('credit_releases', blockedRow.id), set }
								]
							})
						)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_release_sync_field' });
				}

				// Even sync writes are stopped by the database lock on released and bypassed rows
				expect(
					yield* Effect.flip(
						s.t.syncs.write('credit_releases.sync.kingdee', [
							{
								$id: releasedRow.external_code,
								external_code: releasedRow.external_code,
								source: s.instance,
								bill_amount: '1.00',
								observed_at: '2026-10-15T06:00:00.000Z'
							}
						])
					)
				).toMatchObject({
					_tag: 'ActRefused',
					code: 'locked',
					key: 'errors.credit_release_locked'
				});
				expect(
					yield* Effect.flip(
						s.t.syncs.write('credit_releases.sync.kingdee', [
							{
								$id: bypassedRow.external_code,
								external_code: bypassedRow.external_code,
								source: s.instance,
								bill_amount: '1.00',
								observed_at: '2026-10-15T06:00:00.000Z'
							}
						])
					)
				).toMatchObject({
					_tag: 'ActRefused',
					code: 'locked',
					key: 'errors.credit_release_locked'
				});
				expect(
					yield* Effect.flip(
						s.t.syncs.write('credit_releases.sync.kingdee', [
							{
								$id: bypassedRow.external_code,
								external_code: bypassedRow.external_code,
								source: s.instance,
								source_status: 'blocked',
								observed_at: '2026-10-15T06:00:00.000Z'
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', code: 'invalid_input' });

				// Partial unique constraint allows at most one open blocked cycle per (source, delivery_fid)
				expect(
					yield* Effect.flip(
						s.admin.act({
							'credit_releases.create': [
								{
									external_code: 'do:9923:dup',
									source: blockedRow.source,
									delivery_fid: blockedDo.fid,
									bill_number: `XOUT${blockedDo.fid}`,
									party: blockedRow.party,
									currency: 'CNY',
									source_status: 'blocked',
									observed_at: Instant.unsafe('2026-10-15T06:00:00.000Z')
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', code: 'unique' });

				// Live credit_snapshots are re-checked when the manager approves a held permanent request
				// (after 9921 audited for 200, customer.owed is 1100.00, so 9923 asks for raise_from 1000 -> raise_to 1300)
				const request = held(yield* s.ask(['9923'], 'permanent'));
				s.customer.owed = '1160.00';
				yield* s.t.pull('credit_snapshots');
				expect(
					yield* Effect.flip(s.manager.approvals.decide(request, { decision: 'approve' }))
				).toMatchObject({
					_tag: 'ActRefused',
					code: 'refused',
					field: 'route',
					message: expect.stringContaining('higher credit limit')
				});
				// A limit lowered below raise_from while awaiting approval is also refused
				s.customer.owed = '1100.00';
				s.customer.limit = '950.00';
				yield* s.t.pull('credit_snapshots');
				expect(
					yield* Effect.flip(s.manager.approvals.decide(request, { decision: 'approve' }))
				).toMatchObject({
					_tag: 'ActRefused',
					code: 'refused',
					field: 'route',
					message: expect.stringContaining('higher credit limit')
				});
				// Once live figures return within what was agreed, approval succeeds
				s.customer.limit = '1000.00';
				yield* s.t.pull('credit_snapshots');
				yield* s.manager.approvals.decide(request, { decision: 'approve' });
				yield* s.t.deliver();
				expect(yield* s.read).toEqual(['9921 released', '9922 bypassed', '9923 released']);
				expect(releasedDo.checker > 0).toBe(true);
			})
	);

	it.effect('preserves a concurrent approval committed during readCreditReleaseSource', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			const concurrentDo = s.add('9931');
			expect(yield* s.read).toEqual(['9931 blocked']);
			const row = yield* s.one('9931');
			let approvedMidPoll = false;
			const config: SyncCtx<'kingdee'>['configuration'] = {
				...s.fixture.configuration(),
				creditAccount: s.fixture.configuration().writeAccount,
				creditPolicy: kingdeeOrgCreditPolicy,
				directWriteCreditLimit: true
			};
			const query: SnapshotQuery['query'] = (request) =>
				Effect.gen(function* () {
					// Right after openReleases (before where approvedBefore used to query), approve the release.
					if (!approvedMidPoll && 'parties' in request) {
						approvedMidPoll = true;
						committed(
							yield* s.admin
								.act({
									'credit_releases.update': [
										{
											target: yield* s.t.target('credit_releases', row.id).pipe(Effect.orDie),
											set: {
												approval_status: 'approved',
												route: 'one_time',
												reason: 'Approved mid-poll'
											}
										}
									]
								})
								.pipe(Effect.orDie)
						);
					}
					return yield* s.admin.query(request).pipe(Effect.orDie);
				});
			const fakeCtx: Pick<SyncCtx<'kingdee'>, 'configuration' | 'request'> & SnapshotQuery = {
				configuration: config,
				query,
				request: (op) => {
					if (op.op !== 'call') return s.fixture.request(op);
					expect(op.transaction).toBe('serializable');
					const entries = JSON.stringify({
						credit_enabled: s.kingdee.enabled,
						options: [
							{
								mask: '83271',
								control_range: s.kingdee.range,
								control: s.kingdee.control,
								credit_object: 1
							}
						],
						fields,
						customers: [credit('101', s.customer)],
						unaudited: [shown(concurrentDo)],
						watched: [shown(concurrentDo)]
					});
					return Effect.succeed({
						rows: [
							{
								fingerprint: sha(entries),
								oversized: false,
								entries,
								observed_at: '2026-10-15T06:30:00.000Z'
							}
						]
					});
				}
			};

			const page = yield* readCreditReleaseSource(row.source, null, fakeCtx);
			expect(approvedMidPoll).toBe(true);
			const emitted = page.rows.find((one) => one.external_code === row.external_code);
			if (!emitted) throw new Error('Expected emitted row for 9931');
			expect(emitted).not.toHaveProperty('approval_status');
			expect(emitted).not.toHaveProperty('route');
			expect(emitted).not.toHaveProperty('approved_content_hash');

			// Applying the emitted row via sync must keep the concurrently committed approval intact
			yield* s.t.syncs.write('credit_releases.sync.kingdee', [
				{ ...emitted, $version: 'force-write', source: row.source }
			]);
			expect(yield* s.one('9931')).toMatchObject({
				source_status: 'blocked',
				approval_status: 'approved',
				route: 'one_time',
				approved_content_hash: contents(concurrentDo)
			});
		})
	);

	it.effect(
		'refuses reusing the same release ID after an out-of-band Kingdee un-audit before readback',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const targetDo = s.add('9941');
				const statusOnlyDo = s.add('9942');
				yield* s.read;
				yield* s.approve(['9941'], 'permanent');
				// Audit succeeds in Kingdee (stamping the release ID in t_Log), then the reply is lost before readback
				s.kingdee.losesReply = true;
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.kingdee.raises, s.customer.limit]).toEqual([1, 1, '1100.00']);
				expect(targetDo.status).toBe(1);
				expect(targetDo.checker > 0).toBe(true);

				// Before readback, someone un-audits the DO in Kingdee
				targetDo.status = 0;
				targetDo.checker = 0;

				// Retrying with the same release ID is refused instead of auditing a second time
				s.t.clock.advance('1h');
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.kingdee.raises]).toEqual([1, 1]);
				expect([targetDo.status, targetDo.checker]).toEqual([0, 0]);
				expect(yield* s.refusal('9941')).toContain('already used');

				// Clicking "Audit again" on the same release row is also refused
				yield* s.again('9941');
				expect([s.kingdee.audits, s.kingdee.raises]).toEqual([1, 1]);
				expect(yield* s.refusal('9941')).toContain('already used');

				// A DO with FStatus > 0 (even if FCheckerID = 0) is treated as already_audited, matching deliveryWaits
				yield* s.approve(['9942'], 'one_time');
				statusOnlyDo.status = 1;
				statusOnlyDo.checker = 0;
				yield* s.t.deliver();
				expect(s.kingdee.audits).toBe(1);
				expect(yield* s.refusal('9942')).toBeNull();
			})
	);

	it.effect('sends nothing while writing to Kingdee is off, and tells who is to act', () =>
		Effect.gen(function* () {
			const { t } = yield* Ledger;
			const logistics = t.member(['logistics'], { teams: ['logistics'] });
			/** What logistics was told of this delivery, once the half minute has passed. */
			const told = Effect.gen(function* () {
				yield* settle(t);
				yield* t.run_due();
				const rows = yield* t.db.rows(Schema.Struct({ key: Schema.String }), {
					text: `SELECT recipient #>> '{i18n,title,key}' AS key FROM sys_notification
						WHERE member = $1 AND body LIKE '%9991%' ORDER BY at`,
					params: [logistics.id]
				});
				return rows.map(({ key }) => key.replace(/^notifications\.orders\.|_(one|many)$/g, ''));
			});
			const s = yield* setup({ writes: false });
			// what the tests before this one did is told first
			expect(yield* told).toEqual([]);
			s.add('9991');
			yield* s.read;
			expect(yield* told).toEqual(['credit_blocked']);
			yield* s.approve(['9991'], 'permanent');
			yield* s.t.deliver();
			expect([s.customer.limit, s.kingdee.audits]).toEqual(['1000.00', 0]);
			expect(yield* s.stands).toEqual(['9991 approved']);
			expect(yield* told).toEqual(['credit_blocked', 'credit_approved']);
		})
	);
});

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

it('is asked for by Finance and managers on any order, and by a salesperson on their own', () => {
	const seller = fixtureId('sys_user', 'seller');
	const member = {
		kind: 'member' as const,
		id: seller,
		email: null,
		phone: null,
		external: false,
		teams: [],
		team_path: [],
		admin: false,
		party: null
	};
	const own = { direction: 'sales' as const, owner: seller, kingdee: null };
	const colleagues = { ...own, owner: fixtureId('sys_user', 'colleague') };
	const sales = { actor: member, policies: ['sales', 'all_orders'] as const };
	expect(releaseAsker(sales, own)).toBe('may');
	expect(releaseAsker(sales, colleagues)).toBe('may_not');
	// a delivery order of no order here, and one whose order is still being read
	expect(releaseAsker(sales, null)).toBe('may_not');
	expect(releaseAsker(sales, undefined)).toBe('reading');
	for (const policy of ['finance', 'manager'] as const)
		expect(releaseAsker({ actor: member, policies: [policy] }, colleagues)).toBe('may');
	expect(releaseAsker({ actor: { ...member, admin: true }, policies: [] }, colleagues)).toBe('may');
	expect(releaseAsker({ actor: member, policies: ['logistics'] }, own)).toBe('may_not');
	expect(releaseAsker({ actor: null, policies: ['finance'] }, own)).toBe('may_not');
});
