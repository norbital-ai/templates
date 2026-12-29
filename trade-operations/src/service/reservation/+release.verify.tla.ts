// Direct-import formal verification of `./+service.ts` (`selectLapsedReservations`, `selectReservationsWithoutDo`, `releasedReservationFindings`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import { staffOf } from '../order_notices/+service.js';
import {
	releasedReservationFindings,
	reservationExpiry,
	selectLapsedReservations,
	selectReservationsWithoutDo
} from './+service.ts';

type DueOffset = 'past' | 'within' | 'far';

const TODAY = PlainDate.unsafe('2026-06-15');

let dueOffset: DueOffset = 'within';
let heldByApproval = false;
let hasDo = false;

export function setReleaseCase(d: DueOffset, held: boolean, doExists: boolean) {
	dueOffset = d;
	heldByApproval = held;
	hasDo = doExists;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Approval-held orders/lines are never auto-released, DO-covered lines are skipped, and released lines emit exact digest findings. */
export function reservationAutoReleaseGuardsSound() {
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const p1 = testId<'products'>('p1');
	const uMgr = testId<'sys_user'>('u_mgr');
	const uSales = testId<'sys_user'>('u_sales');
	const tMgr = testId<'sys_team'>('t_mgr');

	const dueDate =
		dueOffset === 'past'
			? PlainDate.addDays(TODAY, -1)
			: dueOffset === 'within'
				? PlainDate.addDays(TODAY, 1)
				: PlainDate.addDays(TODAY, 5);

	const line = {
		id: l1,
		revision: 1,
		product: p1,
		unit: 'kg',
		reserved: '2000',
		group: null,
		order: { id: o1, estimated_delivery_date: dueDate, owner: uSales }
	};
	const heldSet = heldByApproval ? new Set([o1]) : new Set<Id<'orders'>>();

	const lapsed = selectLapsedReservations([line], heldSet);
	if ((lapsed.length === 1) !== !heldByApproval) return false;

	const selected = selectReservationsWithoutDo({
		lines: [line],
		heldOrderIds: heldSet,
		onDeliveryOrder: hasDo ? new Set([l1]) : new Set(),
		today: TODAY,
		thresholdDays: 1
	});
	const expectedSelected = !heldByApproval && !hasDo && dueOffset !== 'far';
	if ((selected.length === 1) !== expectedSelected) return false;

	const staff = staffOf([{ id: uMgr, team: tMgr }], [{ id: tMgr, policies: ['manager'] }]);
	const findings = releasedReservationFindings(
		selected.map((row) => ({
			lineId: row.id,
			orderId: o1,
			product: row.product,
			productName: 'Resin A',
			ownerId: uSales,
			date: row.dueDate,
			releasedQty: row.reserved,
			unit: row.unit,
			thresholdDays: 1
		})),
		staff
	);
	if (findings.length !== selected.length) return false;

	// Verify reservationExpiry across undated, lapsed, auto-release cutoff, at-risk window, and midnight-after-due
	if (reservationExpiry(null, 1, TODAY).kind !== 'undated') return false;
	const expWithRule = reservationExpiry(dueDate, 1, TODAY);
	if (dueOffset === 'past' && expWithRule.kind !== 'lapsed') return false;
	if (
		dueOffset === 'within' &&
		(expWithRule.kind !== 'no_do_cutoff' ||
			expWithRule.releaseDate !== TODAY ||
			expWithRule.daysLeft !== 0)
	)
		return false;
	if (dueOffset === 'far' && (expWithRule.kind !== 'no_do_cutoff' || expWithRule.daysLeft !== 4))
		return false;
	const expAtRisk = reservationExpiry(TODAY, 2, TODAY);
	if (expAtRisk.kind !== 'at_risk_no_do') return false;
	const expMidnight = reservationExpiry(dueDate, null, TODAY);
	if (dueOffset === 'past' && expMidnight.kind !== 'lapsed') return false;
	if (dueOffset !== 'past' && expMidnight.kind !== 'midnight_after_due') return false;
	return true;
}
