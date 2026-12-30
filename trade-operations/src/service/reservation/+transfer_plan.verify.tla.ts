// Direct-import formal verification of `./+service.ts` reservation transfer planning & target discovery
// (`validateTransferRequest`, `planReservationTransfer`, `validateTransferSource`, `selectTransferTargets`).
import {
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import { toBaseQty } from '../quantities/+service.js';
import {
	planReservationTransfer,
	selectTransferTargets,
	validateTransferRequest,
	validateTransferSource,
	type TeamTreeNode,
	type TransferLineInput,
	type TransferOrderInput,
	type TransferTargetCandidateLine,
	type TransferTargetCandidateOrder,
	type TransferUserInput,
	type TransferWarehouseInput
} from './+service.ts';

type RequestCase =
	| 'no_giver'
	| 'no_target'
	| 'same_line'
	| 'zero_amount'
	| 'neg_amount'
	| 'bad_text'
	| 'lead_dot'
	| 'trail_dot'
	| 'valid_decimal';

type PlanGuardCase =
	| 'ok'
	| 'missing_order'
	| 'held_approval'
	| 'not_sales'
	| 'unverified_owner'
	| 'unauthorized_sales'
	| 'archived'
	| 'kingdee_ended'
	| 'diff_product'
	| 'no_warehouse'
	| 'diff_region'
	| 'late_date'
	| 'unit_mismatch'
	| 'exceeds_reserved'
	| 'above_open';

type UnitMode = 'same_t' | 't_to_kg';
type PartyMode =
	'mgr_other_to_other' | 'mgr_own_to_other' | 'mgr_other_to_self' | 'mgr_own_to_self';

type SourceCase =
	| 'ready'
	| 'zero_reserved'
	| 'not_sales'
	| 'unauthorized'
	| 'archived'
	| 'ended'
	| 'no_warehouse'
	| 'late'
	| 'held';

type CandidateFilterCase =
	| 'eligible_sorted'
	| 'self_excluded'
	| 'held_excluded'
	| 'diff_region'
	| 'late_excluded'
	| 'unit_incompatible'
	| 'full_reserved';

const TODAY = PlainDate.unsafe('2026-06-15');
const PAST = PlainDate.unsafe('2026-06-10');
const FUTURE = PlainDate.unsafe('2026-06-20');
const LATER = PlainDate.unsafe('2026-06-25');

let requestCase: RequestCase = 'valid_decimal';
let planGuardCase: PlanGuardCase = 'ok';
let unitMode: UnitMode = 'same_t';
let partyMode: PartyMode = 'mgr_other_to_other';
let sourceCase: SourceCase = 'ready';
let candidateCase: CandidateFilterCase = 'eligible_sorted';

export function setRequestCase(c: RequestCase) {
	requestCase = c;
	planGuardCase = 'ok';
	unitMode = 'same_t';
	partyMode = 'mgr_other_to_other';
	sourceCase = 'ready';
	candidateCase = 'eligible_sorted';
}

export function setPlanGuardCase(c: PlanGuardCase) {
	requestCase = 'valid_decimal';
	planGuardCase = c;
	unitMode = 'same_t';
	partyMode = 'mgr_other_to_other';
	sourceCase = 'ready';
	candidateCase = 'eligible_sorted';
}

export function setPlanSuccessCase(u: UnitMode, p: PartyMode) {
	requestCase = 'valid_decimal';
	planGuardCase = 'ok';
	unitMode = u;
	partyMode = p;
	sourceCase = 'ready';
	candidateCase = 'eligible_sorted';
}

export function setSourceCase(s: SourceCase) {
	requestCase = 'valid_decimal';
	planGuardCase = 'ok';
	unitMode = 'same_t';
	partyMode = 'mgr_other_to_other';
	sourceCase = s;
	candidateCase = 'eligible_sorted';
}

export function setCandidateFilterCase(f: CandidateFilterCase) {
	requestCase = 'valid_decimal';
	planGuardCase = 'ok';
	unitMode = 'same_t';
	partyMode = 'mgr_other_to_other';
	sourceCase = 'ready';
	candidateCase = f;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Pre-query request validation enforces member auth, distinct valid target line, and strictly positive decimal parsing. */
export function transferRequestValidationSound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');

	const res = validateTransferRequest({
		giver: requestCase === 'no_giver' ? null : uMgr,
		fromLineId: l1,
		toLineId: requestCase === 'no_target' ? null : requestCase === 'same_line' ? l1 : l2,
		amountRaw:
			requestCase === 'zero_amount'
				? '0'
				: requestCase === 'neg_amount'
					? '-1'
					: requestCase === 'bad_text'
						? 'abc'
						: requestCase === 'lead_dot'
							? '.5'
							: requestCase === 'trail_dot'
								? '2.'
								: '1.5'
	});

	if (requestCase === 'no_giver') return !res.ok && res.key === 'errors.reserve_owner_only';
	if (requestCase === 'no_target') return !res.ok && res.key === 'errors.order_archived';
	if (requestCase === 'same_line') return !res.ok && res.key === 'errors.give_same_line';
	if (requestCase === 'zero_amount' || requestCase === 'neg_amount' || requestCase === 'bad_text')
		return !res.ok && res.key === 'errors.give_positive';
	if (!res.ok) return false;
	const expected = requestCase === 'lead_dot' ? '0.5' : requestCase === 'trail_dot' ? '2' : '1.5';
	return cmpDecimal(res.amount, parseDecimalUnsafe(expected)) === 0;
}

/** Transfer planning enforces all refusal guards, exact zero-sum conservation across kg/t units, CAS revision pinning, and deduplicated dual-party notifications. */
export function transferPlanGuardsAndConservationSound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const uSalesA = testId<'sys_user'>('u_sales_a');
	const uSalesB = testId<'sys_user'>('u_sales_b');
	const tMgr = testId<'sys_team'>('t_mgr');
	const tSales = testId<'sys_team'>('t_sales');
	const p1 = testId<'products'>('p1');
	const p2 = testId<'products'>('p2');
	const w1 = testId<'warehouses'>('w1');
	const w2 = testId<'warehouses'>('w2');
	const o1 = testId<'orders'>('o1');
	const o2 = testId<'orders'>('o2');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');

	const teams: readonly TeamTreeNode[] = [
		{ id: tMgr, parent: null, policies: ['manager'] },
		{ id: tSales, parent: tMgr, policies: ['sales'] }
	];
	const warehouses: readonly TransferWarehouseInput[] = [
		{ id: w1, name: 'WH East' },
		{ id: w2, name: 'WH West' }
	];

	const fromOwnerId =
		partyMode === 'mgr_own_to_other' || partyMode === 'mgr_own_to_self' ? uMgr : uSalesA;
	const toOwnerId =
		partyMode === 'mgr_other_to_self' || partyMode === 'mgr_own_to_self' ? uMgr : uSalesB;

	const callerUser: TransferUserInput =
		planGuardCase === 'unauthorized_sales'
			? { id: uSalesA, admin: false, team: tSales, name: 'Sales A', email: 'a@test.com' }
			: { id: uMgr, admin: false, team: tMgr, name: 'Manager', email: 'm@test.com' };
	const fromOwnerUser = {
		id: fromOwnerId,
		team: fromOwnerId === uMgr ? tMgr : tSales
	};

	const fromLine: TransferLineInput = {
		id: l1,
		revision: 3,
		product: p1,
		unit: 't',
		reserved: '2.000',
		open_qty: '5.000',
		$approval: planGuardCase === 'held_approval' ? { id: 'a1' } : undefined,
		group: { sequence: 1, estimated_delivery_date: planGuardCase === 'late_date' ? PAST : FUTURE }
	};
	const toLine: TransferLineInput = {
		id: l2,
		revision: 7,
		product: planGuardCase === 'diff_product' ? p2 : p1,
		unit: planGuardCase === 'unit_mismatch' ? 'pcs' : unitMode === 't_to_kg' ? 'kg' : 't',
		reserved: unitMode === 't_to_kg' ? '500.000' : '0.500',
		open_qty:
			planGuardCase === 'above_open' ? '1.500' : unitMode === 't_to_kg' ? '2500.000' : '2.500',
		group: { sequence: 2, estimated_delivery_date: FUTURE }
	};
	const fromOrder: TransferOrderInput = {
		id: o1,
		number: 'SO-1',
		direction: planGuardCase === 'not_sales' ? 'purchasing' : 'sales',
		owner: fromOwnerId,
		warehouse: planGuardCase === 'no_warehouse' ? null : w1,
		archived: planGuardCase === 'archived',
		active: planGuardCase !== 'kingdee_ended',
		estimated_delivery_date: FUTURE,
		kingdee:
			planGuardCase === 'unverified_owner'
				? { status: 'issued', closed: false, owner_verified: false }
				: { status: 'issued', closed: false, owner_verified: true }
	};
	const toOrder: TransferOrderInput | undefined =
		planGuardCase === 'missing_order'
			? undefined
			: {
					id: o2,
					number: 'SO-2',
					direction: 'sales',
					owner: toOwnerId,
					warehouse: planGuardCase === 'diff_region' ? w2 : w1,
					archived: false,
					active: true,
					estimated_delivery_date: FUTURE,
					kingdee: { status: 'issued', closed: false, owner_verified: true }
				};

	const amountText = planGuardCase === 'exceeds_reserved' ? '2.5' : '1.5';
	const plan = planReservationTransfer({
		giver: callerUser.id,
		amount: parseDecimalUnsafe(amountText),
		unit: 't',
		today: TODAY,
		fromLine,
		toLine,
		fromOrder,
		toOrder,
		warehouses,
		callerUser,
		fromOwnerUser,
		teams,
		product: { id: p1, name: 'Resin A' }
	});

	const expectedRefusal: Partial<Record<PlanGuardCase, string>> = {
		missing_order: 'errors.order_archived',
		held_approval: 'errors.give_held',
		not_sales: 'errors.reserve_sales_only',
		unverified_owner: 'errors.give_manager_only',
		unauthorized_sales: 'errors.give_manager_only',
		archived: 'errors.order_archived',
		kingdee_ended: 'errors.kingdee_ended',
		diff_product: 'errors.give_unbalanced',
		no_warehouse: 'errors.reserve_no_warehouse',
		diff_region: 'errors.give_region_mismatch',
		late_date: 'errors.reserve_late',
		unit_mismatch: 'errors.unit_mismatch',
		exceeds_reserved: 'errors.give_exceeds_reserved',
		above_open: 'errors.reserve_above_open'
	};
	const refused = expectedRefusal[planGuardCase];
	if (refused !== undefined) return !plan.ok && plan.key === refused;

	if (!plan.ok) return false;
	// Verify CAS revision pinning
	if (
		plan.updates[0].target.id !== l1 ||
		plan.updates[0].target.revision !== 3 ||
		plan.updates[1].target.id !== l2 ||
		plan.updates[1].target.revision !== 7
	)
		return false;

	// Verify exact zero-sum conservation in kg across both lines
	const fromBeforeKg = toBaseQty(fromLine.reserved, fromLine.unit, 'kg');
	const toBeforeKg = toBaseQty(toLine.reserved, toLine.unit, 'kg');
	const fromAfterKg = toBaseQty(plan.fromNext, fromLine.unit, 'kg');
	const toAfterKg = toBaseQty(plan.toNext, toLine.unit, 'kg');
	if (!fromBeforeKg || !toBeforeKg || !fromAfterKg || !toAfterKg) return false;
	const beforeTotal = addDecimal(fromBeforeKg, toBeforeKg);
	const afterTotal = addDecimal(fromAfterKg, toAfterKg);
	if (cmpDecimal(beforeTotal, afterTotal) !== 0) return false;
	if (plan.fromNext !== '0.500') return false;
	if (plan.toNext !== (unitMode === 't_to_kg' ? '2000.000' : '2.000')) return false;

	// Verify dual-party notification routing without self-notification or duplicate notification
	const expectedNoticeCount =
		partyMode === 'mgr_other_to_other' ? 2 : partyMode === 'mgr_own_to_self' ? 0 : 1;
	if (plan.notices.length !== expectedNoticeCount) return false;
	for (const notice of plan.notices) {
		if (notice.to.some((t) => t.user === uMgr)) return false;
	}
	return true;
}

/** Source eligibility and target candidate filtering/sorting enforce region, approval, date, unit, rest > 0, and natural numeric ordering. */
export function transferTargetDiscoverySound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const uSales = testId<'sys_user'>('u_sales');
	const tMgr = testId<'sys_team'>('t_mgr');
	const tSales = testId<'sys_team'>('t_sales');
	const w1 = testId<'warehouses'>('w1');
	const w2 = testId<'warehouses'>('w2');
	const oSrc = testId<'orders'>('o_src');
	const o2 = testId<'orders'>('o2');
	const o10 = testId<'orders'>('o10');
	const lSrc = testId<'order_lines'>('l_src');
	const lA = testId<'order_lines'>('l_a');
	const lB = testId<'order_lines'>('l_b');

	const teams: readonly TeamTreeNode[] = [
		{ id: tMgr, parent: null, policies: ['manager'] },
		{ id: tSales, parent: tMgr, policies: ['sales'] }
	];
	const warehouses: readonly TransferWarehouseInput[] = [
		{ id: w1, name: 'WH East' },
		{ id: w2, name: 'WH West' }
	];

	const srcCheck = validateTransferSource({
		fromLine: {
			reserved: sourceCase === 'zero_reserved' ? '0.000' : '2.000',
			$approval: sourceCase === 'held' ? { id: 'a1' } : undefined,
			group: { sequence: 1, estimated_delivery_date: sourceCase === 'late' ? PAST : FUTURE }
		},
		fromOrder: {
			id: oSrc,
			number: 'SO-SRC',
			direction: sourceCase === 'not_sales' ? 'purchasing' : 'sales',
			owner: uSales,
			warehouse: sourceCase === 'no_warehouse' ? null : w1,
			archived: sourceCase === 'archived',
			active: sourceCase !== 'ended',
			estimated_delivery_date: FUTURE,
			kingdee: { status: 'issued', closed: false, owner_verified: true }
		},
		callerUser:
			sourceCase === 'unauthorized'
				? { id: uSales, admin: false, team: tSales }
				: { id: uMgr, admin: false, team: tMgr },
		ownerUser: { id: uSales, team: tSales },
		teams,
		warehouses,
		today: TODAY
	});

	if (sourceCase === 'zero_reserved') {
		if (srcCheck.kind !== 'empty') return false;
	} else if (sourceCase !== 'ready') {
		const expectedSrcKey: Record<Exclude<SourceCase, 'ready' | 'zero_reserved'>, string> = {
			not_sales: 'errors.reserve_sales_only',
			unauthorized: 'errors.give_manager_only',
			archived: 'errors.order_archived',
			ended: 'errors.kingdee_ended',
			no_warehouse: 'errors.reserve_no_warehouse',
			late: 'errors.reserve_late',
			held: 'errors.give_held'
		};
		if (srcCheck.kind !== 'refuse' || srcCheck.key !== expectedSrcKey[sourceCase]) return false;
	} else {
		if (srcCheck.kind !== 'ready' || srcCheck.fromRegion !== `warehouse:${w1}`) return false;
	}

	const orders: readonly TransferTargetCandidateOrder[] = [
		{
			id: o10,
			number: 'SO-10',
			direction: 'sales',
			owner: uSales,
			owner_name: 'Sales',
			warehouse: candidateCase === 'diff_region' ? w2 : w1,
			archived: false,
			active: true,
			ordered_on: TODAY,
			estimated_delivery_date: FUTURE,
			kingdee: null
		},
		{
			id: o2,
			number: 'SO-2',
			direction: 'sales',
			owner: uMgr,
			owner_name: 'Manager',
			warehouse: w1,
			archived: false,
			active: true,
			ordered_on: TODAY,
			estimated_delivery_date: FUTURE,
			kingdee: null
		}
	];

	const candA: TransferTargetCandidateLine = {
		id: candidateCase === 'self_excluded' ? lSrc : lA,
		order: { id: o10 },
		unit: candidateCase === 'unit_incompatible' ? 'pcs' : 'kg',
		open_qty: '3000.000',
		reserved: candidateCase === 'full_reserved' ? '3000.000' : '1000.000',
		created_at: '2026-06-15T08:00:00.000Z',
		$approval: candidateCase === 'held_excluded' ? { id: 'a2' } : undefined,
		group: {
			sequence: 1,
			estimated_delivery_date: candidateCase === 'late_excluded' ? PAST : FUTURE
		}
	};
	const candB: TransferTargetCandidateLine = {
		id: lB,
		order: { id: o2 },
		unit: 't',
		open_qty: '4.000',
		reserved: '1.000',
		created_at: '2026-06-15T08:00:00.000Z',
		group: {
			sequence: 2,
			estimated_delivery_date: candidateCase === 'eligible_sorted' ? FUTURE : LATER
		}
	};

	const targets = selectTransferTargets({
		fromLineId: lSrc,
		fromUnit: 't',
		fromRegion: `warehouse:${w1}`,
		caller: uMgr,
		today: TODAY,
		warehouses,
		candidates: [candA, candB],
		orders
	});

	if (candidateCase === 'eligible_sorted') {
		// Natural numeric sort puts SO-2 before SO-10 when date/ordered_on/created_at tie!
		return (
			targets.length === 2 &&
			targets[0]?.order_number === 'SO-2' &&
			targets[0]?.own === true &&
			targets[0]?.rest === '3' &&
			targets[0]?.batch_label === 'B2' &&
			targets[1]?.order_number === 'SO-10' &&
			targets[1]?.own === false &&
			targets[1]?.rest === '2000'
		);
	}
	// All other filter cases exclude candA, leaving only candB.
	return targets.length === 1 && targets[0]?.line === lB;
}
