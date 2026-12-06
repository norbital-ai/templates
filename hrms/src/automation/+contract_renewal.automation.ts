import { automation, PlainDate } from '@norbital-ai/fuselage';
import { addDays, isJsonObject } from '../lib/foundation.js';
import { inForce } from '../lib/dated.js';
import { idOf, idsOf, queryRows, valueText } from '../lib/reads.js';
import { termsChange } from '../data/model/employee_profile/service/person.js';

const NOTICE_DAYS = 60;

/**
 * Raises a deduplicated `CONTRACT_RENEWAL` obligation (`due_on = contract end date`) and notifies HR 60 days before
 * an open stint's fixed-term contract ends (at 09:00 in the company's time zone) without a recorded exit or renewal.
 * Safe to run again or start manually.
 */
export default automation({
	description:
		'Raise renewal obligations and notify HR when an open stint has a fixed-term contract ending within 60 days with no exit or renewal recorded.',
	on: [
		{
			model: 'employment',
			at: 'effective_range.to',
			offset: '-60d',
			time: '09:00',
			zone: 'entity_id.time_zone'
		},
		{
			model: 'contract_terms',
			at: 'signed_contract_period.to',
			offset: '-60d',
			time: '09:00',
			zone: 'employment_id.entity_id.time_zone'
		}
	],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const today = ctx.today;
		const horizon = addDays(today, NOTICE_DAYS);
		const trigger = ctx.trigger;
		let targetStintIds: readonly ReturnType<typeof idOf<'employment'>>[] | undefined = undefined;
		if (trigger.kind === 'system' && trigger.cause === 'time') {
			if (trigger.model === 'employment') {
				targetStintIds = [...trigger.records];
			} else {
				const { contract_terms: triggeredTerms } = yield* ctx.query({
					contract_terms: {
						where: { id: { in: [...trigger.records] } },
						fields: ['employment_id'],
						limit: 10000
					}
				});
				targetStintIds = idsOf(
					'employment',
					triggeredTerms.rows.map((row) => row.employment_id)
				);
			}
			if (targetStintIds.length === 0) return;
		}
		const { entity, employment, contract_terms, employee_profile } = yield* queryRows(ctx.query, {
			entity: {
				fields: ['id', 'confidential'],
				limit: 10000
			},
			employment: {
				...(targetStintIds === undefined ? {} : { where: { id: { in: [...targetStintIds] } } }),
				fields: ['id', 'entity_id', 'employee_id', 'employee_number', 'effective_range'],
				limit: 10000
			},
			contract_terms: {
				...(targetStintIds === undefined
					? {}
					: { where: { employment_id: { in: [...targetStintIds] } } }),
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
			readonly due_on: PlainDate;
			readonly occurrence_key: string;
		}[] = [];
		const notices: {
			readonly title: string;
			readonly description: string;
			readonly to: readonly (
				{ readonly policy: 'hr_controller' } | { readonly policy: 'hr_manager' }
			)[];
			readonly link: {
				readonly model: 'employee_profile';
				readonly id: ReturnType<typeof idOf<'employee_profile'>>;
			};
			readonly once: string;
		}[] = [];

		for (const stint of employment) {
			const range = isJsonObject(stint.effective_range) ? stint.effective_range : null;
			const start = typeof range?.from === 'string' ? range.from : null;
			const stintEnd = typeof range?.to === 'string' ? range.to : null;
			// Skip future hires and stints whose exit / last working day is already recorded.
			if (start === null || start > today || stintEnd !== null) continue;

			const stintId = valueText(stint, 'id');
			const employeeId = valueText(stint, 'employee_id');
			const entityId = valueText(stint, 'entity_id');
			const empNo = valueText(stint, 'employee_number');
			const name = nameByEmployee.get(employeeId) ?? empNo;

			const changes = (termsByStint.get(stintId) ?? []).map(termsChange);
			const folded = inForce(changes, today, 1).state;
			const signedPeriod = isJsonObject(folded.signed_contract_period)
				? folded.signed_contract_period
				: null;
			const endDate = typeof signedPeriod?.to === 'string' ? signedPeriod.to : null;
			if (endDate === null || endDate < today || endDate > horizon) continue;

			// Skip if a later contract_terms row already renews the term or clears it to open-ended.
			const nextFolded = inForce(changes, addDays(endDate, 1), 1).state;
			const nextPeriod = isJsonObject(nextFolded.signed_contract_period)
				? nextFolded.signed_contract_period
				: null;
			const nextEnd = typeof nextPeriod?.to === 'string' ? nextPeriod.to : null;
			if (nextEnd === null || nextEnd > endDate) continue;

			const engagement = typeof folded.engagement === 'string' ? folded.engagement : 'EMPLOYEE';
			const key = `CONTRACT_RENEWAL:${stintId}:${endDate}`;
			const title = `Contract renewal review: ${name} (${empNo}, ends ${endDate})`;
			obligations.push({
				entity_id: idOf('entity', entityId),
				employee_id: idOf('employee_profile', employeeId),
				employment_id: idOf('employment', stintId),
				title,
				due_on: PlainDate.unsafe(endDate),
				occurrence_key: key
			});
			notices.push({
				title,
				description: `Signed contract (${engagement}) ends on ${endDate}. Renew on the Contract tab or record the last working day to end the contract.`,
				to: confidentialEntityIds.has(entityId)
					? [{ policy: 'hr_manager' }]
					: [{ policy: 'hr_controller' }, { policy: 'hr_manager' }],
				link: { model: 'employee_profile', id: idOf('employee_profile', employeeId) },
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
