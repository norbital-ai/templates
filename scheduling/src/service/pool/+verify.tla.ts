// Direct-import formal verification of production Scheduling pool windowing and busy-hold assembly (`./+service.ts`).
import { Instant, PlainDate } from '@norbital-ai/fuselage/pure';
import {
	UTC_CLOCK,
	dayOf,
	driveRequest,
	epochMs,
	formatPartsDate,
	parsePlainDateParts,
	poolOf,
	poolRequest,
	withDrive
} from './+service.ts';

type ApptStatus = 'scheduled' | 'cancelled';

let apptStatus: ApptStatus = 'scheduled';
let hasProposal = false;

export function setPoolCase(nextStatus: ApptStatus, proposal: boolean) {
	apptStatus = nextStatus;
	hasProposal = proposal;
}

/** Cancelled rows never enter busy holds, pending proposals do, and day/week windows cover requested instants. */
export function poolAssemblySound() {
	const from = Instant.make('2026-06-15T09:00:00.000Z');
	const end = Instant.make('2026-06-15T10:00:00.000Z');
	const day = dayOf(from, UTC_CLOCK);
	if (epochMs(day.start) > epochMs(from) || epochMs(day.end) <= epochMs(from)) return false;
	const parsed = parsePlainDateParts(formatPartsDate(UTC_CLOCK.parts(epochMs(from))));
	if (parsed.year !== 2026 || parsed.month !== 6 || parsed.day !== 15) return false;

	const req = poolRequest(from, end, UTC_CLOCK);
	if (req.providers.where.status.eq !== 'active') return false;

	const dr = driveRequest(['1.30,103.80>1.35,103.85']);
	if (dr.where.leg.in.length !== 1) return false;

	const basePool = poolOf<string, string>(
		{
			providers: { rows: [] },
			appointments: {
				rows: [
					{
						id: 'a1',
						provider: 'p1',
						slot: { start: from, end },
						location: null,
						status: apptStatus,
						attention: 'none',
						proposed_provider: hasProposal ? 'p2' : null,
						proposed_slot: hasProposal ? { start: from, end } : null
					}
				]
			},
			provider_time_off: { rows: [] }
		},
		from,
		end,
		UTC_CLOCK
	);
	const withCached = withDrive(basePool, [{ leg: 'a>b', minutes: 12 }]);
	if (withCached.drive?.get('a>b') !== 12) return false;
	if (apptStatus === 'cancelled') return withCached.busy.length === 0;
	return (
		withCached.busy.length === (hasProposal ? 2 : 1) &&
		PlainDate.make('2026-06-15') === '2026-06-15'
	);
}
