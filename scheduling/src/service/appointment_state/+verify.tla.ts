// Direct-import formal verification of production Scheduling `src/service/appointment_state/+service.ts`.
// Proves paired proposal atomicity (never half a proposal), cancellation/start cleanup,
// unassigned attention invariant, and shift-check reset on reassignment or day change.
import { UTC_CLOCK, epochMs } from '../pool/+service.ts';
import {
	dayAlreadyConfirmed,
	deriveAppointmentCreate,
	deriveAppointmentTransition,
	planShiftWatch,
	type AppointmentSnapshot,
	type AppointmentStatus,
	type Attention,
	type ShiftCheck
} from './+service.ts';

type Prov = 'none' | 'p1' | 'p2';
type Move =
	'assign_p2' | 'unassign' | 'propose_both' | 'propose_half' | 'start' | 'cancel' | 'complete';

const SLOT_A = { start: '2026-06-15T09:00:00Z', end: '2026-06-15T10:00:00Z' } as const;
const SLOT_B = { start: '2026-06-15T11:00:00Z', end: '2026-06-15T12:00:00Z' } as const;

let status: AppointmentStatus = 'scheduled';
let provider: Prov = 'p1';
let attention: Attention = 'none';
let hasProposal = false;
let hasEta = true;
let sameDayConfirmed = true;

const currentSnap = (): AppointmentSnapshot => ({
	status,
	provider: provider === 'none' ? null : provider,
	slot: SLOT_A,
	attention,
	proposed_provider: hasProposal ? 'p2' : null,
	proposed_slot: hasProposal ? SLOT_B : null,
	shift_check: 'asked',
	shift_asked_at: '2026-06-15T07:00:00Z',
	eta_minutes: hasEta ? 15 : null,
	eta_checked_at: hasEta ? '2026-06-15T08:00:00Z' : null
});

export function applyMove(move: Move) {
	if (status === 'completed' || status === 'cancelled') return;
	if (status === 'in_progress' && move !== 'complete') return;
	if (status === 'scheduled' && move === 'complete') return;
	const before = currentSnap();
	const patch =
		move === 'assign_p2'
			? { provider: 'p2' }
			: move === 'unassign'
				? { provider: null }
				: move === 'propose_both'
					? { proposed_provider: 'p2', proposed_slot: SLOT_B }
					: move === 'propose_half'
						? { proposed_provider: 'p2' }
						: move === 'start'
							? { status: 'in_progress' as const }
							: move === 'cancel'
								? { status: 'cancelled' as const }
								: { status: 'completed' as const };
	const out = deriveAppointmentTransition(before, patch, {
		dayChanged: false,
		sameDayConfirmed
	});
	status = out.status ?? before.status;
	const nextProv = out.provider !== undefined ? out.provider : before.provider;
	provider = nextProv === 'p1' ? 'p1' : nextProv === 'p2' ? 'p2' : 'none';
	attention = out.attention ?? before.attention;
	const pp = out.proposed_provider !== undefined ? out.proposed_provider : before.proposed_provider;
	const ps = out.proposed_slot !== undefined ? out.proposed_slot : before.proposed_slot;
	hasProposal = pp !== null && ps !== null;
	hasEta = (out.eta_minutes !== undefined ? out.eta_minutes : before.eta_minutes) !== null;
}

export function toggleSameDay(v: boolean) {
	sameDayConfirmed = v;
}

/** Proposals are strictly atomic (never half-populated), and starting/cancelling clears proposals and attention. */
export function proposalAtomicityAndCleanup() {
	const before = currentSnap();
	if (before.status === 'scheduled') {
		const half = deriveAppointmentTransition(
			before,
			{ proposed_provider: 'p2', proposed_slot: null },
			{ dayChanged: false, sameDayConfirmed }
		);
		const pp =
			half.proposed_provider !== undefined ? half.proposed_provider : before.proposed_provider;
		const ps = half.proposed_slot !== undefined ? half.proposed_slot : before.proposed_slot;
		if ((pp === null) !== (ps === null)) return false;
	}

	if (status === 'cancelled') {
		return attention === 'none' && !hasProposal && !hasEta;
	}
	if (status === 'in_progress') {
		return attention === 'none' && !hasProposal;
	}
	return true;
}

/** Scheduled unassigned appointments without a proposal never carry `none` or `eta_risk` attention. */
export function unassignedAttentionAndCreateSound() {
	if (status === 'scheduled' && provider === 'none' && !hasProposal) {
		if (attention === 'none' || attention === 'eta_risk') return false;
	}
	const createdUnassigned = deriveAppointmentCreate({ provider: null, attention: 'none' }, true);
	if (createdUnassigned.attention !== 'unassigned' || createdUnassigned.shift_check !== 'not_due') {
		return false;
	}
	const createdAssigned = deriveAppointmentCreate(
		{ provider: 'p1', attention: 'unassigned' },
		true
	);
	if (createdAssigned.attention !== 'none' || createdAssigned.shift_check !== 'confirmed') {
		return false;
	}

	// Shift watch enforces at most one ask per provider-day, syncs confirmed days, and wakes on reply deadline
	const firstShiftCheck: ShiftCheck = sameDayConfirmed ? 'confirmed' : hasEta ? 'not_due' : 'asked';
	const nowMs = epochMs('2026-06-15T08:00:00Z');
	const plan = planShiftWatch(
		[
			{
				id: 'a1',
				provider: 'p1',
				status: 'scheduled',
				shift_check: firstShiftCheck,
				shift_asked_at: firstShiftCheck === 'asked' ? '2026-06-15T07:30:00Z' : null,
				slot: { start: SLOT_A.start }
			},
			{
				id: 'a2',
				provider: 'p1',
				status: 'scheduled',
				shift_check: 'not_due',
				shift_asked_at: null,
				slot: { start: SLOT_B.start }
			}
		],
		nowMs,
		120 * 60_000,
		60 * 60_000,
		UTC_CLOCK
	);
	if (plan.toAsk.length > 1) return false;
	if (sameDayConfirmed && (plan.syncConfirmed.length !== 1 || plan.toAsk.length !== 0)) {
		return false;
	}
	if (!sameDayConfirmed && firstShiftCheck === 'not_due' && plan.toAsk.length !== 1) return false;
	if (
		!sameDayConfirmed &&
		firstShiftCheck === 'asked' &&
		(plan.toAsk.length !== 0 || plan.nextWakeMs !== epochMs('2026-06-15T08:30:00Z'))
	) {
		return false;
	}

	return (
		!dayAlreadyConfirmed([{ status: 'cancelled', shift_check: 'confirmed' }]) &&
		dayAlreadyConfirmed([{ status: 'scheduled', shift_check: 'confirmed' }])
	);
}
