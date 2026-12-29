/**
 * Pure spatial-zone batch filtering and validation against declared `projects.zones[].code` lists.
 */

export type ZonedChangeEntry<P extends string = string> = {
	readonly row: number;
	readonly project_id: P;
	readonly zone: string;
};

export type ProjectZoneList = {
	readonly id: string;
	readonly zones?: readonly { readonly code: string }[] | null;
};

/** Extracts non-blank `zone` entries along with deduplicated parent project IDs from a write batch. */
export function collectZonedEntries<P extends string>(
	changes: readonly {
		readonly after: { readonly project_id: P; readonly zone?: string | null };
	}[]
): {
	readonly entries: readonly ZonedChangeEntry<P>[];
	readonly projectIds: readonly P[];
} {
	const entries: ZonedChangeEntry<P>[] = [];
	const seen = new Set<P>();
	const projectIds: P[] = [];
	for (let row = 0; row < changes.length; row++) {
		const after = changes[row]?.after;
		if (after === undefined || after.zone == null || after.zone.trim() === '') continue;
		entries.push({ row, project_id: after.project_id, zone: after.zone });
		if (!seen.has(after.project_id)) {
			seen.add(after.project_id);
			projectIds.push(after.project_id);
		}
	}
	return { entries, projectIds };
}

/**
 * Returns the first entry whose `zone` is absent from its parent project's declared `zones[].code`
 * list, or `null` when every entry is valid (projects with empty/null `zones` allow any zone).
 */
export function findInvalidZone(
	entries: readonly ZonedChangeEntry[],
	projects: readonly ProjectZoneList[]
): { readonly row: number; readonly zone: string } | null {
	const allowedByProject = new Map<string, ReadonlySet<string>>();
	for (const p of projects) {
		if (p.zones != null && p.zones.length > 0) {
			allowedByProject.set(p.id, new Set(p.zones.map((z) => z.code)));
		}
	}
	for (const entry of entries) {
		const allowed = allowedByProject.get(entry.project_id);
		if (allowed !== undefined && !allowed.has(entry.zone)) {
			return { row: entry.row, zone: entry.zone };
		}
	}
	return null;
}
