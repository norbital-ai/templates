import { automation, PlainDate } from '@norbital-ai/fuselage';
import { addDays, isJsonObject } from '../lib/foundation.js';
import { inForce } from '../lib/dated.js';
import { idOf, idsOf, objectValue, queryRows, valueText } from '../lib/reads.js';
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
	// a stint whose last day is recorded is never renewed: only the signed contract's end arms a reminder
	on: [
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
		const triggered =
			trigger.kind === 'system' && trigger.cause === 'time'
				? idsOf('contract_terms', trigger.records)
				: undefined;
		if (triggered?.length === 0) return;
		// the stints in force today, each with its person, its company and its terms
		const { employment } = yield* queryRows(ctx.query, {
			employment: {
				where: {
					effective_range: { contains: today },
					...(triggered === undefined ? {} : { terms: { some: { id: { in: triggered } } } })
				},
				fields: ['id', 'employee_number', 'effective_range'],
				limit: 10000,
				entity_id: { fields: ['id', 'confidential'] },
				employee_id: { fields: ['id', 'name'] },
				terms: {
					fields: ['id', 'effective_from', 'engagement', 'signed_contract_period', 'clears']
				}
			}
		});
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
			const person = objectValue(stint.employee_id);
			const company = objectValue(stint.entity_id);
			const employeeId = valueText(person, 'id');
			const entityId = valueText(company, 'id');
			const empNo = valueText(stint, 'employee_number');
			const name = typeof person.name === 'string' ? person.name : empNo;

			const changes = (Array.isArray(stint.terms) ? stint.terms.filter(isJsonObject) : []).map(
				termsChange
			);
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
				to:
					company.confidential === true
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
