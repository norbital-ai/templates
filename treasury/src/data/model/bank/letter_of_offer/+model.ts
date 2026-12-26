import { Effect } from 'effect';
import { model, type Id, type PlainDate, type WriteCtx } from '@norbital-ai/fuselage';
export default model('letter_of_offer', {
	description: 'models.letter_of_offer.description',
	icon: 'lucide:file-signature',
	record_label: 'record.title',
	fields: {
		bank: { kind: 'ref', to: 'bank', inverse: 'letters_of_offer' },
		facility: {
			kind: 'ref',
			to: 'facility',
			inverse: 'letters_of_offer',
			optional: true,
			on_delete: 'set_null'
		},
		title: { kind: 'text' },
		offer_date: { kind: 'date', optional: true },
		next_review_date: { kind: 'date', optional: true },
		document: {
			kind: 'file',
			accept: ['application/pdf'],
			max: '5MiB',
			optional: true
		},
		notes: { kind: 'text', optional: true }
	},
	queries: {
		default: { fields: 'all', bank: { fields: ['code'] } }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			return {
				sets: changes.map((c) => c.set),
				with: yield* syncReviewDates(
					changes.map((c) => ({
						id: null,
						beforeFacility: null,
						afterFacility: c.after.facility ?? null,
						afterDate: c.after.next_review_date ?? null,
						deleted: false
					})),
					ctx
				)
			};
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			return {
				sets: changes.map((c) => c.set),
				with: yield* syncReviewDates(
					changes.map((c) => ({
						id: c.before.id,
						beforeFacility: c.before.facility ?? null,
						afterFacility: c.after.facility ?? null,
						afterDate: c.after.next_review_date ?? null,
						deleted: false
					})),
					ctx
				)
			};
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			return {
				with: yield* syncReviewDates(
					changes.map((c) => ({
						id: c.before.id,
						beforeFacility: c.before.facility ?? null,
						afterFacility: null,
						afterDate: null,
						deleted: true
					})),
					ctx
				)
			};
		}
	}
});

type LetterDelta = {
	readonly id: Id<'letter_of_offer'> | null;
	readonly beforeFacility: Id<'facility'> | null;
	readonly afterFacility: Id<'facility'> | null;
	readonly afterDate: PlainDate | null;
	readonly deleted: boolean;
};

function* syncReviewDates(deltas: readonly LetterDelta[], ctx: WriteCtx<'letter_of_offer'>) {
	const affected = new Set<Id<'facility'>>();
	for (const d of deltas) {
		if (d.beforeFacility !== null) affected.add(d.beforeFacility);
		if (d.afterFacility !== null) affected.add(d.afterFacility);
	}
	if (affected.size === 0) return {};
	const facilityIds = [...affected];
	const { letter_of_offer, facility } = yield* Effect.all(
		{
			letter_of_offer: ctx.query.letter_of_offer({
				name: 'default',
				where: { facility: { in: facilityIds } },
				omit: ['bank']
			}),
			facility: ctx.query.facility({ name: 'row', where: { id: { in: facilityIds } } })
		},
		{ concurrency: 'unbounded' }
	);
	const touchedIds = new Set(deltas.flatMap((d) => (d.id === null ? [] : [d.id])));
	const latest = new Map<Id<'facility'>, PlainDate | null>(facilityIds.map((id) => [id, null]));
	const consider = (fac: Id<'facility'> | null, date: PlainDate | null) => {
		if (fac === null || date === null) return;
		const cur = latest.get(fac) ?? null;
		if (cur === null || date > cur) latest.set(fac, date);
	};
	for (const row of letter_of_offer.rows) {
		if (touchedIds.has(row.id)) continue;
		consider(row.facility, row.next_review_date);
	}
	for (const d of deltas) {
		if (!d.deleted) consider(d.afterFacility, d.afterDate);
	}
	const update = facility.rows
		.filter((f) => f.review_date !== (latest.get(f.id) ?? null))
		.map((target) => ({ target, set: { review_date: latest.get(target.id) ?? null } }));
	return update.length === 0 ? {} : { facility: { update } };
}
