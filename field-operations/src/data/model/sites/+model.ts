import { model, type Point, type StoredRow, type WriteCtx } from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';
import { normalizeSitePlace } from '../../../service/site_key/+service.js';
const jobs = [
	'external_ref',
	'title',
	'nature',
	'scheduled_for',
	'description',
	'assignee_contact'
] as const;
const contractorSiteJobs = [
	'title',
	'nature',
	'scheduled_for',
	'status',
	'assignee_user_id',
	'description',
	'summary',
	'completed_at'
] as const;
const siteJobs = [...contractorSiteJobs, 'assignee_contact'] as const;
type Place = {
	readonly location?: Point | null;
	readonly address?: string | null;
	readonly unit_number?: string | null;
};
const placed = Effect.fnUntraced(function* (
	writes: readonly { readonly set: Place; readonly before: StoredRow<'sites'> | undefined }[],
	ctx: WriteCtx<'sites'>
) {
	const places = writes.map(({ set, before }) => {
		const location = set.location !== undefined ? set.location : before?.location;
		const moved =
			set.location !== undefined &&
			(set.location?.lat !== before?.location?.lat || set.location?.lng !== before?.location?.lng);
		const rawAddress = set.address !== undefined ? set.address : moved ? null : before?.address;
		const explicitUnit =
			set.unit_number !== undefined ? set.unit_number : (before?.unit_number ?? null);
		const normalized = normalizeSitePlace({
			address: rawAddress,
			unit_number: explicitUnit,
			location
		});
		return { location, ...normalized };
	});
	const unlocated = places.findIndex((place) => place.location == null);
	if (unlocated >= 0)
		return yield* ctx.refuse('errors.site_location_required', {
			field: 'location',
			row: unlocated
		});
	const sites = places.map((place) => ({
		name: place.name,
		address: place.address,
		unit_number: place.unit_number,
		site_key: place.site_key
	}));
	const keys = sites.map((site) => site.site_key);
	if (new Set(keys).size < keys.length) return yield* ctx.refuse('errors.sites_share_address');
	const holders = yield* ctx.query.sites({ name: 'row', where: { site_key: { in: keys } } });
	const holderOf = new Map(holders.rows.map((site) => [site.site_key, site]));
	for (const [row, key] of keys.entries()) {
		const before = writes[row]?.before;
		const holder = holderOf.get(key);
		if (holder !== undefined && holder.id !== before?.id)
			return yield* ctx.refuse(
				before === undefined ? 'errors.site_address_exists' : 'errors.site_address_taken',
				{ field: 'location', row, values: { name: holder.name } }
			);
	}
	return sites;
});
export default model('sites', {
	description: 'models.sites.description',
	icon: 'lucide:map-pin',
	record_label: 'record.name',
	fields: {
		site_code: { kind: 'text', optional: true },
		name: { kind: 'text' },
		site_key: { kind: 'text', hidden: true },
		location: { kind: 'point', optional: true },
		address: { kind: 'text', optional: true },
		unit_number: { kind: 'text', optional: true },
		client_name: { kind: 'text', optional: true },
		house_type: {
			kind: 'enum',
			values: ['hdb_flat', 'condo', 'landed', 'commercial', 'industrial', 'other'],
			optional: true
		},
		floor_area_sqm: { kind: 'decimal', scale: 2, optional: true }
	},
	constraints: { site_code: { unique: ['site_code'] }, site_key: { unique: ['site_key'] } },
	indexes: { search: { text: ['name', 'address', 'unit_number', 'site_code', 'client_name'] } },
	queries: {
		default: {
			fields: 'all',
			job_assignments: { fields: siteJobs }
		},
		row: { fields: 'all' },
		/** What a review reads of the site its photos should show. */
		dwelling: { fields: ['name', 'location', 'house_type'] },
		/** A contractor's view of the sites they work at: the place and the dwelling, never its key or dispatch contact. */
		contractor: {
			fields: { exclude: ['site_key'] },
			job_assignments: { fields: contractorSiteJobs }
		}
	},
	create: {
		fields: { exclude: ['name', 'site_key'] },
		job_assignments: { fields: jobs },
		transform: function* (changes, ctx) {
			const derived = yield* placed(
				changes.map(({ set }) => ({ set, before: undefined })),
				ctx
			);
			return changes.map(({ set }, i) => ({ ...set, ...derived[i] }));
		}
	},
	update: {
		fields: { exclude: ['name', 'site_key'] },
		job_assignments: { fields: jobs },
		transform: function* (changes, ctx) {
			const rewrite = changes.findIndex(
				({ set }) =>
					set.job_assignments !== undefined &&
					Object.keys(set.job_assignments).some((verb) => verb !== 'create' && verb !== 'link')
			);
			if (rewrite >= 0)
				return yield* ctx.refuse('errors.site_files_jobs_only', {
					row: rewrite
				});
			const derived = yield* placed(changes, ctx);
			return changes.map(({ set }, i) => ({ ...set, ...derived[i] }));
		}
	},
	delete: {}
});
