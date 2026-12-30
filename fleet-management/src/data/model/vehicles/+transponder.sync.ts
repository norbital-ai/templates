import { Option, Schema } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { Instant } from '@norbital-ai/fuselage/pure';
import { normalizeTransponderPayload, parseInstantMs } from '../../../service/geo/+service.ts';
import {
	foldTransponderFixes,
	isMeaningfulTelemetryDelta,
	transponderPositionsStamp
} from '../../../service/telemetry/+service.ts';

/** The newest fix read, and a stamp of the answer it came in: a late fix is older than `since` but moves the stamp. */
const PollCursor = Schema.Struct({ since: Schema.String, positions: Schema.String });

export default sync('vehicles', 'transponder', {
	with: 'gps_transponder',
	policies: ['fleet_automation'],
	starters: ['fleet_operations', 'fleet_configuration'],
	read: function* ({ cursor, local_unchanged }, ctx) {
		const last = Option.getOrNull(Schema.decodeUnknownOption(PollCursor)(cursor));
		const pollPath = ctx.configuration.poll_path || '/api/positions';
		const payload = yield* ctx.request({
			method: 'GET',
			path: pollPath,
			query: last === null ? {} : { since: last.since },
			output: { kind: 'json' }
		});

		const fixes = normalizeTransponderPayload(payload, ctx.now);
		const positions = transponderPositionsStamp(payload, ctx.now);
		if (fixes.length === 0 || (local_unchanged && positions === last?.positions)) {
			return { rows: [], cursor };
		}

		const { byTransponder, maxInstantMs } = foldTransponderFixes(fixes);
		const prevCursorMs = last === null ? null : parseInstantMs(last.since);
		const effectiveMaxMs =
			maxInstantMs !== null && (prevCursorMs === null || maxInstantMs > prevCursorMs)
				? maxInstantMs
				: prevCursorMs;

		const transponderIds = [...byTransponder.keys()];
		const vehicles = yield* ctx.query.vehicles({
			name: 'row',
			where: { transponder_id: { in: transponderIds } },
			limit: transponderIds.length + 10
		});

		const rows = [];
		for (const veh of vehicles.rows) {
			const fix = byTransponder.get(veh.transponder_id);
			if (!fix) continue;
			if (!isMeaningfulTelemetryDelta(veh, fix)) continue;

			// `status`, `idle_since`, `active_geofences`, and `service_due` are always re-derived
			// from `before` + the fix inside `vehicles.update.transform` (never trusting stale values),
			// and are listed here only so those derived columns stay within the sync's admitted fields.
			rows.push({
				$id: veh.transponder_id,
				$version: fix.recorded_at,
				transponder_id: veh.transponder_id,
				status: veh.status,
				last_location: fix.location,
				current_speed_kmh: fix.speed_kmh,
				heading_deg: fix.heading_deg ?? veh.heading_deg,
				ignition_on: fix.ignition_on,
				odometer_km: fix.odometer_km ?? veh.odometer_km,
				fuel_pct: fix.fuel_pct ?? veh.fuel_pct,
				last_ping_at: fix.recorded_at,
				idle_since: veh.idle_since,
				active_geofences: [...(veh.active_geofences ?? [])],
				service_due: veh.service_due
			});
		}

		return {
			rows,
			cursor:
				effectiveMaxMs === null
					? cursor
					: { since: Instant.fromEpochMillis(effectiveMaxMs), positions }
		};
	},
	write: function* (changes) {
		return changes.map(() => null);
	}
});
