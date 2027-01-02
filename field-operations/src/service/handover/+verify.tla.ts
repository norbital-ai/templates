// Direct-import formal verification of handover bundle isolation, RFC-4180 CSV escaping, geolocation formatting, and codes.
import {
	buildHandoverFiles,
	csv,
	geolocation,
	handoverSiteCode,
	jobRow,
	photoRow,
	type HandoverJobInput,
	type HandoverPhotoInput,
	type HandoverSiteInput
} from './+service.ts';

let includeGeo = true;
let includeForeignPhoto = false;

export function setHandoverCase(geo: boolean, foreign: boolean) {
	includeGeo = geo;
	includeForeignPhoto = foreign;
}

/** Handover produces 3 files per site, scopes jobs & photos strictly to their site, and escapes CSV safely. */
export function handoverBundleSound() {
	const point = includeGeo ? { lat: 1.35, lng: 103.82 } : null;
	const geo = geolocation(point, 'Block 10');
	if (includeGeo && (geo === null || geo.srid !== 4326 || geo.geometry.lon !== 103.82))
		return false;
	if (!includeGeo && geo !== null) return false;

	const code = handoverSiteCode({ id: 'site_12345678', name: 'Block 10', unit_number: '#02-01' });
	if (!code.endsWith('12345678')) return false;

	const escaped = csv(
		['a', 'b', 'c'],
		[
			{ a: 'hello, "world"', b: 42, c: -7 },
			{ a: '=SUM(A1)', b: ' +cmd', c: '\t-evil' },
			{ a: '@HYPERLINK("x")', b: '-20.00', c: 0 }
		]
	);
	if (
		!escaped.includes('"hello, ""world"""') ||
		!escaped.includes(',-7\r\n') ||
		!escaped.includes("'=SUM(A1),' +cmd,'\t-evil") ||
		!escaped.includes(`"'@HYPERLINK(""x"")",-20.00,0`)
	) {
		return false;
	}

	const sites: HandoverSiteInput[] = [
		{
			id: 'site_12345678',
			site_code: 'S1',
			name: 'Block 10',
			site_key: '238823#02-01',
			location: point,
			address: 'Block 10',
			unit_number: '#02-01',
			client_name: null,
			house_type: null,
			floor_area_sqm: null
		}
	];
	const jobInput: HandoverJobInput = {
		id: 'job_1',
		site_id: 'site_12345678',
		external_ref: 'REF-1',
		title: 'Fix, "pipe"',
		nature: null,
		scheduled_for: '2026-06-01',
		description: 'Inspect',
		assignee_user_id: null,
		dispatched_at: null,
		status: 'pending',
		completed_at: null,
		amount_charged: null,
		summary: null,
		location: point,
		location_address: 'Block 10'
	};
	const ownPhoto: HandoverPhotoInput = {
		id: 'p_own',
		job_assignment_id: { id: 'job_1' },
		photo: { id: 'f1', name: 'a.jpg', mime: 'image/jpeg' },
		sha256: 'abc',
		flags: ['low_quality'],
		matched_evidence_ids: null
	};
	const foreignPhoto: HandoverPhotoInput = {
		id: 'p_other',
		job_assignment_id: { id: 'job_other' },
		photo: { id: 'f2', name: 'b.jpg', mime: 'image/jpeg' },
		sha256: 'def',
		flags: [],
		matched_evidence_ids: null
	};
	const photos = includeForeignPhoto
		? [photoRow(ownPhoto), photoRow(foreignPhoto)]
		: [photoRow(ownPhoto)];
	const files = buildHandoverFiles(sites, [jobRow(jobInput)], photos);
	if (files.length !== 3) return false;
	const jsonFile = files[0];
	const photoCsv = files[2];
	if (jsonFile === undefined || photoCsv === undefined) return false;
	return (
		jsonFile.content.includes('p_own') &&
		!jsonFile.content.includes('p_other') &&
		!photoCsv.content.includes('p_other')
	);
}
