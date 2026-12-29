// Pure zero-runtime-dep work order spreadsheet extraction, validation, deduplication, and import planning service.
import type { Id, IngestSheet, PlainDate } from '@norbital-ai/fuselage';
import { normalizeSitePlace } from '../site_key/+service.ts';

export type WorkOrder = {
	readonly site: string;
	readonly postal_code?: string;
	readonly unit_number?: string;
	readonly latitude?: number;
	readonly longitude?: number;
	readonly scheduled_for: string;
	readonly title: string;
	readonly nature?: string;
	readonly description?: string;
	readonly assignee_contact?: string;
	readonly external_ref?: string;
};

export const sheetRecords = (sheet: Pick<IngestSheet, 'columns' | 'rows'>) => {
	const names = sheet.columns.map((name) => name.trim().toLowerCase());
	return sheet.rows.flatMap((cells) => {
		const record = Object.fromEntries(
			names.flatMap((name, column) => {
				const value = cells[column] == null ? '' : String(cells[column]).trim();
				return name === '' || value === '' ? [] : [[name, value]];
			})
		);
		return Object.keys(record).length === 0 ? [] : [record];
	});
};

/** The calendar day an xlsx stores as its day serial (days since 1899-12-30). */
export const serialDay = (serial: string): string => {
	const days = Number.parseInt(serial, 10);
	const ms = Date.UTC(1899, 11, 30) + days * 86_400_000;
	return new Date(ms).toISOString().slice(0, 10);
};

export function validPoint(row: {
	readonly latitude?: number | undefined;
	readonly longitude?: number | undefined;
}): { readonly lat: number; readonly lng: number } | null {
	const { latitude, longitude } = row;
	return latitude != null &&
		longitude != null &&
		Number.isFinite(latitude) &&
		Number.isFinite(longitude) &&
		latitude >= -90 &&
		latitude <= 90 &&
		longitude >= -180 &&
		longitude <= 180
		? { lat: latitude, lng: longitude }
		: null;
}

export const sameWork = (siteId: string, dayValue: string, title: string) =>
	`${siteId}|${dayValue}|${title.trim().replace(/\s+/g, ' ').toLowerCase()}`;

export const placeOfWorkOrder = (row: WorkOrder) =>
	normalizeSitePlace({
		address: row.site,
		unit_number: row.unit_number,
		postal_code: row.postal_code
	});

export type WorkOrderProblem =
	| {
			readonly kind: 'title_empty';
			readonly row: number;
			readonly values: {
				readonly row: number;
				readonly title: string;
				readonly site: string;
				readonly date: string;
			};
	  }
	| {
			readonly kind: 'site_unaddressed';
			readonly row: number;
			readonly values: {
				readonly row: number;
				readonly title: string;
				readonly site: string;
				readonly date: string;
			};
	  }
	| {
			readonly kind: 'ref_repeated';
			readonly row: number;
			readonly values: {
				readonly row: number;
				readonly title: string;
				readonly site: string;
				readonly date: string;
				readonly ref: string;
			};
	  };

export function validateWorkOrders(rows: readonly WorkOrder[]): {
	readonly firstProblem: WorkOrderProblem | null;
	readonly refs: readonly string[];
	readonly keys: readonly string[];
	readonly codes: readonly string[];
	readonly days: readonly string[];
} {
	const problems: WorkOrderProblem[] = [];
	const refs = new Set<string>();
	const keys = new Set<string>();
	const codes = new Set<string>();
	const days = new Set<string>();
	for (const [index, row] of rows.entries()) {
		const values = {
			row: index + 1,
			title: row.title?.trim() ?? '',
			site: row.site.trim(),
			date: String(row.scheduled_for)
		};
		const place = placeOfWorkOrder(row);
		if (values.title === '') problems.push({ kind: 'title_empty', row: index, values });
		if (place.address === null || place.site_key === '')
			problems.push({ kind: 'site_unaddressed', row: index, values });
		else keys.add(place.site_key);
		if (values.site !== '') codes.add(values.site);
		days.add(row.scheduled_for);
		const ref = row.external_ref?.trim() ?? '';
		if (ref !== '') {
			if (refs.has(ref))
				problems.push({ kind: 'ref_repeated', row: index, values: { ...values, ref } });
			refs.add(ref);
		}
	}
	const [firstProblem = null] = problems.toSorted((a, b) => a.row - b.row);
	return {
		firstProblem,
		refs: [...refs],
		keys: [...keys],
		codes: [...codes],
		days: [...days]
	};
}

export type PlannedJob = {
	readonly title: string;
	readonly nature: string | null;
	readonly scheduled_for: string;
	readonly description: string;
	readonly assignee_contact?: string;
	readonly external_ref?: string;
};

export type PlannedNewSite = {
	readonly site_key: string;
	readonly address: string;
	readonly unit_number: string | null;
	readonly location: { readonly lat: number; readonly lng: number };
	readonly job_assignments: readonly PlannedJob[];
};

export type UnlocatedWorkOrder = {
	readonly row: number;
	readonly title: string;
	readonly site: string;
	readonly scheduled_for: string;
};

export type WorkOrderImportPlan<S extends string = Id<'sites'>> = {
	readonly newSites: readonly PlannedNewSite[];
	readonly onSites: readonly (PlannedJob & { readonly site_id: S })[];
	readonly unlocated: readonly UnlocatedWorkOrder[];
	readonly created: number;
	readonly sites: number;
	readonly skipped: number;
};

export function planWorkOrderImport<S extends string = Id<'sites'>>(
	rows: readonly WorkOrder[],
	existingSites: readonly {
		readonly id: S;
		readonly site_code: string | null;
		readonly site_key: string;
	}[],
	existingJobs: readonly {
		readonly site_id: S;
		readonly scheduled_for: string | PlainDate;
		readonly title: string;
		readonly external_ref: string | null;
	}[]
): WorkOrderImportPlan<S> {
	const byCode = new Map(
		existingSites.flatMap((s) => (s.site_code == null ? [] : [[s.site_code, s.id] as const]))
	);
	const byKey = new Map(existingSites.map((s) => [s.site_key, s.id] as const));
	const freshPoints = new Map<string, { readonly lat: number; readonly lng: number }>();
	for (const row of rows) {
		const { site_key } = placeOfWorkOrder(row);
		if (!freshPoints.has(site_key)) {
			const point = validPoint(row);
			if (point !== null) freshPoints.set(site_key, point);
		}
	}
	const filed = new Set<string>([
		...existingJobs.flatMap((job) => (job.external_ref == null ? [] : [job.external_ref])),
		...existingJobs.map((job) =>
			sameWork(String(job.site_id), String(job.scheduled_for), job.title)
		)
	]);
	const toJob = (row: WorkOrder): PlannedJob => {
		const contact = row.assignee_contact?.trim() ?? '';
		const ref = row.external_ref?.trim() ?? '';
		return {
			title: row.title?.trim() ?? '',
			nature: (row.nature?.trim() ?? '') || null,
			scheduled_for: row.scheduled_for,
			description: row.description?.trim() ?? '',
			...(contact === '' ? {} : { assignee_contact: contact }),
			...(ref === '' ? {} : { external_ref: ref })
		};
	};
	const onSites: (PlannedJob & { readonly site_id: S })[] = [];
	const fresh = new Map<
		string,
		{
			readonly site_key: string;
			readonly address: string;
			readonly unit_number: string | null;
			readonly location: { readonly lat: number; readonly lng: number };
			readonly jobs: PlannedJob[];
		}
	>();
	const unlocated: UnlocatedWorkOrder[] = [];
	let skipped = 0;

	for (const [index, row] of rows.entries()) {
		const place = placeOfWorkOrder(row);
		const siteId = byCode.get(row.site?.trim() ?? '') ?? byKey.get(place.site_key);
		const identity =
			(row.external_ref?.trim() ?? '') ||
			sameWork(siteId ?? `new:${place.site_key}`, row.scheduled_for, row.title);
		if (filed.has(identity)) {
			skipped += 1;
			continue;
		}
		if (siteId !== undefined) {
			filed.add(identity);
			onSites.push({ ...toJob(row), site_id: siteId });
			continue;
		}
		const point = fresh.get(place.site_key)?.location ?? freshPoints.get(place.site_key) ?? null;
		if (point === null) {
			unlocated.push({
				row: index + 1,
				title: row.title?.trim() ?? '',
				site: row.site.trim(),
				scheduled_for: String(row.scheduled_for)
			});
			continue;
		}
		filed.add(identity);
		const site = fresh.get(place.site_key) ?? {
			site_key: place.site_key,
			address: place.address ?? row.site.trim(),
			unit_number: place.unit_number,
			location: point,
			jobs: []
		};
		site.jobs.push(toJob(row));
		fresh.set(place.site_key, site);
	}

	const newSites: PlannedNewSite[] = [...fresh.values()].map((site) => ({
		site_key: site.site_key,
		address: site.address,
		unit_number: site.unit_number,
		location: site.location,
		job_assignments: site.jobs
	}));
	const created =
		onSites.length + newSites.reduce((count, site) => count + site.job_assignments.length, 0);
	return { newSites, onSites, unlocated, created, sites: newSites.length, skipped };
}
