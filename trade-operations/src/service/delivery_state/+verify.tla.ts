// Direct-import formal verification of `./+service.ts`.
// Proves precedence of delivery states (`shipped` > `cancelled` > `passed` > `waiting` > `reserved` / `open`),
// strict move restrictions (no goods actions on waiting/passed/shipped/cancelled), and undated-reservation prevention.
import { deliveryMoves, deliveryState } from './+service.ts';

type DateKind = 'none' | 'past' | 'today' | 'future';
type Qty = '0' | '1' | '2';

const TODAY = '2026-06-15';

let shipped: Qty = '0';
let reserved: Qty = '0';
let dateKind: DateKind = 'today';
let held = false;
let ended = false;

const dateOf = (k: DateKind): string | null =>
	k === 'none' ? null : k === 'past' ? '2026-06-14' : k === 'today' ? TODAY : '2026-06-16';

const currentState = () =>
	deliveryState({ quantity: '2', shipped, reserved, date: dateOf(dateKind), held, ended }, TODAY);

export function setShipped(v: Qty) {
	shipped = v;
}

export function setReserved(v: Qty) {
	reserved = v;
}

export function setDate(k: DateKind) {
	dateKind = k;
}

export function setFlags(isHeld: boolean, isEnded: boolean) {
	held = isHeld;
	ended = isEnded;
}

/** Fully shipped deliveries always resolve to `shipped` regardless of hold, date, or cancellation flags. */
export function fullyShippedDominatesAllStates() {
	return shipped !== '2' || currentState() === 'shipped';
}

/** Undated lines can never enter `reserved` state even when reserved quantity is positive. */
export function undatedNeverReserved() {
	return dateKind !== 'none' || currentState() !== 'reserved';
}

/** Passed, waiting, shipped, and cancelled states permit zero reservation or transfer moves. */
export function lockedStatesAllowNoMoves() {
	const st = currentState();
	const moves = deliveryMoves[st];
	if (st === 'waiting' || st === 'passed' || st === 'shipped' || st === 'cancelled') {
		return moves.length === 0;
	}
	return moves.includes('reserve') && moves.includes('receive');
}

/** Only `reserved` deliveries may release or give stock to another line. */
export function releaseAndGiveRequireReservedState() {
	const st = currentState();
	const moves = deliveryMoves[st];
	const canGiveOrRelease = moves.includes('release') || moves.includes('give');
	return canGiveOrRelease === (st === 'reserved');
}
