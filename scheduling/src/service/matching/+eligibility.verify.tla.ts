// Direct-import formal verification of production Scheduling `src/service/matching/+service.ts` eligibility gate.
// Proves exact refusal precedence across all 6 boolean axes (`inactive > skill > day > hours > time_off > booked`).
import {
	evaluateProviderRefusal,
	type PureBusyInterval,
	type PurePoint,
	type PureProviderEligibility
} from './+service.ts';

const LOC_A: PurePoint = { lat: 1.3, lng: 103.8 };
const HOUR_MS = 3_600_000;
const BASE_MS = Date.UTC(2026, 5, 15, 9, 0, 0);

let providerActive = true;
let hasSkill = true;
let worksDay = true;
let withinHours = true;
let onTimeOff = false;
let hasConflict = false;

export function setEligibilityAxes(
	active: boolean,
	skill: boolean,
	dayOk: boolean,
	hoursOk: boolean,
	off: boolean,
	conflict: boolean
) {
	providerActive = active;
	hasSkill = skill;
	worksDay = dayOk;
	withinHours = hoursOk;
	onTimeOff = off;
	hasConflict = conflict;
}

/** Eligibility refusal strictly prioritizes `inactive > skill > day > hours > time_off > booked`. */
export function refusalPrecedenceExact() {
	const provider: PureProviderEligibility = {
		status: providerActive ? 'active' : 'inactive',
		skills: hasSkill ? new Set(['plumbing']) : new Set(['electrical']),
		workDays: worksDay ? new Set(['mon']) : new Set(['tue']),
		startMin: 540,
		endMin: 1020,
		off: onTimeOff ? [{ from: '2026-06-15', to: '2026-06-15' }] : []
	};
	const busy: readonly PureBusyInterval[] = hasConflict
		? [{ id: 'b1', startMs: BASE_MS, endMs: BASE_MS + HOUR_MS, location: LOC_A }]
		: [];
	const r = evaluateProviderRefusal(
		provider,
		{
			wantSkill: 'plumbing',
			weekDay: 'mon',
			day: '2026-06-15',
			startMin: withinHours ? 540 : 480,
			lengthMin: 60,
			startMs: BASE_MS,
			endMs: BASE_MS + HOUR_MS,
			location: LOC_A
		},
		busy,
		15
	);
	if (!providerActive) return r === 'inactive';
	if (!hasSkill) return r === 'skill';
	if (!worksDay) return r === 'day';
	if (!withinHours) return r === 'hours';
	if (onTimeOff) return r === 'time_off';
	if (hasConflict) return r === 'booked';
	return r === null;
}
