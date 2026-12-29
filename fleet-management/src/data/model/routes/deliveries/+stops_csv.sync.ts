import { msg, sync, type Finding } from '@norbital-ai/fuselage';
import { caseVariants } from '../../../../service/intake/+service.ts';
import { formatDecimal, roundCoord } from '../../../../service/geo/+service.ts';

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
		const refSpellings = caseVariants(records.map((row) => row.do_reference));

		const waitingUpper = new Set<string>();
		if (refSpellings.length > 0) {
			const deliveries = yield* ctx.query.deliveries({
				name: 'row',
				where: {
					do_reference: { in: refSpellings },
					status: { in: ['pending', 'en_route', 'arrived'] }
				},
				limit: Math.max(1, refSpellings.length * 2)
			});
			for (const row of deliveries.rows) {
				if (row.do_reference != null) {
					waitingUpper.add(row.do_reference.trim().toUpperCase());
				}
			}
		}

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

		const findings: Finding[] = [];
		const seenInFile = new Set<string>();
		const rows = [];

		for (const row of records) {
			const found = problem(row);
			if (found !== null) {
				findings.push({ at: row.$at, ...found, severity: 'refuse' });
				continue;
			}
			const reference = row.do_reference?.trim() || null;
			const refKey = reference?.toUpperCase() ?? null;
			if (refKey !== null && (waitingUpper.has(refKey) || seenInFile.has(refKey))) {
				findings.push({
					at: row.$at,
					field: 'do_reference',
					message: msg('errors.stops_already_waiting', { reference: reference ?? refKey }),
					severity: 'warn'
				});
				continue;
			}
			if (refKey !== null) seenInFile.add(refKey);
			rows.push({
				consignee_name: row.consignee_name.trim(),
				address: row.address.trim(),
				location: { lat: roundCoord(row.lat), lng: roundCoord(row.lng) },
				ordered_qty: formatDecimal(row.ordered_qty ?? 1, 2),
				consignee_phone: row.consignee_phone?.trim() || null,
				do_reference: reference,
				cargo_summary: row.cargo_summary?.trim() || null,
				notes: row.notes?.trim() || null
			});
		}

		return { rows, findings };
	}
});
