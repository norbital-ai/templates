// Direct-import formal verification of `./+service.ts` per-delivery reservation actions (`reservableQty`, `wantsFrom`, `isOwn`, `reservationActions`).
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import type { Delivery } from '../projection/+service.js';
import { isOwn, reservableQty, reservationActions, wantsFrom } from './+service.ts';

type DayCase = 'today' | 'future';
type AvailCase = 'positive' | 'zero' | 'negative' | 'missing';
type TargetCase =
	| 'own_open'
	| 'own_reserved'
	| 'own_waiting'
	| 'other_reserved'
	| 'others_kind'
	| 'kingdee_unlinked';

const TODAY = PlainDate.make('2026-06-15');
const FUTURE = PlainDate.make('2026-06-18');
const REGION_A = 'warehouse:w1';
const REGION_B = 'warehouse:w2';

let dayCase: DayCase = 'today';
let availCase: AvailCase = 'positive';
let targetCase: TargetCase = 'own_reserved';
let actorPresent = true;
let peerOwnWants = true;

export function setReservableCase(d: DayCase, a: AvailCase) {
	dayCase = d;
	availCase = a;
	targetCase = 'own_reserved';
	actorPresent = true;
	peerOwnWants = true;
}

export function setActionCase(t: TargetCase, hasActor: boolean, ownWants: boolean) {
	dayCase = 'today';
	availCase = 'positive';
	targetCase = t;
	actorPresent = hasActor;
	peerOwnWants = ownWants;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** `reservableQty`, `wantsFrom`, `isOwn`, and `reservationActions` enforce warehouse availability, ownership, approval lock, and Ask eligibility. */
export function reservationActionRulesSound() {
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const o1 = testId<'orders'>('o1');
	const o2 = testId<'orders'>('o2');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');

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

	const ownPeer: Delivery = {
		line: {
			kind: 'order',
			lineId: l2,
			line: l2,
			orderId: o2,
			orderNumber: 'SO-OWN',
			direction: 'sales',
			linked: true,
			ownerId: u1,
			ownerName: 'Alice',
			batchLabel: '',
			date: FUTURE,
			openQty: '5',
			reserved: '0',
			unit: 't',
			orderedOn: TODAY,
			createdAt: '2026-06-15T00:00:00.000Z',
			regionKey: peerOwnWants ? REGION_A : REGION_B,
			unaudited: false,
			held: false
		},
		day: FUTURE,
		open: parseDecimalUnsafe('5'),
		reserved: DECIMAL_ZERO,
		rest: parseDecimalUnsafe('5'),
		there: parseDecimalUnsafe('9'),
		wanted: parseDecimalUnsafe('5'),
		left: parseDecimalUnsafe('4'),
		answer: { kind: 'ok', on: 'stock' },
		state: 'open',
		flags: []
	};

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
							targetCase === 'other_reserved' ? u2 : targetCase === 'kingdee_unlinked' ? null : u1,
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
		targetCase === 'own_open' || targetCase === 'own_reserved' || targetCase === 'other_reserved';
	if (wantsA !== expectedWantsA) return false;
	if (wantsFrom(target, null)) return false;

	const actions = reservationActions(target, actorId, [target, ownPeer]);
	if (!actorPresent || targetCase === 'kingdee_unlinked' || targetCase === 'own_waiting') {
		return actions.length === 0;
	}
	if (targetCase === 'other_reserved' || targetCase === 'others_kind') {
		return peerOwnWants ? actions.length === 1 && actions[0] === 'ask' : actions.length === 0;
	}
	if (targetCase === 'own_open') {
		return actions.length === 1 && actions[0] === 'reserve';
	}
	return (
		actions.length === 3 &&
		actions[0] === 'reserve' &&
		actions[1] === 'release' &&
		actions[2] === 'give'
	);
}
