// Direct-import formal verification of project zone extraction and declared-zone validation.
import { collectZonedEntries, findInvalidZone } from './+service.ts';

type ZoneInput = 'none' | 'blank' | 'Z1' | 'Z2' | 'BAD';
type ProjectMode = 'open' | 'restricted';

let row0Zone: ZoneInput = 'none';
let row1Zone: ZoneInput = 'Z1';
let projectMode: ProjectMode = 'restricted';

export function setRow0(next: ZoneInput) {
	row0Zone = next;
}

export function setRow1(next: ZoneInput) {
	row1Zone = next;
}

export function setProjectMode(next: ProjectMode) {
	projectMode = next;
}

const rawZone = (z: ZoneInput): string | null => (z === 'none' ? null : z === 'blank' ? '   ' : z);

/** Blank/null zones are ignored, undeclared-zone projects accept any zone, and restricted projects reject the first invalid row. */
export function projectZonesValidationSound() {
	const changes = [
		{ after: { project_id: 'p1', zone: rawZone(row0Zone) } },
		{ after: { project_id: 'p1', zone: rawZone(row1Zone) } }
	];
	const { entries, projectIds } = collectZonedEntries(changes);

	const r0Active = row0Zone !== 'none' && row0Zone !== 'blank';
	const r1Active = row1Zone !== 'none' && row1Zone !== 'blank';
	const expectedCount = (r0Active ? 1 : 0) + (r1Active ? 1 : 0);
	if (entries.length !== expectedCount) return false;
	if (projectIds.length !== (expectedCount > 0 ? 1 : 0)) return false;

	const projects =
		projectMode === 'open'
			? [{ id: 'p1', zones: [] }]
			: [{ id: 'p1', zones: [{ code: 'Z1' }, { code: 'Z2' }] }];
	const violation = findInvalidZone(entries, projects);

	if (projectMode === 'open') return violation === null;
	if (row0Zone === 'BAD')
		return violation !== null && violation.row === 0 && violation.zone === 'BAD';
	if (row1Zone === 'BAD')
		return violation !== null && violation.row === 1 && violation.zone === 'BAD';
	return violation === null;
}
