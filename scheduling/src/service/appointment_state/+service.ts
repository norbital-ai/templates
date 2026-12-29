// Pure zero-runtime-dep appointment state transition and shift-watch planning service.
import { epochMs, formatPartsDate, type ZoneClock } from '../pool/+service.ts';
export type AppointmentStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
export type ShiftCheck = 'not_due' | 'asked' | 'confirmed' | 'no_response' | 'declined';
export type Attention =
	'none' | 'unassigned' | 'eta_risk' | 'provider_inactive' | 'awaiting_approval';

export type MaybeClosedSlot<T extends string = string> = {
	readonly start: T;
	readonly end: T | null;
};

export type AppointmentSnapshot<P extends string = string, T extends string = string> = {
	readonly status: AppointmentStatus;
	readonly provider: P | null;
	readonly slot: MaybeClosedSlot<T>;
	readonly attention: Attention;
	readonly proposed_provider: P | null;
	readonly proposed_slot: MaybeClosedSlot<T> | null;
	readonly shift_check: ShiftCheck;
	readonly shift_asked_at: T | null;
	readonly eta_minutes: number | null;
	readonly eta_checked_at: T | null;
};

export type AppointmentPatch<P extends string = string, T extends string = string> = {
	readonly status?: AppointmentStatus;
	readonly provider?: P | null;
	readonly slot?: MaybeClosedSlot<T>;
	readonly attention?: Attention;
	readonly proposed_provider?: P | null;
	readonly proposed_slot?: MaybeClosedSlot<T> | null;
	readonly shift_check?: ShiftCheck;
	readonly shift_asked_at?: T | null;
	readonly eta_minutes?: number | null;
	readonly eta_checked_at?: T | null;
};

export const dayAlreadyConfirmed = (
	rows: readonly {
		readonly status: AppointmentStatus;
		readonly shift_check: ShiftCheck;
	}[]
): boolean =>
	rows.some(
		(r) =>
			r.status !== 'cancelled' &&
			(r.shift_check === 'confirmed' || r.status === 'in_progress' || r.status === 'completed')
	);

export function deriveAppointmentCreate<P extends string>(
	input: {
		readonly provider: P | null;
		readonly attention: Attention;
	},
	sameDayConfirmed: boolean
): { readonly attention: Attention; readonly shift_check: ShiftCheck } {
	const attention: Attention =
		input.provider === null
			? input.attention === 'none' || input.attention === 'eta_risk'
				? 'unassigned'
				: input.attention
			: input.attention === 'unassigned' || input.attention === 'provider_inactive'
				? 'none'
				: input.attention;
	const shift_check: ShiftCheck =
		input.provider !== null && sameDayConfirmed ? 'confirmed' : 'not_due';
	return { attention, shift_check };
}

export function deriveAppointmentTransition<
	P extends string,
	T extends string,
	S extends AppointmentPatch<P, T>
>(
	before: AppointmentSnapshot<P, T>,
	set: S,
	options: { readonly dayChanged: boolean; readonly sameDayConfirmed: boolean }
): S & AppointmentPatch<P, T> {
	if (before.status === 'completed' || before.status === 'cancelled') return set;

	const nextStatus = set.status ?? before.status;

	if (before.status === 'in_progress') {
		if (nextStatus === 'completed' && before.attention !== 'none' && set.attention === undefined)
			return { ...set, attention: 'none' };
		return set;
	}

	if (nextStatus === 'in_progress' || nextStatus === 'cancelled') {
		const extra: {
			attention?: Attention;
			proposed_provider?: null;
			proposed_slot?: null;
			eta_minutes?: null;
			eta_checked_at?: null;
		} = {};
		if (before.attention !== 'none' || set.attention !== undefined) extra.attention = 'none';
		if (before.proposed_provider !== null || set.proposed_provider !== undefined)
			extra.proposed_provider = null;
		if (before.proposed_slot !== null || set.proposed_slot !== undefined)
			extra.proposed_slot = null;
		if (nextStatus === 'cancelled') {
			if (before.eta_minutes !== null || set.eta_minutes !== undefined) extra.eta_minutes = null;
			if (before.eta_checked_at !== null || set.eta_checked_at !== undefined)
				extra.eta_checked_at = null;
		}
		return { ...set, ...extra };
	}

	const nextProvider = set.provider !== undefined ? set.provider : before.provider;
	const providerChanged = set.provider !== undefined && set.provider !== before.provider;

	let nextShiftCheck = set.shift_check !== undefined ? set.shift_check : before.shift_check;
	let nextShiftAskedAt =
		set.shift_asked_at !== undefined ? set.shift_asked_at : before.shift_asked_at;
	let nextEtaMinutes = set.eta_minutes !== undefined ? set.eta_minutes : before.eta_minutes;
	let nextEtaCheckedAt =
		set.eta_checked_at !== undefined ? set.eta_checked_at : before.eta_checked_at;
	let nextProposedProvider =
		set.proposed_provider !== undefined ? set.proposed_provider : before.proposed_provider;
	let nextProposedSlot = set.proposed_slot !== undefined ? set.proposed_slot : before.proposed_slot;
	let nextAttention = set.attention !== undefined ? set.attention : before.attention;

	if (providerChanged) {
		if (set.eta_minutes === undefined) nextEtaMinutes = null;
		if (set.eta_checked_at === undefined) nextEtaCheckedAt = null;
		if (set.shift_asked_at === undefined) nextShiftAskedAt = null;
		if (set.shift_check === undefined)
			nextShiftCheck = nextProvider !== null && options.sameDayConfirmed ? 'confirmed' : 'not_due';

		if (nextProvider !== null) {
			if (set.proposed_provider === undefined) nextProposedProvider = null;
			if (set.proposed_slot === undefined) nextProposedSlot = null;
			if (set.attention === undefined) nextAttention = 'none';
		} else if (set.proposed_provider === undefined && set.proposed_slot === undefined) {
			nextProposedProvider = null;
			nextProposedSlot = null;
		}
	} else if (options.dayChanged && nextProvider !== null) {
		if (set.eta_minutes === undefined) nextEtaMinutes = null;
		if (set.eta_checked_at === undefined) nextEtaCheckedAt = null;
		if (set.shift_asked_at === undefined) nextShiftAskedAt = null;
		if (set.shift_check === undefined)
			nextShiftCheck = options.sameDayConfirmed ? 'confirmed' : 'not_due';
	}

	if (nextProposedProvider === null && nextProposedSlot !== null) nextProposedSlot = null;
	if (nextProposedSlot === null && nextProposedProvider !== null) nextProposedProvider = null;

	const hasProposal = nextProposedProvider !== null && nextProposedSlot !== null;
	if (nextProvider === null) {
		if (hasProposal) {
			if (nextAttention !== 'provider_inactive' && nextAttention !== 'awaiting_approval')
				nextAttention = 'awaiting_approval';
		} else if (nextAttention !== 'provider_inactive' && nextAttention !== 'unassigned') {
			nextAttention = 'unassigned';
		}
	} else if (hasProposal) {
		if (nextAttention !== 'awaiting_approval' && nextAttention !== 'eta_risk')
			nextAttention = 'awaiting_approval';
	} else if (
		nextAttention === 'unassigned' ||
		nextAttention === 'provider_inactive' ||
		nextAttention === 'awaiting_approval'
	) {
		nextAttention = 'none';
	}

	const derived: {
		shift_check?: ShiftCheck;
		shift_asked_at?: T | null;
		eta_minutes?: number | null;
		eta_checked_at?: T | null;
		proposed_provider?: P | null;
		proposed_slot?: MaybeClosedSlot<T> | null;
		attention?: Attention;
	} = {};

	if (nextShiftCheck !== before.shift_check || set.shift_check !== undefined)
		derived.shift_check = nextShiftCheck;
	if (nextShiftAskedAt !== before.shift_asked_at || set.shift_asked_at !== undefined)
		derived.shift_asked_at = nextShiftAskedAt;
	if (nextEtaMinutes !== before.eta_minutes || set.eta_minutes !== undefined)
		derived.eta_minutes = nextEtaMinutes;
	if (nextEtaCheckedAt !== before.eta_checked_at || set.eta_checked_at !== undefined)
		derived.eta_checked_at = nextEtaCheckedAt;
	if (nextProposedProvider !== before.proposed_provider || set.proposed_provider !== undefined)
		derived.proposed_provider = nextProposedProvider;
	if (nextProposedSlot !== before.proposed_slot || set.proposed_slot !== undefined)
		derived.proposed_slot = nextProposedSlot;
	if (nextAttention !== before.attention || set.attention !== undefined)
		derived.attention = nextAttention;

	return { ...set, ...derived };
}

export type ShiftWatchAppointment<
	A extends string = string,
	P extends string = string,
	T extends string = string
> = {
	readonly id: A;
	readonly provider: P;
	readonly status: AppointmentStatus;
	readonly shift_check: ShiftCheck;
	readonly shift_asked_at: T | null;
	readonly slot: { readonly start: T };
};

export function planShiftWatch<T extends ShiftWatchAppointment>(
	rows: readonly T[],
	nowMs: number,
	leadMs: number,
	replyMs: number,
	clock: ZoneClock
): {
	readonly toAsk: readonly T[];
	readonly syncConfirmed: readonly T[];
	readonly nextWakeMs: number;
} {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		if (row.status === 'cancelled') continue;
		const day = formatPartsDate(clock.parts(epochMs(row.slot.start)));
		const key = `${row.provider}|${day}`;
		const list = groups.get(key);
		if (list === undefined) groups.set(key, [row]);
		else list.push(row);
	}

	const toAsk: T[] = [];
	const syncConfirmed: T[] = [];
	let nextWakeMs = Infinity;

	for (const group of groups.values()) {
		group.sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start));
		const scheduled = group.filter((r) => r.status === 'scheduled');
		if (scheduled.length === 0) continue;

		if (dayAlreadyConfirmed(group)) {
			for (const r of scheduled) if (r.shift_check === 'not_due') syncConfirmed.push(r);
			continue;
		}

		if (scheduled.some((r) => r.shift_check === 'declined')) {
			nextWakeMs = Math.min(nextWakeMs, nowMs);
			continue;
		}

		const askedRows = scheduled.filter((r) => r.shift_check === 'asked');
		if (askedRows.length > 0) {
			for (const r of askedRows)
				if (r.shift_asked_at !== null)
					nextWakeMs = Math.min(nextWakeMs, epochMs(r.shift_asked_at) + replyMs);
			continue;
		}

		if (scheduled.some((r) => r.shift_check === 'no_response')) continue;

		const earliest = scheduled.find((r) => r.shift_check === 'not_due');
		if (earliest === undefined) continue;
		const startMs = epochMs(earliest.slot.start);
		if (startMs > nowMs && startMs <= nowMs + leadMs) {
			toAsk.push(earliest);
			nextWakeMs = Math.min(nextWakeMs, nowMs + replyMs);
		} else if (startMs > nowMs + leadMs) {
			nextWakeMs = Math.min(nextWakeMs, startMs - leadMs);
		}
	}

	return { toAsk, syncConfirmed, nextWakeMs };
}
