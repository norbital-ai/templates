// Direct-import formal verification of work order validation, deduplication, coordinate checks, and import planning.
import {
	placeOfWorkOrder,
	planWorkOrderImport,
	sameWork,
	serialDay,
	sheetRecords,
	validateWorkOrders,
	validPoint,
	type WorkOrder
} from './+service.ts';

type ImportProbe =
	'existing_site_dedupe' | 'new_site_located' | 'new_site_unlocated' | 'duplicate_ref';

let importProbe: ImportProbe = 'existing_site_dedupe';

export function setImportProbe(next: ImportProbe) {
	importProbe = next;
}

/** Work-order import preserves conservation (created + skipped + unlocated = rows), deduplicates idempotently, and guards coordinates. */
export function workOrderPlanningAndValidationSound() {
	if (serialDay('46174') !== '2026-06-01') return false;
	const recs = sheetRecords({
		columns: [' Site ', 'Title'],
		rows: [
			['Blk 10', 'Fix'],
			['', '']
		]
	});
	if (recs.length !== 1 || recs[0]?.['site'] !== 'Blk 10') return false;
	if (validPoint({ latitude: 95, longitude: 103 }) !== null) return false;
	if (validPoint({ latitude: 1.35, longitude: 103.82 }) === null) return false;

	const baseRow: WorkOrder = {
		site: 'Blk 10 Orchard Rd 238823',
		scheduled_for: '2026-06-01',
		title: 'Inspect pipe',
		external_ref: 'WO-1'
	};
	const place = placeOfWorkOrder(baseRow);
	if (place.site_key !== '238823') return false;
	if (sameWork('s1', '2026-06-01', '  Inspect   Pipe ') !== 's1|2026-06-01|inspect pipe')
		return false;

	if (importProbe === 'duplicate_ref') {
		const validated = validateWorkOrders([baseRow, baseRow]);
		return validated.firstProblem?.kind === 'ref_repeated';
	}

	const rows: WorkOrder[] =
		importProbe === 'new_site_located'
			? [{ ...baseRow, latitude: 1.35, longitude: 103.82 }]
			: [baseRow];
	const existingSites =
		importProbe === 'existing_site_dedupe'
			? [{ id: 's1', site_code: null, site_key: '238823' }]
			: [];
	const existingJobs =
		importProbe === 'existing_site_dedupe'
			? [
					{
						site_id: 's1',
						scheduled_for: '2026-06-01',
						title: 'Inspect pipe',
						external_ref: 'WO-1'
					}
				]
			: [];

	const validated = validateWorkOrders(rows);
	if (validated.firstProblem !== null) return false;

	const plan = planWorkOrderImport(rows, existingSites, existingJobs);
	if (plan.created + plan.skipped + plan.unlocated.length !== rows.length) return false;
	if (importProbe === 'existing_site_dedupe') return plan.skipped === 1 && plan.created === 0;
	if (importProbe === 'new_site_located') return plan.sites === 1 && plan.created === 1;
	return plan.unlocated.length === 1 && plan.created === 0;
}
