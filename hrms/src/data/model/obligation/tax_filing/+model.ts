import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { companyOn } from '../../entity/service/company.js';
import { jsonObject } from '../../../../service/foundation/+service.js';
import { yearOf } from '../service/annual.js';

// The archive is immutable from creation. The only subsequent write adds a receipt once.
export default model('tax_filing', {
	description: 'models.tax_filing.description',
	record_label: "record.year + ' · ' + string(record.version)",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		partner_id: { kind: 'ref', to: 'entity', optional: true },
		obligation_id: { kind: 'ref', to: 'obligation', on_delete: 'restrict' },
		year: { kind: 'text' },
		version: { kind: 'int', min: 1 },
		fingerprint: { kind: 'text' },
		archive: { kind: 'file', accept: ['application/zip'], max: '100MiB' },
		receipt: { kind: 'file', accept: ['application/pdf', 'image/*'], max: '20MiB', optional: true },
		reference: { kind: 'text', optional: true },
		filed_on: { kind: 'date', optional: true }
	},
	constraints: {
		one_version: { unique: ['entity_id', 'year', 'version'] },
		filed: { locked: { filed_on: { is_null: false } } }
	},
	queries: { default: { fields: 'all' } },
	create: {
		fields: [
			'entity_id',
			'partner_id',
			'obligation_id',
			'year',
			'version',
			'fingerprint',
			'archive'
		],
		transform: function* (changes, ctx) {
			const sets = changes.map((c) => c.set);
			const entities = [
				...new Set(
					sets.flatMap((r) => (r.partner_id ? [r.entity_id, r.partner_id] : [r.entity_id]))
				)
			];
			const { obligation, entity, entity_change, tax_filing } = yield* Effect.all(
				{
					obligation: ctx.query.obligation({
						name: 'row',
						where: { id: { in: sets.map((s) => s.obligation_id) } },
						limit: 10000
					}),
					entity: ctx.query.entity({
						name: 'row',
						where: { id: { in: entities } },
						limit: 10000
					}),
					entity_change: ctx.query.entity_change({
						name: 'row',
						where: { entity_id: { in: entities } },
						limit: 10000
					}),
					tax_filing: ctx.query.tax_filing({
						name: 'default',
						where: { entity_id: { in: entities } },
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			);
			if (entity_change.next || tax_filing.next)
				return yield* ctx.refuse('errors.tax_scope', { row: 0 });
			for (const [row, r] of sets.entries()) {
				const task = obligation.rows.find((o) => o.id === r.obligation_id);
				const owner = entity.rows.find((o) => o.id === r.entity_id);
				const partner = entity.rows.find((o) => o.id === r.partner_id);
				const peer = (id: string) =>
					jsonObject(
						companyOn(
							entity_change.rows.filter((c) => c.entity_id === id).map((c) => jsonObject(c)),
							r.year + '-12-31'
						).statutory_parameters
					).annual_filing_partner;
				const paired = peer(r.entity_id);
				const last = Math.max(
					0,
					...tax_filing.rows
						.filter((f) => f.year === r.year && f.entity_id === r.entity_id)
						.map((f) => f.version)
				);
				if (
					!owner ||
					!task ||
					task.state === 'WAIVED' ||
					task.entity_id !== owner.id ||
					!/^\d{4}$/.test(r.year) ||
					task.kind !== 'ANNUAL_FILING' ||
					yearOf(task) !== r.year ||
					r.version !== last + 1 ||
					// an archive is made of the year the task stores, and names it
					r.fingerprint !== task.tax_figures?.fingerprint ||
					(paired
						? !partner ||
							owner.confidential ||
							!partner.confidential ||
							partner.settings_code !== owner.settings_code ||
							partner.code !== paired ||
							peer(partner.id) !== owner.code
						: r.partner_id != null)
				)
					return yield* ctx.refuse('errors.tax_scope', { row });
			}
			return sets;
		}
	},
	update: {
		fields: ['receipt', 'reference', 'filed_on'],
		transform: function* (changes, ctx) {
			const tax_filing = yield* ctx.query.tax_filing({
				name: 'default',
				where: { entity_id: { in: changes.map((c) => c.before.entity_id) } },
				limit: 10000
			});
			const i = changes.findIndex(
				({ after }) =>
					tax_filing.next !== null ||
					tax_filing.rows.some(
						(f) =>
							f.entity_id === after.entity_id && f.year === after.year && f.version > after.version
					) ||
					!after.receipt ||
					!after.reference?.trim() ||
					!after.filed_on ||
					after.filed_on > ctx.today
			);
			if (i >= 0) return yield* ctx.refuse('errors.tax_receipt', { row: i });
			return changes.map((c) => c.set);
		}
	}
});
