// Direct-import formal verification of `./+service.ts` per-delivery reservation actions (`reservableQty`, `wantsFrom`, `isOwn`, `reservationActions`, `canManageTransfer`).
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import type { Delivery } from '../projection/+service.js';
import {
	canManageTransfer,
	isOwn,
	reservableQty,
	reservationActions,
	wantsFrom,
	type TeamTreeNode
} from './+service.ts';

type DayCase = 'today' | 'future';
type AvailCase = 'positive' | 'zero' | 'negative' | 'missing';
type TargetCase =
	| 'own_open'
	| 'own_reserved'
	| 'own_waiting'
	| 'other_reserved'
	| 'other_open'
	| 'others_kind'
	| 'kingdee_unlinked';
type TransferAuthCase =
	| 'admin'
	| 'manager_same_team'
	| 'manager_child_team'
	| 'manager_own_order'
	| 'manager_other_branch'
	| 'sales_self'
	| 'sales_peer'
	| 'cycle_unrelated'
	| 'missing_caller';

const TODAY = PlainDate.make('2026-06-15');
const FUTURE = PlainDate.make('2026-06-18');
const REGION_A = 'warehouse:w1';
const REGION_B = 'warehouse:w2';

let dayCase: DayCase = 'today';
let availCase: AvailCase = 'positive';
let targetCase: TargetCase = 'own_reserved';
let actorPresent = true;
let canTransferFlag = false;
let transferAuthCase: TransferAuthCase = 'admin';

export function setReservableCase(d: DayCase, a: AvailCase) {
	dayCase = d;
	availCase = a;
	targetCase = 'own_reserved';
	actorPresent = true;
	canTransferFlag = false;
	transferAuthCase = 'admin';
}

export function setActionCase(t: TargetCase, hasActor: boolean, canTransfer: boolean) {
	dayCase = 'today';
	availCase = 'positive';
	targetCase = t;
	actorPresent = hasActor;
	canTransferFlag = canTransfer;
	transferAuthCase = 'admin';
}

export function setTransferAuthCase(c: TransferAuthCase) {
	dayCase = 'today';
	availCase = 'positive';
	targetCase = 'own_reserved';
	actorPresent = true;
	canTransferFlag = true;
	transferAuthCase = c;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** `reservableQty`, `wantsFrom`, `isOwn`, `reservationActions`, and `canManageTransfer` enforce strict Manager-only transfer authority, warehouse availability, ownership, and approval lock. */
export function reservationActionRulesSound() {
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const tMgr = testId<'sys_team'>('t-mgr');
	const tSalesChild = testId<'sys_team'>('t-sales-child');
	const tSalesOther = testId<'sys_team'>('t-sales-other');
	const tCycleA = testId<'sys_team'>('t-cycle-a');
	const tCycleB = testId<'sys_team'>('t-cycle-b');

	const region =
		availCase === 'missing'
			? undefined
			: {
					available: parseDecimalUnsafe(
						availCase === 'positive' ? '4' : availCase === 'zero' ? '0' : '-2'
					)
				};
	const day = dayCase === 'today' ? TODAY : FUTURE;
	const qty = reservableQty({ day, rest: parseDecimalUnsafe('3') }, region, TODAY);
	if (availCase === 'missing' || availCase === 'negative') {
		if (cmpDecimal(qty, DECIMAL_ZERO) !== 0) return false;
	} else if (dayCase === 'today') {
		const expected = availCase === 'positive' ? '7' : '3';
		if (cmpDecimal(qty, parseDecimalUnsafe(expected)) !== 0) return false;
	} else {
		const expected = availCase === 'positive' ? '4' : '0';
		if (cmpDecimal(qty, parseDecimalUnsafe(expected)) !== 0) return false;
	}

	const target: Delivery =
		targetCase === 'others_kind'
			? {
					line: {
						kind: 'others',
						lineId: 'others:1',
						lines: 1,
						direction: 'sales',
						linked: true,
						date: FUTURE,
						openQty: '5',
						reserved: '2',
						unit: 't',
						orderedOn: TODAY,
						createdAt: '2026-06-15T00:00:00.000Z',
						regionKey: REGION_A,
						unaudited: false,
						held: false
					},
					day: FUTURE,
					open: parseDecimalUnsafe('5'),
					reserved: parseDecimalUnsafe('2'),
					rest: parseDecimalUnsafe('3'),
					there: parseDecimalUnsafe('7'),
					wanted: parseDecimalUnsafe('3'),
					left: parseDecimalUnsafe('4'),
					state: 'reserved',
					answer: { kind: 'reserved' },
					flags: []
				}
			: {
					line: {
						kind: 'order',
						lineId: l1,
						line: targetCase === 'kingdee_unlinked' ? null : l1,
						orderId: targetCase === 'kingdee_unlinked' ? null : o1,
						orderNumber: 'SO-1',
						direction: 'sales',
						linked: true,
						ownerId:
							targetCase === 'other_reserved' || targetCase === 'other_open'
								? u2
								: targetCase === 'kingdee_unlinked'
									? null
									: u1,
						ownerName: 'User',
						batchLabel: '',
						date: day,
						openQty: '5',
						reserved: targetCase === 'own_reserved' || targetCase === 'other_reserved' ? '2' : '0',
						unit: 't',
						orderedOn: TODAY,
						createdAt: '2026-06-15T00:00:00.000Z',
						regionKey: REGION_A,
						unaudited: false,
						held: targetCase === 'own_waiting'
					},
					day,
					open: parseDecimalUnsafe('5'),
					reserved: parseDecimalUnsafe(
						targetCase === 'own_reserved' || targetCase === 'other_reserved' ? '2' : '0'
					),
					rest: parseDecimalUnsafe(
						targetCase === 'own_reserved' || targetCase === 'other_reserved' ? '3' : '5'
					),
					there: parseDecimalUnsafe('9'),
					wanted: parseDecimalUnsafe('5'),
					left: parseDecimalUnsafe('4'),
					state:
						targetCase === 'own_waiting'
							? 'waiting'
							: targetCase === 'own_reserved' || targetCase === 'other_reserved'
								? 'reserved'
								: 'open',
					answer: { kind: 'ok', on: 'stock' },
					flags: []
				};

	const actorId = actorPresent ? u1 : null;
	const ownCheck = isOwn(target, actorId);
	const expectedOwn =
		actorPresent &&
		(targetCase === 'own_open' || targetCase === 'own_reserved' || targetCase === 'own_waiting');
	if (ownCheck !== expectedOwn) return false;

	const wantsA = wantsFrom(target, REGION_A);
	const wantsB = wantsFrom(target, REGION_B);
	if (wantsB) return false;
	const expectedWantsA =
		targetCase === 'own_open' ||
		targetCase === 'own_reserved' ||
		targetCase === 'other_reserved' ||
		targetCase === 'other_open';
	if (wantsA !== expectedWantsA) return false;
	if (wantsFrom(target, null)) return false;

	const actions = reservationActions(target, actorId, canTransferFlag);
	let actionsOk = false;
	if (
		!actorPresent ||
		targetCase === 'kingdee_unlinked' ||
		targetCase === 'own_waiting' ||
		targetCase === 'others_kind' ||
		targetCase === 'other_open'
	) {
		actionsOk = actions.length === 0;
	} else if (targetCase === 'other_reserved') {
		actionsOk = canTransferFlag
			? actions.length === 1 && actions[0] === 'give'
			: actions.length === 0;
	} else if (targetCase === 'own_open') {
		actionsOk = actions.length === 1 && actions[0] === 'reserve';
	} else {
		actionsOk = canTransferFlag
			? actions.length === 3 &&
				actions[0] === 'reserve' &&
				actions[1] === 'release' &&
				actions[2] === 'give'
			: actions.length === 2 && actions[0] === 'reserve' && actions[1] === 'release';
	}
	if (!actionsOk) return false;

	// Verify Manager-only transfer authorization across team hierarchy and cycle edge cases.
	const teams: readonly TeamTreeNode[] = [
		{ id: tMgr, parent: null, policies: ['manager'] },
		{ id: tSalesChild, parent: tMgr, policies: ['sales'] },
		{ id: tSalesOther, parent: null, policies: ['sales'] },
		{ id: tCycleA, parent: tCycleB, policies: ['sales'] },
		{ id: tCycleB, parent: tCycleA, policies: ['sales'] }
	];
	const authAllowed =
		transferAuthCase === 'admin'
			? canManageTransfer({
					caller: { id: u1, admin: true, team: null },
					fromOwner: { id: u2, team: tSalesOther },
					teams
				})
			: transferAuthCase === 'manager_same_team'
				? canManageTransfer({
						caller: { id: u1, admin: false, team: tMgr },
						fromOwner: { id: u2, team: tMgr },
						teams
					})
				: transferAuthCase === 'manager_child_team'
					? canManageTransfer({
							caller: { id: u1, admin: false, team: tMgr },
							fromOwner: { id: u2, team: tSalesChild },
							teams
						})
					: transferAuthCase === 'manager_own_order'
						? canManageTransfer({
								caller: { id: u1, admin: false, team: tMgr },
								fromOwner: { id: u1, team: tMgr },
								teams
							})
						: transferAuthCase === 'manager_other_branch'
							? canManageTransfer({
									caller: { id: u1, admin: false, team: tMgr },
									fromOwner: { id: u2, team: tSalesOther },
									teams
								})
							: transferAuthCase === 'sales_self'
								? canManageTransfer({
										caller: { id: u1, admin: false, team: tSalesChild },
										fromOwner: { id: u1, team: tSalesChild },
										teams
									})
								: transferAuthCase === 'sales_peer'
									? canManageTransfer({
											caller: { id: u1, admin: false, team: tSalesChild },
											fromOwner: { id: u2, team: tSalesChild },
											teams
										})
									: transferAuthCase === 'cycle_unrelated'
										? canManageTransfer({
												caller: { id: u1, admin: false, team: tMgr },
												fromOwner: { id: u2, team: tCycleA },
												teams
											})
										: canManageTransfer({
												caller: null,
												fromOwner: { id: u2, team: tSalesChild },
												teams
											});
	const expectedAllowed =
		transferAuthCase === 'admin' ||
		transferAuthCase === 'manager_same_team' ||
		transferAuthCase === 'manager_child_team' ||
		transferAuthCase === 'manager_own_order';
	return authAllowed === expectedAllowed;
}
