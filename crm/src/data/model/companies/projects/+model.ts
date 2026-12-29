import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import type {
	Actor,
	CreateInput,
	Id,
	StoredTree,
	UpdateInput,
	WriteCtx
} from '@norbital-ai/fuselage';
import {
	DECISIONS_FIELD,
	manualFields,
	markManual,
	SOW_FIELDS
} from '../../../../service/extracted/+service.js';

type Edit = Pick<
	CreateInput<'projects'> | UpdateInput<'projects'>,
	| 'overview'
	| 'definitions'
	| 'implementation_scope'
	| 'data_migration'
	| 'milestones'
	| 'uat_tests'
	| 'fees'
	| 'decisions'
>;

const marked = (input: Edit, before: StoredTree<'projects', 'update'> | undefined, actor: Actor) =>
	actor.kind !== 'member'
		? {}
		: {
				...(input.overview !== undefined && {
					manual_fields: manualFields(
						[{ field: 'overview', next: input.overview, before: before?.overview }],
						before?.manual_fields
					)
				}),
				...(input.definitions !== undefined && {
					definitions: markManual(input.definitions, before?.definitions)
				}),
				...(input.implementation_scope !== undefined && {
					implementation_scope: markManual(input.implementation_scope, before?.implementation_scope)
				}),
				...(input.data_migration !== undefined && {
					data_migration: markManual(input.data_migration, before?.data_migration)
				}),
				...(input.milestones !== undefined && {
					milestones: markManual(input.milestones, before?.milestones)
				}),
				...(input.uat_tests !== undefined && {
					uat_tests: markManual(input.uat_tests, before?.uat_tests)
				}),
				...(input.fees !== undefined && { fees: markManual(input.fees, before?.fees) }),
				...(input.decisions !== undefined && {
					decisions: markManual(input.decisions, before?.decisions)
				})
			};

type ContactCheck = {
	readonly row: number;
	readonly field: 'signatory' | 'lead_contact_id';
	readonly contact: Id<'contacts'>;
	readonly customer: Id<'companies'>;
};

const contactsBelong = Effect.fnUntraced(function* (
	checks: readonly ContactCheck[],
	ctx: WriteCtx<'projects'>
) {
	if (checks.length === 0) return;
	const { rows } = yield* ctx.query.contacts({
		name: 'card',
		where: { id: { in: [...new Set(checks.map((c) => c.contact))] } }
	});
	const companyByContact = new Map(rows.map((row) => [row.id, row.company_id]));
	for (const check of checks) {
		if (companyByContact.get(check.contact) !== check.customer)
			return yield* ctx.refuse(
				check.field === 'signatory'
					? 'errors.signer_not_job_customer'
					: 'errors.lead_contact_not_job_customer',
				{ field: check.field, row: check.row }
			);
	}
});

/**
 * A delivery engagement for a customer: its PIC (`lead_contact_id`), signer (`signatory`), and
 * the structured scope of work and decisions extracted from filed activities and documents.
 */
export default model('projects', {
	description: 'models.projects.description',
	icon: 'lucide:folder-kanban',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text' },
		summary: { kind: 'text', optional: true },
		capture_rules: { kind: 'text', format: 'markdown', optional: true, max: 8000 },
		overview: { kind: 'text', format: 'markdown', optional: true },
		...SOW_FIELDS,
		decisions: DECISIONS_FIELD,
		manual_fields: { kind: 'enum', values: ['overview'], many: true, optional: true, hidden: true },
		generation_error: { kind: 'text', optional: true },
		status: {
			kind: 'enum',
			values: ['discovery', 'in_delivery', 'uat', 'complete', 'on_hold'],
			optional: true
		},
		target_on: { kind: 'date', optional: true },
		company_id: { kind: 'ref', to: 'companies', inverse: 'projects' },
		lead_contact_id: { kind: 'ref', to: 'contacts', inverse: 'led_projects', optional: true },
		signatory: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'signs_projects',
			optional: true,
			on_delete: 'set_null'
		}
	},
	indexes: { find: { text: ['name', 'company_id'] } },
	queries: {
		default: {
			fields: 'all',
			company_id: { fields: ['name', 'uen'] },
			lead_contact_id: { fields: ['full_name'] },
			signatory: { fields: ['full_name'] }
		},
		// a job as messages and appointments are filed to it: without its scope of work
		card: { fields: ['name', 'company_id', 'capture_rules', 'status'] },
		// the scope of work an extraction starts from: an edit elsewhere on the job never undoes a run
		scope: {
			fields: [
				'name',
				'overview',
				'definitions',
				'implementation_scope',
				'data_migration',
				'milestones',
				'uat_tests',
				'fees',
				'decisions',
				'manual_fields'
			]
		}
	},
	create: {
		fields: { exclude: ['manual_fields', 'generation_error'] },
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			yield* contactsBelong(
				rows.flatMap((input, row) => [
					...(input.signatory == null
						? []
						: [
								{
									row,
									field: 'signatory' as const,
									contact: input.signatory,
									customer: input.company_id
								}
							]),
					...(input.lead_contact_id == null
						? []
						: [
								{
									row,
									field: 'lead_contact_id' as const,
									contact: input.lead_contact_id,
									customer: input.company_id
								}
							])
				]),
				ctx
			);
			return rows.map((input) => ({ ...input, ...marked(input, undefined, ctx.actor) }));
		},
		effect: function* (changes, ctx) {
			yield* ctx.schedule('refresh_job_capture_rules', {
				ids: changes.map(({ after }) => after.id)
			});
		}
	},
	update: {
		fields: { exclude: ['company_id'] },
		transform: function* (changes, ctx) {
			yield* contactsBelong(
				changes.flatMap(({ set, after }, row) => [
					...(set.signatory == null
						? []
						: [
								{
									row,
									field: 'signatory' as const,
									contact: set.signatory,
									customer: after.company_id
								}
							]),
					...(set.lead_contact_id == null
						? []
						: [
								{
									row,
									field: 'lead_contact_id' as const,
									contact: set.lead_contact_id,
									customer: after.company_id
								}
							])
				]),
				ctx
			);
			return changes.map(({ before, set }) => ({ ...set, ...marked(set, before, ctx.actor) }));
		},
		effect: function* (changes, ctx) {
			const ids = changes.flatMap((change) =>
				change.changed('capture_rules') ? [change.after.id] : []
			);
			if (ids.length > 0) yield* ctx.schedule('refresh_job_capture_rules', { ids });
		}
	}
});
