import { automation, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { Refusal } from '../lib/foundation.js';
import { idOf, idsOf, queryRows } from '../lib/reads.js';

/** Policies that see every company; `hr_controller` sees the non-confidential ones, `entity_hr_controller` those assigned to them. */
const EVERY_COMPANY = ['hr_manager', 'senior_management'];

/**
 * Reminds every active user linked to an employee profile who has not confirmed their details this calendar year
 * (`employee_profile.particulars_confirmed_on`) to check and confirm them in Employee Self-Service. Runs on 1 January
 * and every Monday in each company's zone, so a person hears weekly until they confirm, then not until the next
 * 1 January; a person who starts it by hand reaches only the companies they hold. Once per day per profile.
 */
export default automation({
	description:
		'Remind active HRMS users who have not confirmed their personal details this year to check and confirm them: on 1 January and every Monday everyone, or by hand the companies the starter holds.',
	on: [
		{ cron: '0 9 1 1 *', zone: { model: 'entity', field: 'time_zone' } },
		{ cron: '0 9 * * 1', zone: { model: 'entity', field: 'time_zone' } }
	],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const year = ctx.today.slice(0, 4);
		const { trigger } = ctx;
		const targetZone =
			trigger.kind === 'system' && trigger.cause === 'cron' ? trigger.zone : undefined;
		// who started it by hand: their companies, or every one. The run's own policies see them all
		let scope: readonly string[] | undefined;
		if (trigger.kind === 'person') {
			const { actor } = trigger;
			if (actor.kind !== 'member')
				return yield* Effect.fail(
					new Refusal({ message: 'Only a member starts the particulars review by hand.' })
				);
			if (!actor.admin) {
				const held = yield* queryRows(ctx.query, {
					sys_team: {
						where: { id: { in: [...actor.teams] } },
						fields: ['policies'],
						limit: 1000
					},
					entity_hr_controller: {
						where: { user_id: { eq: actor.id } },
						fields: ['entity_id'],
						limit: 10000
					}
				});
				const policies = new Set(
					held.sys_team.flatMap((row) =>
						Array.isArray(row.policies) ? row.policies.map(String) : []
					)
				);
				if (!EVERY_COMPANY.some((name) => policies.has(name))) {
					const { entity } = yield* queryRows(ctx.query, {
						entity: {
							where: {
								confidential: { eq: false },
								...(policies.has('hr_controller')
									? {}
									: {
											id: {
												in: idsOf(
													'entity',
													held.entity_hr_controller.map((row) => row.entity_id)
												)
											}
										})
							},
							fields: ['id'],
							limit: 10000
						}
					});
					scope = entity.map((row) => String(row.id));
				}
			}
		}
		// a stint in force from today on, in a company of the cron's zone (its own, else the workspace's) and the scope
		const zoned =
			targetZone === undefined
				? {}
				: {
						entity_id: {
							is: {
								or: [
									{ time_zone: { eq: targetZone } },
									...(targetZone === ctx.tz ? [{ time_zone: { is_null: true } }] : [])
								]
							}
						}
					};
		const stint = {
			effective_range: { overlaps: { from: ctx.today, to: null } },
			...zoned,
			...(scope === undefined ? {} : { entity_id: { in: idsOf('entity', scope) } })
		};
		// someone with no stint belongs to no company: only an unscoped start, or the workspace's own zone, reaches them
		const stintless = scope === undefined && (targetZone === undefined || targetZone === ctx.tz);
		yield* ctx.query(
			{
				employee_profile: {
					where: {
						user_id: { is_null: false },
						and: [
							{
								or: [
									{ employment: { some: stint } },
									...(stintless ? [{ employment: { none: {} } }] : [])
								]
							},
							{
								or: [
									{ particulars_confirmed_on: { is_null: true } },
									{ particulars_confirmed_on: { lt: PlainDate.unsafe(`${year}-01-01`) } }
								]
							}
						]
					},
					fields: ['id', 'user_id'],
					limit: 1000
				}
			},
			function* (rows) {
				const notices = rows.flatMap((row) =>
					row.user_id === null
						? []
						: [
								{
									title: `Confirm your personal details for ${year}`,
									description:
										'Check your particulars, bank account, documents and family in Employee Self-Service. Tax relief depends on your family: whether your spouse works, and your children. Correct what is wrong, tell HR what has changed in your family, then press Confirm my details.',
									to: [{ user: idOf('sys_user', row.user_id) }],
									link: { path: '/app/hr_employee/self_service', label: 'Check my details' },
									once: `annual-particulars:${ctx.today}:${row.id}`
								}
							]
				);
				if (notices.length > 0) yield* ctx.notify(notices);
			}
		);
	}
});
