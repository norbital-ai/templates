// Direct-import formal verification of Fleet Management `src/service/health/+service.ts`.
// Proves heartbeat offline escalation and deduplication, compliance expiry severity, and maintenance due thresholds.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	evaluateDriverCompliance,
	evaluateHeartbeats,
	evaluateVehicleCompliance,
	evaluateVehicleMaintenance
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type PingAge = 'fresh' | 'warn_45m' | 'crit_120m';
type HorizonCase = 'expired' | 'due_soon' | 'far';

let pingAge: PingAge = 'fresh';
let horizonCase: HorizonCase = 'far';
let alreadyOpen = false;

export function setHealthCase(p: PingAge, h: HorizonCase, open: boolean) {
	pingAge = p;
	horizonCase = h;
	alreadyOpen = open;
}

const NOW = Instant.make('2026-04-10T10:00:00.000Z');
const NOW_MS = Date.parse('2026-04-10T10:00:00.000Z');
const TODAY = PlainDate.make('2026-04-10');
const EXPIRY_HORIZON = PlainDate.make('2026-05-10');
const SERVICE_HORIZON = PlainDate.make('2026-04-24');

/** Heartbeat silence, compliance expiry, and maintenance checks enforce deduplication and severity thresholds. */
export function fleetHealthRulesSound() {
	const pingAt =
		pingAge === 'fresh'
			? Instant.make('2026-04-10T09:45:00.000Z')
			: pingAge === 'warn_45m'
				? Instant.make('2026-04-10T09:15:00.000Z')
				: Instant.make('2026-04-10T08:00:00.000Z');
	const vehId = testId<'vehicles'>('veh-1');
	const drvId = testId<'drivers'>('drv-1');
	const openVeh = alreadyOpen ? new Set([vehId]) : new Set<Id<'vehicles'>>();
	const openDrv = alreadyOpen ? new Set([drvId]) : new Set<Id<'drivers'>>();

	const hb = evaluateHeartbeats(
		[
			{
				id: vehId,
				revision: 1,
				registration_no: 'SGX1',
				transponder_id: 'TR-1',
				status: 'en_route',
				driver_id: drvId,
				last_location: { lat: 1.3, lng: 103.8 },
				last_ping_at: pingAt
			}
		],
		openVeh,
		NOW_MS,
		NOW
	);
	if (pingAge === 'fresh') {
		if (hb.vehicleUpdates.length !== 0 || hb.offlineAlerts.length !== 0) return false;
	} else {
		if (hb.vehicleUpdates.length !== 1 || hb.vehicleUpdates[0]?.set.status !== 'offline') {
			return false;
		}
		if (alreadyOpen && hb.offlineAlerts.length !== 0) return false;
		if (!alreadyOpen) {
			const expectSev = pingAge === 'crit_120m' ? 'critical' : 'warning';
			if (hb.offlineAlerts.length !== 1 || hb.offlineAlerts[0]?.severity !== expectSev) {
				return false;
			}
		}
	}

	const checkDate =
		horizonCase === 'expired'
			? PlainDate.make('2026-04-01')
			: horizonCase === 'due_soon'
				? PlainDate.make('2026-04-20')
				: PlainDate.make('2026-08-01');

	const vehComp = evaluateVehicleCompliance(
		[
			{
				id: vehId,
				registration_no: 'SGX1',
				insurance_expiry: checkDate,
				road_tax_expiry: null,
				inspection_expiry: null
			}
		],
		openVeh,
		TODAY,
		EXPIRY_HORIZON,
		NOW
	);
	const drvComp = evaluateDriverCompliance(
		[{ id: drvId, employee_code: 'D01', full_name: 'Lee', license_expiry: checkDate }],
		openDrv,
		TODAY,
		EXPIRY_HORIZON,
		NOW
	);
	const vehMaint = evaluateVehicleMaintenance(
		[
			{
				id: vehId,
				registration_no: 'SGX1',
				odometer_km: horizonCase === 'expired' ? '15100.0' : '10000.0',
				next_service_km: '15000.0',
				next_service_date: checkDate
			}
		],
		openVeh,
		TODAY,
		SERVICE_HORIZON,
		NOW
	);

	if (alreadyOpen || horizonCase === 'far') {
		return vehComp.length === 0 && drvComp.length === 0 && vehMaint.length === 0;
	}
	const expectSev = horizonCase === 'expired' ? 'critical' : 'warning';
	return (
		vehComp[0]?.severity === expectSev &&
		drvComp[0]?.severity === expectSev &&
		vehMaint[0]?.severity === expectSev
	);
}
