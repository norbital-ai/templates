import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
export default model('tax_certificate', {
	description: 'models.tax_certificate.description',
	record_label: "record.filing_id.year + ' · ' + string(record.filing_id.version)",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employee_id: { kind: 'ref', to: 'employee_profile' },
		filing_id: { kind: 'ref', to: 'tax_filing', on_delete: 'restrict' },
		certificate: { kind: 'file', accept: ['application/pdf'], max: '20MiB' }
	},
	constraints: { one_copy: { unique: ['filing_id', 'employee_id'] } },
	queries: {
		default: { fields: 'all' },
		personal: { fields: ['certificate'], filing_id: { fields: ['year', 'version'] } }
	},
	create: {
		fields: ['entity_id', 'employee_id', 'filing_id', 'certificate'],
		transform: function* (changes, ctx) {
			const sets = changes.map((c) => c.set);
			const ids = sets.map((r) => r.employee_id);
			const { tax_filing, payroll_run, entity } = yield* Effect.all(
				{
					tax_filing: ctx.query.tax_filing({
						name: 'default',
						where: { id: { in: sets.map((r) => r.filing_id) } },
						limit: 10000
					}),
					entity: ctx.query.entity({
						name: 'self_service',
						where: { id: { in: sets.map((r) => r.entity_id) } },
						limit: 10000
					}),
					payroll_run: ctx.query.payroll_run({
						name: 'paid',
						where: {
							entity_id: { in: sets.map((r) => r.entity_id) },
							state: { eq: 'CLOSED' },
							payslips: { some: { employee_id: { in: ids } } }
						},
						limit: 10000
					})
				},
				{ concurrency: 'unbounded' }
			);
			const all = yield* ctx.query.tax_filing({
				name: 'default',
				where: { entity_id: { in: tax_filing.rows.map((f) => f.entity_id) } },
				limit: 10000
			});
			for (const [row, r] of sets.entries()) {
				const period = entity.rows.find((e) => e.id === r.entity_id)?.settings_code === 'SG';
				const f = tax_filing.rows.find((f) => f.id === r.filing_id);
				if (
					!f ||
					(f.entity_id !== r.entity_id && f.partner_id !== r.entity_id) ||
					f.$approval != null ||
					all.next !== null ||
					all.rows.some(
						(a) => a.entity_id === f.entity_id && a.year === f.year && a.version > f.version
					) ||
					!payroll_run.rows.some(
						(run) =>
							run.$approval == null &&
							run.entity_id === r.entity_id &&
							(period ? run.period : run.pay_date).startsWith(f.year + '-') &&
							run.payslips.some((s) => s.employee_id === r.employee_id)
					)
				)
					return yield* ctx.refuse('errors.tax_scope', { row });
			}
			return sets;
		}
	}
});
