import { automation } from '@norbital-ai/fuselage';
import { idsOf, queryRows } from '../service/reads/io.js';
import { applyRegisteredEffects } from '../data/model/jurisdiction/service/registrations.js';

/**
 * The law's registered effects of records a person without payroll authority may write (a leave or claim entry an
 * employee asks for, a profile the invitation automation makes). It listens to their saves and runs under
 * `payroll_execution`: their writer cannot read the law. An entry still waiting for approval raises nothing; its
 * approval is the write that starts this. The effects find what they already raised, so running it again changes
 * nothing.
 */
export default automation({
	description: 'automations.registered_effects.description',
	on: [
		{ model: 'leave_catalog_entry', verbs: ['create', 'update'] },
		{ model: 'claim_catalog_entry', verbs: ['create', 'update'] },
		{ model: 'employee_profile', verbs: ['create'] },
		{ model: 'employee_profile', verbs: ['update'], changed: ['name', 'address'] }
	],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const trigger = ctx.trigger;
		if (trigger.kind !== 'system' || trigger.cause !== 'write') return;
		const written = (model: string) =>
			trigger.changes.flatMap((change) => (change.model === model ? [change.id] : []));
		const read = yield* queryRows({
			leave_catalog_entry: ctx.query.leave_catalog_entry({
				name: 'row',
				where: { id: { in: idsOf('leave_catalog_entry', written('leave_catalog_entry')) } },
				limit: 10000
			}),
			claim_catalog_entry: ctx.query.claim_catalog_entry({
				name: 'row',
				where: { id: { in: idsOf('claim_catalog_entry', written('claim_catalog_entry')) } },
				limit: 10000
			}),
			employee_profile: ctx.query.employee_profile({
				name: 'row',
				where: { id: { in: idsOf('employee_profile', written('employee_profile')) } },
				limit: 10000
			})
		});
		const created = new Set<string>(
			trigger.changes.flatMap(({ verb, id }) => (verb === 'create' ? [id] : []))
		);
		for (const collection of [
			'leave_catalog_entry',
			'claim_catalog_entry',
			'employee_profile'
		] as const)
			for (const operation of ['create', 'update'] as const) {
				const decided = read[collection].filter(
					(row) => row.$approval == null && created.has(row.id) === (operation === 'create')
				);
				if (decided.length > 0)
					yield* applyRegisteredEffects(
						ctx,
						operation,
						collection,
						decided.map((after) => ({ after }))
					);
			}
	}
});
