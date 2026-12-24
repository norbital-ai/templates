import { msg, sync, type Finding } from '@norbital-ai/fuselage';
import { formatDecimal, roundCoord } from '../../../../lib/geo.js';

/**
 * A morning's delivery stops from a spreadsheet, into the unrouted queue. A stop whose DO is already waiting or on
 * the road is skipped, so a file sent twice adds nothing.
 */
export default sync('deliveries', 'stops_csv', {
	with: 'file',
	parser: ['csv', 'xlsx'],
	schema: {
		consignee_name: { kind: 'text' },
		address: { kind: 'text' },
		lat: { kind: 'number' },
		lng: { kind: 'number' },
		consignee_phone: { kind: 'text', optional: true },
		do_reference: { kind: 'text', optional: true },
		cargo_summary: { kind: 'text', optional: true },
		ordered_qty: { kind: 'number', optional: true },
		notes: { kind: 'text', optional: true }
	},
	read: function* ({ records }, ctx) {
		const references = [...new Set(records.flatMap((row) => row.do_reference?.trim() || []))];
		const { deliveries } = yield* ctx.query({
			deliveries: {
				where: {
					do_reference: { in: references },
					status: { in: ['pending', 'en_route', 'arrived'] }
				},
				fields: ['do_reference'],
				limit: Math.max(1, references.length * 2)
			}
		});
		const waiting = new Set(deliveries.rows.map((row) => row.do_reference));

		const problem = (row: (typeof records)[number]): Pick<Finding, 'field' | 'message'> | null => {
			if (row.consignee_name.trim() === '')
				return { field: 'consignee_name', message: 'errors.stops_consignee_required' };
			if (row.address.trim() === '')
				return { field: 'address', message: 'errors.stops_address_required' };
			if (Math.abs(row.lat) > 90) return { field: 'lat', message: 'errors.stops_latitude_range' };
			if (Math.abs(row.lng) > 180) return { field: 'lng', message: 'errors.stops_longitude_range' };
			if (row.ordered_qty != null && row.ordered_qty <= 0)
				return { field: 'ordered_qty', message: 'errors.stops_quantity_positive' };
			return null;
		};
		const findings = records.flatMap((row): Finding[] => {
			const found = problem(row);
			if (found !== null) return [{ at: row.$at, ...found, severity: 'refuse' }];
			const reference = row.do_reference?.trim();
			return reference && waiting.has(reference)
				? [
						{
							at: row.$at,
							field: 'do_reference',
							message: msg('errors.stops_already_waiting', { reference }),
							severity: 'warn'
						}
					]
				: [];
		});

		const skipped = new Set(findings.map((finding) => finding.at));
		const rows = records
			.filter((row) => !skipped.has(row.$at))
			.map((row) => ({
				consignee_name: row.consignee_name.trim(),
				address: row.address.trim(),
				location: { lat: roundCoord(row.lat), lng: roundCoord(row.lng) },
				ordered_qty: formatDecimal(row.ordered_qty ?? 1, 2),
				consignee_phone: row.consignee_phone?.trim() || null,
				do_reference: row.do_reference?.trim() || null,
				cargo_summary: row.cargo_summary?.trim() || null,
				notes: row.notes?.trim() || null
			}));
		return { rows, findings };
	}
});
