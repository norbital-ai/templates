import { automation } from '@norbital-ai/fuselage';
import { addDays, isJsonObject } from '../lib/foundation.js';
import { inForce } from '../lib/dated.js';
import { idOf, queryRows, valueText } from '../lib/reads.js';

const NOTICE_DAYS = 60;
const FIXED_ENGAGEMENTS = new Set(['CONTRACTOR', 'CONSULTANT', 'INTERN', 'APPRENTICE']);

/**
 * Daily scan for fixed-term and contract workers whose contract ends within the next 60 days.
 * Raises a deduplicated `CONTRACT_RENEWAL` obligation (`due_on = contract end date`) and notifies HR once per
 * stint and expiry date. Safe to run again or start manually.
 */
export default automation({
	description:
		'Raise renewal obligations and notify HR when a contract worker or fixed-term contract ends within 60 days.',
	on: [{ cron: '0 9 * * *' }],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const today = ctx.today;
		const horizon = addDays(today, NOTICE_DAYS);
		const { entity, employment, contract_terms, employee_profile } = yield* queryRows(ctx.query, {
			entity: {
				fields: ['id', 'confidential'],
				limit: 10000
			},
			employment: {
				fields: ['id', 'entity_id', 'employee_id', 'employee_number', 'effective_range'],
				limit: 10000
			},
			contract_terms: {
				fields: [
					'id',
					'employment_id',
					'effective_from',
					'engagement',
					'signed_contract_period',
					'clears'
				],
				limit: 10000
			},
			employee_profile: {
				fields: ['id', 'name'],
				limit: 10000
			}
		});
		const confidentialEntityIds = new Set(
			entity.filter((row) => row.confidential === true).map((row) => valueText(row, 'id'))
		);
		const nameByEmployee = new Map(
			employee_profile.map((row) => [valueText(row, 'id'), valueText(row, 'name')])
		);
		const termsByStint = Map.groupBy(contract_terms, (row) => valueText(row, 'employment_id'));
		const obligations: {
			readonly entity_id: ReturnType<typeof idOf<'entity'>>;
			readonly employee_id: ReturnType<typeof idOf<'employee_profile'>>;
			readonly employment_id: ReturnType<typeof idOf<'employment'>>;
			readonly title: string;
			readonly due_on: string;
			readonly occurrence_key: string;
		}[] = [];
		const notices: {
			readonly title: string;
			readonly description: string;
			readonly to: readonly (
				{ readonly policy: 'hr_controller' } | { readonly policy: 'hr_manager' }
			)[];
			readonly link: {
				readonly model: 'employment';
				readonly id: ReturnType<typeof idOf<'employment'>>;
			};
			readonly once: string;
		}[] = [];

		for (const stint of employment) {
			const range = isJsonObject(stint.effective_range) ? stint.effective_range : null;
			const start = typeof range?.from === 'string' ? range.from : null;
			const stintEnd = typeof range?.to === 'string' ? range.to : null;
			if (start === null || start > today) continue;
			if (stintEnd !== null && stintEnd < today) continue;

			const stintId = valueText(stint, 'id');
			const employeeId = valueText(stint, 'employee_id');
			const entityId = valueText(stint, 'entity_id');
			const empNo = valueText(stint, 'employee_number');
			const name = nameByEmployee.get(employeeId) ?? empNo;

			const rows = termsByStint.get(stintId) ?? [];
			const folded = inForce(
				rows.map((row) => ({
					id: valueText(row, 'id'),
					effective_from: valueText(row, 'effective_from'),
					patch: {
						...(row.engagement !== undefined ? { engagement: row.engagement } : {}),
						...(row.signed_contract_period !== undefined
							? { signed_contract_period: row.signed_contract_period }
							: {})
					},
					clears: Array.isArray(row.clears) ? row.clears.map(String) : []
				})),
				today,
				1
			).state;

			const signedPeriod = isJsonObject(folded.signed_contract_period)
				? folded.signed_contract_period
				: null;
			const signedEnd = typeof signedPeriod?.to === 'string' ? signedPeriod.to : null;
			const engagement = typeof folded.engagement === 'string' ? folded.engagement : 'EMPLOYEE';
			const endDate = signedEnd ?? (FIXED_ENGAGEMENTS.has(engagement) ? stintEnd : null);
			if (endDate === null || endDate < today || endDate > horizon) continue;

			const key = `CONTRACT_RENEWAL:${stintId}:${endDate}`;
			const title = `Contract renewal review: ${name} (${empNo}, ends ${endDate})`;
			obligations.push({
				entity_id: idOf('entity', entityId),
				employee_id: idOf('employee_profile', employeeId),
				employment_id: idOf('employment', stintId),
				title,
				due_on: endDate,
				occurrence_key: key
			});
			notices.push({
				title,
				description: `Contract (${engagement}) ends on ${endDate}. Review renewal or offboarding before expiry.`,
				to: confidentialEntityIds.has(entityId)
					? [{ policy: 'hr_manager' }]
					: [{ policy: 'hr_controller' }, { policy: 'hr_manager' }],
				link: { model: 'employment', id: idOf('employment', stintId) },
				once: key
			});
		}

		if (obligations.length > 0) {
			yield* ctx.act({
				'obligation.import': { rows: obligations, on_conflict: 'keep' }
			});
		}
		if (notices.length > 0) {
			yield* ctx.notify(notices);
		}
	}
});
