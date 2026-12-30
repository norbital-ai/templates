// Direct-import formal verification of `./+service.ts` (`passed`, `oldStock`, `oldMoney`, `unprepaid`, `attentionNotices`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { AgedEntry } from '../accounts/+service.js';
import { staffOf } from '../order_notices/+service.js';
import {
	attentionNotices,
	oldMoney,
	oldStock,
	passed,
	unprepaid,
	type SourceLedger
} from './+service.ts';

type AgeDays = 30 | 31 | 91;
type PaidCredit = '0.00' | '100.00';

const TODAY = PlainDate.unsafe('2026-07-15');

let ageDays: AgeDays = 31;
let paidCredit: PaidCredit = '0.00';
let relatedParty = false;
let ledgerAttention = true;

export function setAgeHealthCase(age: AgeDays, attn: boolean) {
	ageDays = age;
	ledgerAttention = attn;
	paidCredit = '0.00';
	relatedParty = false;
}

export function setCreditPartyCase(paid: PaidCredit, related: boolean) {
	ageDays = 31;
	ledgerAttention = true;
	paidCredit = paid;
	relatedParty = related;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Strictly-greater age limit crossings, related-party exemption, FIFO credit prepayment matching, and source health notices hold. */
export function agingPrepaymentAndHealthAlertsSound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const uFin = testId<'sys_user'>('u_fin');
	const tMgr = testId<'sys_team'>('t_mgr');
	const tFin = testId<'sys_team'>('t_fin');
	const p1 = testId<'parties'>('p1');
	const o1 = testId<'orders'>('o1');
	const s1 = testId<'sys_integration'>('s1');

	const staff = staffOf(
		[
			{ id: uMgr, team: tMgr },
			{ id: uFin, team: tFin }
		],
		[
			{ id: tMgr, policies: ['manager'] },
			{ id: tFin, policies: ['finance'] }
		]
	);

	// 30 is NOT past 30; 31 IS past 30; 91 IS past 90.
	const crossed = passed(ageDays, [30, 90]);
	const expectedCrossed = ageDays === 30 ? null : ageDays === 31 ? 30 : 90;
	if (crossed !== expectedCrossed) return false;

	const stockFindings = oldStock({
		today: TODAY,
		limits: [30, 90],
		lots: [
			{
				product: { id: 'prod1', name: 'Resin A' },
				lot_number: 'LOT-1',
				on_hand: '1000',
				unit: 'kg',
				received_on: PlainDate.addDays(TODAY, -ageDays)
			}
		],
		staff
	});
	if ((stockFindings.length === 1) !== (expectedCrossed !== null)) return false;

	const entry: AgedEntry = {
		id: testId<'account_entries'>('ae1'),
		code: '1',
		kind: 'invoice',
		audited: true,
		reference: 'INV-1',
		currency: 'CNY',
		party: p1,
		party_name: 'Acme',
		related_party: relatedParty,
		ledger: s1,
		ledger_name: 'KD',
		order: o1,
		order_number: 'SO-1',
		owner: uMgr,
		staff_name: 'Alice',
		dated_on: PlainDate.addDays(TODAY, -ageDays - 30),
		due_on: PlainDate.addDays(TODAY, -ageDays),
		settlement: null,
		delivered_on: null,
		reverses: null,
		standalone: false,
		offsets: [],
		balance: '100.00',
		credit: null,
		unapplied: null,
		applied: null,
		left: '100.00',
		taken: [],
		days_overdue: ageDays,
		bucket: ageDays > 90 ? 'over_90' : ageDays > 30 ? '31_60' : '1_30'
	};
	const moneyFindings = oldMoney({ today: TODAY, limits: [30, 90], entries: [entry], staff });
	if ((moneyFindings.length === 1) !== (!relatedParty && expectedCrossed !== null)) return false;

	const prepayFindings = unprepaid({
		today: TODAY,
		depositDays: 3,
		aheadDays: 3,
		limits: [0, 30, 90],
		contracts: [
			{
				order: o1,
				party: p1,
				related_party: relatedParty,
				owner: uMgr,
				currency: 'CNY',
				ordered_on: PlainDate.addDays(TODAY, -10),
				terms: '款到发货',
				total: '100.00',
				open: '100.00',
				due: TODAY,
				shipped: false
			}
		],
		paid: new Map([[`${p1}:CNY`, paidCredit]]),
		staff
	});
	if ((prepayFindings.length === 1) !== (!relatedParty && paidCredit === '0.00')) return false;

	const ledger: SourceLedger = {
		id: s1,
		name: 'Kingdee',
		state: 'connected',
		status: ledgerAttention
			? { health: { state: 'attention', code: 'windowLag' }, failing: {} }
			: { health: { state: 'ready' }, failing: {} }
	};
	const attn = attentionNotices([ledger], [uMgr], TODAY);
	return (attn.length === 1) === ledgerAttention;
}
