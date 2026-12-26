import { createHash } from 'node:crypto';
import { describe, expect, it, layer } from '@effect/vitest';
import { Instant, instance_id, type SnapshotQuery, type SyncCtx } from '@norbital-ai/fuselage';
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
	allocateDeliverySlots,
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

it('allocates ordered DO slots within a credit limit ceiling', () => {
	const dos = [
		{ fid: '1', amount: '200.00' },
		{ fid: '2', amount: '300.00' },
		{ fid: '3', amount: '500.00' }
	];
	// Full fit: limit 1000 -> cap 1900 fits all 3 DOs
	expect(allocateDeliverySlots('1000.00', '1900.00', '900.00', dos)).toMatchObject({
		fitting: dos,
		overflow: [],
		usedAfter: '1900.00',
		limitNeeded: '1900.00',
		availableAfter: '0.00'
	});
	// Partial cap: cap 1400 fits DO 1 & DO 2 (500 total), leaving DO 3 blocked
	expect(allocateDeliverySlots('1000.00', '1400.00', '900.00', dos)).toMatchObject({
		fitting: dos.slice(0, 2),
		overflow: dos.slice(2),
		usedAfter: '1400.00',
		limitNeeded: '1400.00',
		availableAfter: '0.00'
	});
	// Zero fit: cap 1050 cannot fit even the first 200 DO when owed is 900
	expect(allocateDeliverySlots('1000.00', '1050.00', '900.00', dos)).toMatchObject({
		fitting: [],
		overflow: dos,
		usedAfter: '900.00',
		limitNeeded: '1000.00',
		availableAfter: '150.00'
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
	/** Per-DO stock override (defaults to `kingdee.stock`). */
	stock?: boolean;
	/** Linked Kingdee SO `FInterID`, when the DO came from a sales order. */
	order_fid?: string | null;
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
/** A Kingdee that keeps two customers' limits and DOs, releases them by slot order, and can be short of stock or lose a reply. */
const fresh = () => ({
	enabled: '1',
	/** 1 the balance, 2 overdue receivables, 3 both. */
	range: '1',
	/** 0 off, 1 warns, 2 asks a password, 3 refuses. */
	control: 3,
	customers: { '101': account(), '102': account() },
	dos: new Array<Do>(),
	/** Release tags already stamped in `t_Log.FDescription` by an earlier audit. */
	auditLog: new Set<string>(),
	stock: true,
	/** How often a DO really was audited, and a limit really raised. */
	audits: 0,
	raises: 0,
	losesReply: false
});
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
	order_fid: one.order_fid ?? null
});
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
/** What the write does in Kingdee, matching `releaseSql` in `credit-limit-write.ts`. */
const release = (args: Readonly<Record<string, unknown>>) => {
	const one = kingdee.dos.find(({ fid }) => fid === args['fid']);
	if (!one) return 'gone';
	if (one.cancelled) return 'void';
	if (one.status > 0 || one.checker > 0) return 'already_audited';
	const tag = `[release:${String(args['release_id'])}]`;
	if (kingdee.auditLog.has(tag)) return 'already_used';
	if (args['seen'] !== contents(one)) return 'changed';
	if (!(one.stock ?? kingdee.stock)) return 'no_stock';
	const holds = kingdee.customers[one.customer];
	const approved = [
		...String(args['approved']).matchAll(
			/<do seq="(\d+)" id="(\d+)" contents="([0-9A-F]{64})"(?: from="([\d.]+)" to="([\d.]+)")?\/>/g
		)
	]
		.map(([, seq, fid, seen, from, to]) => ({ seq: Number(seq), fid, seen, from, to }))
		.sort((a, b) => a.seq - b.seq);
	const ownApproved = approved.find(({ fid, to }) => fid === one.fid && to !== undefined);
	if (
		holds.managed &&
		ownApproved &&
		ownApproved.from !== undefined &&
		ownApproved.to !== undefined
	) {
		const limit = Number(holds.limit);
		const owed = Number(holds.owed);
		const afterSelf = owed + Number(one.amount);
		const agreedFrom = Number(ownApproved.from);
		const agreedTo = Number(ownApproved.to);
		if (afterSelf > limit) {
			if (agreedFrom > limit) return 'limit_lowered';
			if (afterSelf > agreedTo) return 'more_needed';
		}
		if (agreedFrom <= limit && agreedTo > limit && afterSelf <= agreedTo) {
			let run = afterSelf;
			for (const entry of approved) {
				if (entry.fid === one.fid) continue;
				const its = kingdee.dos.find(({ fid }) => fid === entry.fid);
				if (!its || !waiting(its) || its.customer !== one.customer || contents(its) !== entry.seen)
					continue;
				if (run + Number(its.amount) <= agreedTo) run += Number(its.amount);
			}
			if (run > limit) {
				holds.limit = run.toFixed(2);
				kingdee.raises += 1;
			}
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
	yield* admin.update.sys_integration([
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
	]);
	yield* t.pull('parties');
	// Close any leftover open release from an earlier test in this shared ledger
	yield* t.pull('credit_releases');
	const mine = new Set<string>();
	const add = (
		fid: string,
		amount = '200.00',
		customer: Customer = '101',
		order_fid: string | null = null
	) => {
		const one: Do = {
			fid,
			customer,
			amount,
			saves: 1,
			status: 0,
			checker: 0,
			cancelled: false,
			order_fid
		};
		kingdee.dos.push(one);
		mine.add(fid);
		return one;
	};
	const allCases = admin.query
		.credit_releases({
			name: 'default',
			order_by: [{ created_at: 'asc' }, { external_code: 'asc' }]
		})
		.pipe(
			Effect.map((res) => res.rows.filter((row) => row.deliveries.some((d) => mine.has(d.fid))))
		);
	/** Per-DO status view across this test's credit release cases (sorted by fid, then cycle order). */
	const stands = allCases.pipe(
		Effect.map((rows) =>
			rows
				.flatMap((row) =>
					row.deliveries
						.filter((d) => mine.has(d.fid))
						.map((d) => ({
							fid: d.fid,
							status:
								d.status === 'blocked' && row.approval_status === 'approved' ? 'approved' : d.status
						}))
				)
				.sort((a, b) => a.fid.localeCompare(b.fid))
				.map(({ fid, status }) => `${fid} ${status}`)
		)
	);
	const read = Effect.gen(function* () {
		yield* t.pull('credit_snapshots');
		yield* t.pull('credit_releases');
		return yield* stands;
	});
	/** The active (or latest) release case containing `fid` (or for customer code). */
	const caseOf = Effect.fnUntraced(function* (customerCode: Customer = '101') {
		const matching = (yield* allCases).filter((row) => row.party?.external_code === customerCode);
		const active = matching.find(({ source_status }) => source_status === 'blocked');
		return firstRow(active ? [active] : matching.slice(-1));
	});
	const caseWithFid = Effect.fnUntraced(function* (fid: string) {
		const matching = (yield* allCases).filter((row) => row.deliveries.some((d) => d.fid === fid));
		const active = matching.find(({ source_status }) => source_status === 'blocked');
		return firstRow(active ? [active] : matching.slice(-1));
	});
	/** Submit a credit release request for `customerCode` (optionally picking specific fids or custom `raise_to`). */
	const ask = Effect.fnUntraced(function* (
		options: {
			readonly customer?: Customer;
			readonly route?: 'one_time' | 'permanent';
			readonly fids?: readonly string[];
			readonly raise_to?: string;
		} = {}
	) {
		const rel = yield* caseOf(options.customer ?? '101');
		return yield* finance.update.credit_releases([
			{
				target: yield* t.target('credit_releases', rel.id),
				set: {
					approval_status: 'approved' as const,
					route: options.route ?? 'one_time',
					...(options.fids ? { approved_fids: [...options.fids] } : {}),
					...(options.raise_to !== undefined ? { raise_to: options.raise_to } : {}),
					reason: 'A good customer'
				}
			}
		]);
	});
	const approve = Effect.fnUntraced(function* (options: Parameters<typeof ask>[0] = {}) {
		const done = [kingdee.audits, kingdee.raises];
		const request = held(yield* ask(options));
		// nothing reaches Kingdee while its approvers decide
		yield* t.deliver();
		expect([kingdee.audits, kingdee.raises]).toEqual(done);
		yield* manager.approvals.decide(request, { decision: 'approve' });
	});
	const again = Effect.fnUntraced(function* (customerCode: Customer = '101') {
		const { id } = yield* caseOf(customerCode);
		yield* finance.update.credit_releases([
			{
				target: yield* t.target('credit_releases', id),
				set: { audit_asked_at: Instant.unsafe('2026-10-15T05:00:00.000Z') }
			}
		]);
		yield* t.deliver();
	});
	const refusal = (customerCode: Customer = '101') =>
		Effect.map(caseOf(customerCode), ({ $sync }) => $sync?.kingdee?.message ?? null);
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
		allCases,
		caseOf,
		caseWithFid,
		stands,
		read,
		ask,
		approve,
		again,
		refusal
	};
});

layer(releasing, { excludeTestServices: true })('a credit release', (it) => {
	it.effect(
		'files multiple blocked DOs for the same customer into one open release and appends newly blocked DOs',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				s.add('9001', '200.00', '101');
				s.add('9002', '300.00', '101');
				s.add('9003', '250.00', '102');
				expect(yield* s.read).toEqual(['9001 blocked', '9002 blocked', '9003 blocked']);
				const openCases = yield* s.allCases;
				expect(openCases).toHaveLength(2);
				const cust101 = yield* s.caseOf('101');
				expect(cust101.delivery_count).toBe(2);
				expect(cust101.total_amount).toBe('500.00');
				expect(cust101.deliveries.map((d) => d.fid)).toEqual(['9001', '9002']);

				// A 3rd DO blocked for customer 101 appends into the SAME open release row!
				s.add('9004', '150.00', '101');
				expect(yield* s.read).toEqual([
					'9001 blocked',
					'9002 blocked',
					'9003 blocked',
					'9004 blocked'
				]);
				expect(yield* s.allCases).toHaveLength(2);
				const updated101 = yield* s.caseOf('101');
				expect(updated101.id).toBe(cust101.id);
				expect(updated101.delivery_count).toBe(3);
				expect(updated101.total_amount).toBe('650.00');
				expect(updated101.deliveries.map((d) => d.fid)).toEqual(['9001', '9002', '9004']);
			})
	);

	it.effect(
		'preserves a pending approval while unchanged, and updates DO data in flight when Kingdee SOT edits it',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const asked = s.add('9051', '200.00', '101');
				s.add('9052', '200.00', '102');
				expect(yield* s.read).toEqual(['9051 blocked', '9052 blocked']);
				const request = held(yield* s.ask({ customer: '101', route: 'permanent' }));
				// Customer 101 pays part of what it owes (DO 9051 is still blocked & unchanged), and customer 102 changes
				s.customer.owed = '850.00';
				s.add('9053', '300.00', '102');
				expect(yield* s.read).toEqual(['9051 approved', '9052 blocked', '9053 blocked']);
				const waits = yield* s.caseOf('101');
				expect(waits.$approval).toBeDefined();
				if (!waits.party) throw new Error('Expected party on release');
				const credit_snapshots = yield* s.admin.query.credit_snapshots({
					name: 'row',
					where: { party: { eq: waits.party.id } }
				});
				expect(firstRow(credit_snapshots.rows).credit_used).toBe('850.00');
				s.kingdee.customers['102'].owed = '0';
				expect(yield* s.read).toEqual(['9051 approved', '9052 cleared', '9053 cleared']);

				// Now Kingdee SOT edits the DO (amount grows 200 -> 260): sync lands straight onto the record while approval stays in flight!
				asked.amount = '260.00';
				expect(yield* s.read).toEqual(['9051 approved', '9052 cleared', '9053 cleared']);
				const afterEdit = yield* s.caseOf('101');
				expect(afterEdit.$approval).toBeDefined();
				expect(afterEdit).toMatchObject({
					approval_status: 'approved',
					total_amount: '260.00'
				});
				// Approving the stale request is refused because live DO content_hash moved past approved_hashes
				expect(
					yield* Effect.flip(s.manager.approvals.decide(request, { decision: 'approve' }))
				).toBeDefined();
				// Rejecting restores Kingdee's new SOT base (`260.00`) cleanly and resets approval fields
				yield* s.manager.approvals.decide(request, {
					decision: 'reject',
					reason: 'DO changed in Kingdee'
				});
				const afterReject = yield* s.caseOf('101');
				expect(afterReject.$approval).toBeUndefined();
				expect(afterReject).toMatchObject({
					approval_status: 'none',
					total_amount: '260.00',
					raise_to: null,
					approved_hashes: null
				});
			})
	);

	it.effect(
		'permanent raise audits every fitting DO in one cycle, and leaves overflow DOs for the next cycle',
		() =>
			Effect.gen(function* () {
				// Full fit: 2 DOs (200 + 300) in one customer release -> limit raised ONCE to 1400, both audited!
				const s = yield* setup();
				s.add('9201', '200.00');
				s.add('9202', '300.00');
				yield* s.read;
				yield* s.approve({ route: 'permanent' });
				expect(yield* s.caseOf('101')).toMatchObject({
					raise_from: '1000.00',
					raise_to: '1400.00'
				});
				yield* s.t.deliver();
				expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['1400.00', 1, 2]);
				expect(yield* s.read).toEqual(['9201 released', '9202 released']);
				const closedFull = yield* s.caseOf('101');
				expect(closedFull.source_status).toBe('released');
				expect(closedFull.deliveries.map((d) => [d.fid, d.status])).toEqual([
					['9201', 'released'],
					['9202', 'released']
				]);

				// Partial slots: 3 DOs (200, 300, 500) in one release, cap raised to 1400 -> 9211 & 9212 audited, 9213 overflows into cycle 2!
				const partial = yield* setup();
				partial.add('9211', '200.00');
				partial.add('9212', '300.00');
				partial.add('9213', '500.00');
				yield* partial.read;
				const cycle1Before = yield* partial.caseOf('101');
				yield* partial.approve({ route: 'permanent', raise_to: '1400.00' });
				yield* partial.t.deliver();
				expect([partial.customer.limit, partial.kingdee.raises, partial.kingdee.audits]).toEqual([
					'1400.00',
					1,
					2
				]);
				expect(yield* partial.read).toEqual(['9211 released', '9212 released', '9213 blocked']);
				const cases = yield* partial.allCases;
				expect(cases).toHaveLength(2);
				expect(cases[0]).toMatchObject({ id: cycle1Before.id, source_status: 'released' });
				expect(cases[0]?.deliveries.map((d) => [d.fid, d.status])).toEqual([
					['9211', 'released'],
					['9212', 'released']
				]);
				expect(cases[1]).toMatchObject({ source_status: 'blocked', approval_status: 'none' });
				expect(cases[1]?.deliveries.map((d) => [d.fid, d.status])).toEqual([['9213', 'blocked']]);
			})
	);

	it.effect(
		'one-time bypass audits selected DOs without changing limit and leaves unselected DOs blocked',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				s.add('9251', '200.00');
				s.add('9252', '300.00');
				yield* s.read;
				yield* s.approve({ route: 'one_time', fids: ['9251'] });
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.customer.limit]).toEqual([1, '1000.00']);
				expect(yield* s.read).toEqual(['9251 released', '9252 blocked']);
				// Now approve the next cycle containing 9252
				yield* s.approve({ route: 'one_time' });
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.customer.limit]).toEqual([2, '1000.00']);
				expect(yield* s.read).toEqual(['9251 released', '9252 released']);
			})
	);

	it.effect('a DO saved again as it was keeps its approval, and one changed asks for another', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			const same = s.add('9101', '200.00');
			const changed = s.add('9102', '200.00');
			yield* s.read;
			yield* s.approve({ route: 'one_time' });
			same.saves += 1;
			changed.saves += 1;
			changed.amount = '900.00';
			yield* s.t.deliver();
			expect([s.kingdee.audits, same.checker > 0, changed.checker]).toEqual([1, true, 0]);
			expect(yield* s.refusal('101')).toContain('changed in Kingdee');
			expect(yield* s.read).toEqual(['9101 released', '9102 blocked']);
			const nextCase = yield* s.caseOf('101');
			expect(nextCase).toMatchObject({
				source_status: 'blocked',
				approval_status: 'none',
				total_amount: '900.00',
				route: null
			});
			// and it can be approved again in the fresh cycle
			yield* s.approve({ route: 'one_time' });
			yield* s.t.deliver();
			expect(yield* s.read).toEqual(['9101 released', '9102 released']);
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
				yield* s.approve({ route: 'permanent' });
				yield* s.t.deliver();
				expect(yield* s.refusal('101')).toContain('does not have the stock');
				s.kingdee.stock = true;
				s.customer.limit = '500.00';
				yield* s.again('101');
				expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['500.00', 0, 0]);
				expect(yield* s.refusal('101')).toContain('lowered in Kingdee');
				expect(yield* s.read).toEqual(['9301 blocked']);
				// asked again, it starts from the limit there is now
				yield* s.approve({ route: 'permanent' });
				expect(yield* s.caseOf('101')).toMatchObject({
					raise_from: '500.00',
					raise_to: '1100.00'
				});
				yield* s.t.deliver();
				expect([s.customer.limit, s.kingdee.audits]).toEqual(['1100.00', 1]);

				// a limit that went up after the approval and came down again was lowered too
				const seen = yield* setup();
				seen.add('9311', '400.00');
				yield* seen.read;
				seen.kingdee.stock = false;
				yield* seen.approve({ route: 'permanent' });
				yield* seen.t.deliver();
				seen.customer.limit = '1200.00';
				expect(yield* seen.read).toEqual(['9311 approved']);
				expect(yield* seen.caseOf('101')).toMatchObject({ raise_from: '1200.00' });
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
				yield* s.approve({ route: 'permanent' });
				s.customer.owed = '950.00';
				yield* s.t.deliver();
				expect([s.customer.limit, s.kingdee.raises, s.kingdee.audits]).toEqual(['1000.00', 0, 0]);
				expect(yield* s.refusal('101')).toContain('higher credit limit than was approved');
				expect(yield* s.read).toEqual(['9401 blocked']);

				// less than agreed is raised by just that, and a limit raised further meanwhile stays
				const less = yield* setup();
				less.add('9411');
				yield* less.read;
				yield* less.approve({ route: 'permanent' });
				less.customer.owed = '850.00';
				yield* less.t.deliver();
				expect([less.customer.limit, less.kingdee.audits]).toEqual(['1050.00', 1]);
				const higher = yield* setup();
				higher.add('9421');
				yield* higher.read;
				yield* higher.approve({ route: 'permanent' });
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
				yield* s.approve({ route });
				s.kingdee.losesReply = true;
				yield* s.t.deliver();
				s.t.clock.advance('1h');
				yield* s.t.deliver();
				expect([s.kingdee.audits, s.kingdee.raises, s.customer.limit]).toEqual([1, raises, limit]);
				expect(yield* s.read).toEqual([`${fid} released`]);
				expect(yield* s.caseOf('101')).toMatchObject({ released_by: 'warehouse' });
				yield* s.t.deliver();
				expect(s.kingdee.audits).toBe(1);
			}
		})
	);

	it.effect('offers a raise only where a higher limit helps', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			Object.assign(s.kingdee, { range: '3' });
			Object.assign(s.customer, { owed: '0', oldest: 90 });
			s.add('9601');
			yield* s.read;
			expect((yield* s.caseOf('101')).block_reasons).toEqual(['overdue']);
			expect(yield* Effect.flip(s.ask({ route: 'permanent' }))).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.credit_raise_overdue_only'
			});
			yield* s.approve({ route: 'one_time' });
			yield* s.t.deliver();
			expect(yield* s.read).toEqual(['9601 released']);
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
					const asked = Effect.fnUntraced(function* (owed: string) {
						for (const one of s.kingdee.dos) one.cancelled = true;
						s.customer.owed = owed;
						const fid = String((next += 1));
						s.add(fid);
						yield* s.read;
						return (yield* s.allCases).flatMap((row) =>
							row.deliveries
								.filter((d) => d.fid === fid && d.status === 'blocked')
								.map((d) => d.block_reasons)
						);
					});
					expect(yield* asked('900.00'), policy).toEqual([['over_limit']]);
					expect(yield* asked('800.00'), 'exactly at the limit').toEqual([]);
				}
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
		'what Kingdee will not audit stays approved with the reason, until Audit again succeeds',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const firstDo = s.add('9801', '200.00');
				const secondDo = s.add('9802', '300.00');
				firstDo.stock = true;
				secondDo.stock = false;
				yield* s.read;
				yield* s.approve({ route: 'permanent' });
				yield* s.t.deliver();
				// First DO audited, second DO failed on stock -> release stays approved with the failure reason until second DO succeeds!
				expect(s.kingdee.audits).toBe(1);
				expect((yield* s.caseOf('101')).$sync?.kingdee).toMatchObject({
					status: 'failed',
					message: expect.stringContaining('does not have the stock')
				});
				expect(yield* s.read).toEqual(['9801 released', '9802 approved']);
				// Draining the follow-up outbox after readback changes nothing in Kingdee and preserves the failure reason!
				yield* s.t.deliver();
				expect(s.kingdee.audits).toBe(1);
				const waits = yield* s.caseOf('101');
				expect(waits.status).toBe('approved');
				expect(waits.$sync?.kingdee).toMatchObject({
					status: 'failed',
					message: expect.stringContaining('does not have the stock')
				});
				secondDo.stock = true;
				yield* s.again('101');
				expect(s.kingdee.audits).toBe(2);
				expect(yield* s.read).toEqual(['9801 released', '9802 released']);
				expect((yield* s.caseOf('101')).source_status).toBe('released');
			})
	);

	it.effect('un-auditing leaves applied releases locked and opens a fresh block cycle', () =>
		Effect.gen(function* () {
			const s = yield* setup();
			const releasedDo = s.add('9905', '200.00', '101');
			const bypassedDo = s.add('9901', '200.00', '102');
			expect(yield* s.read).toEqual(['9901 blocked', '9905 blocked']);
			yield* s.approve({ customer: '101', route: 'one_time' });
			yield* s.t.deliver();
			bypassedDo.status = 1;
			bypassedDo.checker = 7;
			expect(yield* s.read).toEqual(['9901 bypassed', '9905 released']);
			const firstRelease = yield* s.caseOf('101');
			const firstBypass = yield* s.caseOf('102');

			// Un-auditing both DOs in Kingdee leaves applied rows permanently locked and opens fresh cycles
			s.customer.owed = '99999.00';
			s.kingdee.customers['102'].owed = '99999.00';
			releasedDo.status = 0;
			releasedDo.checker = 0;
			bypassedDo.status = 0;
			bypassedDo.checker = 0;
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9901 blocked',
				'9905 released',
				'9905 blocked'
			]);
			const secondRelease = yield* s.caseOf('101');
			const secondBypass = yield* s.caseOf('102');
			expect(secondRelease.id).not.toBe(firstRelease.id);
			expect(secondBypass.id).not.toBe(firstBypass.id);
			expect(secondRelease.source_status).toBe('blocked');
			expect(secondRelease.approval_status).toBe('none');
			// Approving the fresh cycle audits Kingdee once more without touching locked cycle 1
			yield* s.approve({ customer: '101', route: 'one_time' });
			yield* s.t.deliver();
			expect(yield* s.read).toEqual([
				'9901 bypassed',
				'9901 blocked',
				'9905 released',
				'9905 released'
			]);
			expect(s.kingdee.audits).toBe(2);
		})
	);

	it.effect(
		'locks applied releases and sync fields against administrators, sync writes, and duplicate open cases per customer',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const releasedDo = s.add('9921', '200.00', '101');
				const bypassedDo = s.add('9922', '200.00', '102');
				yield* s.read;
				yield* s.approve({ customer: '101', route: 'one_time' });
				yield* s.t.deliver();
				bypassedDo.status = 1;
				bypassedDo.checker = 7;
				expect(yield* s.read).toEqual(['9921 released', '9922 bypassed']);
				const releasedRow = yield* s.caseOf('101');
				const bypassedRow = yield* s.caseOf('102');

				// Open a fresh blocked case on customer 101
				s.add('9923', '200.00', '101');
				expect(yield* s.read).toEqual(['9921 released', '9922 bypassed', '9923 blocked']);
				const blockedRow = yield* s.caseOf('101');

				// Administrator cannot edit released or bypassed rows
				expect(
					yield* Effect.flip(
						s.admin.update.credit_releases([
							{
								target: yield* s.t.target('credit_releases', releasedRow.id),
								set: { reason: 'tamper' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_release_locked' });
				expect(
					yield* Effect.flip(
						s.admin.update.credit_releases([
							{
								target: yield* s.t.target('credit_releases', bypassedRow.id),
								set: { source_status: 'blocked' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.credit_release_locked' });

				// Administrator cannot edit sync-owned fields on an open blocked row
				for (const set of [
					{ source_status: 'cleared' as const },
					{ total_amount: '1.00' },
					{ bill_numbers: 'FAKE' },
					{ delivery_count: 99 },
					{ released_by: 'someone' },
					{ external_code: 'party:101:fake' }
				]) {
					expect(
						yield* Effect.flip(
							s.admin.update.credit_releases([
								{ target: yield* s.t.target('credit_releases', blockedRow.id), set }
							])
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
								total_amount: '1.00',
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
								total_amount: '1.00',
								observed_at: '2026-10-15T06:00:00.000Z'
							}
						])
					)
				).toMatchObject({
					_tag: 'ActRefused',
					code: 'locked',
					key: 'errors.credit_release_locked'
				});

				// Partial unique constraint `one_open_per_party` allows at most one open blocked cycle per (source, party)
				if (!blockedRow.party) throw new Error('Expected party on blocked row');
				const kingdeeInstance = instance_id('kingdee', {
					id: s.instance,
					integration: 'kingdee'
				});
				expect(
					yield* Effect.flip(
						s.admin.create.credit_releases([
							{
								external_code: 'party:101:dup',
								source: kingdeeInstance,
								party: blockedRow.party.id,
								currency: 'CNY',
								source_status: 'blocked',
								deliveries: [],
								delivery_amounts: [],
								delivery_count: 0,
								bill_numbers: '',
								observed_at: Instant.unsafe('2026-10-15T06:00:00.000Z')
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused', code: 'unique' });

				// Live credit_snapshots are re-checked when manager approves a held permanent request
				const request = held(yield* s.ask({ customer: '101', route: 'permanent' }));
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
			const row = yield* s.caseOf('101');
			let approvedMidPoll = false;
			const config: SyncCtx<'kingdee'>['configuration'] = {
				...s.fixture.configuration(),
				creditAccount: s.fixture.configuration().writeAccount,
				creditPolicy: kingdeeOrgCreditPolicy,
				directWriteCreditLimit: true
			};
			const approve = Effect.gen(function* () {
				if (approvedMidPoll) return;
				approvedMidPoll = true;
				committed(
					yield* s.admin.update.credit_releases([
						{
							target: yield* s.t.target('credit_releases', row.id),
							set: {
								approval_status: 'approved',
								route: 'one_time',
								reason: 'Approved mid-poll'
							}
						}
					])
				);
			}).pipe(Effect.orDie);
			const { parties } = s.admin.query;
			const query: SnapshotQuery['query'] = Object.create(s.admin.query, {
				parties: {
					value: (read: unknown) =>
						Effect.andThen(approve, Reflect.apply(parties, undefined, [read]))
				}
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

			const kingdeeInstance = instance_id('kingdee', {
				id: s.instance,
				integration: 'kingdee'
			});
			const page = yield* readCreditReleaseSource(kingdeeInstance, null, fakeCtx);
			expect(approvedMidPoll).toBe(true);
			// Because nothing on 9931 changed, no redundant overwrite was emitted; even if a sync write runs with updated metadata, the concurrent approval & approved_content_hash stay intact!
			expect(page.rows.find((one) => one.external_code === row.external_code)).toBeUndefined();
			yield* s.t.syncs.write('credit_releases.sync.kingdee', [
				{
					$id: row.external_code,
					external_code: row.external_code,
					$version: 'force-write',
					source: s.instance,
					deliveries: row.deliveries,
					observed_at: '2026-10-15T06:31:00.000Z'
				}
			]);
			const after = yield* s.caseOf('101');
			expect(after).toMatchObject({
				source_status: 'blocked',
				approval_status: 'approved',
				route: 'one_time'
			});
			expect(after.approved_hashes).toEqual([
				{ fid: concurrentDo.fid, hash: contents(concurrentDo) }
			]);
		})
	);

	it.effect(
		'refuses reusing the same release ID after an out-of-band Kingdee un-audit before readback',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const targetDo = s.add('9941', '200.00', '101');
				const statusOnlyDo = s.add('9942', '200.00', '102');
				yield* s.read;
				yield* s.approve({ customer: '101', route: 'permanent' });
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
				expect(yield* s.refusal('101')).toContain('already used');

				// Clicking "Audit again" on the same release row is also refused
				yield* s.again('101');
				expect([s.kingdee.audits, s.kingdee.raises]).toEqual([1, 1]);
				expect(yield* s.refusal('101')).toContain('already used');

				// A DO with FStatus > 0 (even if FCheckerID = 0) is treated as already_audited, matching deliveryWaits
				yield* s.approve({ customer: '102', route: 'one_time' });
				statusOnlyDo.status = 1;
				statusOnlyDo.checker = 0;
				yield* s.t.deliver();
				expect(s.kingdee.audits).toBe(1);
				expect(yield* s.refusal('102')).toBeNull();
			})
	);

	it.effect('sends nothing while writing to Kingdee is off, and tells who is to act', () =>
		Effect.gen(function* () {
			const { t } = yield* Ledger;
			const logistics = t.member(['logistics'], { teams: ['logistics'] });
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
			expect(yield* told).toEqual([]);
			s.add('9991');
			yield* s.read;
			expect(yield* told).toEqual(['credit_blocked']);
			yield* s.approve({ route: 'permanent' });
			yield* s.t.deliver();
			expect([s.customer.limit, s.kingdee.audits]).toEqual(['1000.00', 0]);
			expect(yield* s.stands).toEqual(['9991 approved']);
			expect(yield* told).toEqual(['credit_blocked', 'credit_approved']);
		})
	);

	it.effect(
		'syncs blocked DOs linked to sales orders without violating sync ownership and mirrors order links for sales scope',
		() =>
			Effect.gen(function* () {
				const s = yield* setup();
				const seller = s.t.member(['sales'], { teams: ['sales'] });
				const otherSeller = s.t.member(['sales'], { teams: ['sales'] });
				const sellerAs = yield* s.t.as(seller);
				const otherAs = yield* s.t.as(otherSeller);
				const party = firstRow(
					(yield* s.admin.query.parties({
						name: 'default',
						where: { external_code: { eq: '101' } },
						limit: 1
					})).rows
				);
				const settlement = firstRow(
					(yield* s.admin.query.settlements({ name: 'default', limit: 1 })).rows
				);
				const instance = instance_id('kingdee', {
					id: fixtureId('sys_integration', 'kingdee'),
					integration: 'kingdee'
				});
				const order1 = committed(
					yield* s.admin.create.orders([
						{
							direction: 'sales',
							party: party.id,
							owner: fixtureId('sys_user', seller.id),
							currency: 'CNY',
							payment_terms: settlement.id
						}
					])
				).of('orders').id;
				const order2 = committed(
					yield* s.admin.create.orders([
						{
							direction: 'sales',
							party: party.id,
							owner: fixtureId('sys_user', otherSeller.id),
							currency: 'CNY',
							payment_terms: settlement.id
						}
					])
				).of('orders').id;
				for (const [id, fid] of [
					[order1, '88001'],
					[order2, '88002']
				] as const) {
					yield* s.t.db.write({
						text: `UPDATE orders SET linked = true, ledger = $1, kingdee = $2::jsonb WHERE id = $3`,
						params: [
							instance,
							JSON.stringify({
								fid,
								reference: `SO-${fid}`,
								version: '000',
								status: 'issued',
								closed: false,
								owner_verified: true,
								exchange_rate: '1'
							}),
							id
						]
					});
				}

				// First blocked DO linked to order1 creates the open credit release via sync
				s.add('99101', '200.00', '101', '88001');
				expect(yield* s.read).toEqual(['99101 blocked']);
				yield* s.t.run_due();

				const opened = yield* s.caseOf('101');
				expect(opened.deliveries.map((d) => d.order)).toEqual([order1]);
				expect(
					(yield* sellerAs.query.credit_releases({
						name: 'row',
						where: { id: { eq: opened.id } }
					})).rows.map(({ id }) => id)
				).toEqual([opened.id]);
				expect(
					(yield* otherAs.query.credit_releases({
						name: 'row',
						where: { id: { eq: opened.id } }
					})).rows
				).toEqual([]);

				// Second blocked DO linked to order2 appends into the SAME open credit release via sync update
				s.add('99102', '150.00', '101', '88002');
				expect(yield* s.read).toEqual(['99101 blocked', '99102 blocked']);
				yield* s.t.run_due();

				const updated = yield* s.caseOf('101');
				expect(updated.id).toBe(opened.id);
				expect(updated.deliveries.map((d) => d.order).sort()).toEqual([order1, order2].sort());
				expect(
					(yield* otherAs.query.credit_releases({
						name: 'row',
						where: { id: { eq: opened.id } }
					})).rows.map(({ id }) => id)
				).toEqual([opened.id]);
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

it('is asked for by Finance and managers on any release, and by a salesperson when any affected order is theirs', () => {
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
	expect(releaseAsker(sales, [own])).toBe('may');
	expect(releaseAsker(sales, [colleagues, own])).toBe('may');
	expect(releaseAsker(sales, [colleagues])).toBe('may_not');
	expect(releaseAsker(sales, [])).toBe('may_not');
	expect(releaseAsker(sales, undefined)).toBe('reading');
	for (const policy of ['finance', 'manager'] as const)
		expect(releaseAsker({ actor: member, policies: [policy] }, [colleagues])).toBe('may');
	expect(releaseAsker({ actor: { ...member, admin: true }, policies: [] }, [colleagues])).toBe(
		'may'
	);
	expect(releaseAsker({ actor: member, policies: ['logistics'] }, [own])).toBe('may_not');
	expect(releaseAsker({ actor: null, policies: ['finance'] }, [own])).toBe('may_not');
});
