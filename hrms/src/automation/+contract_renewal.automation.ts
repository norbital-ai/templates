import { automation, msg, PlainDate, type Notice } from '@norbital-ai/fuselage';
import { addDays, jsonObject, type JsonObject } from '../lib/foundation.js';
import { inForce } from '../lib/dated.js';
import { objectValue } from '../lib/reads.js';
import { termsChange } from '../data/model/employee_profile/service/person.js';

const NOTICE_DAYS = 60;

/**
 * Raises a deduplicated `CONTRACT_RENEWAL` obligation (`due_on = contract end date`) and notifies HR 60 days before
 * an open stint's fixed-term contract ends (at 09:00 in the company's time zone) without a recorded exit or renewal.
 * Safe to run again or start manually.
 */
export default automation({
	description: 'automations.contract_renewal.description',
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
		const { trigger } = ctx;
		// the stints in force today, each with its person, its company and its terms
		const { employment } = yield* ctx.query({
			employment: {
				where: {
					effective_range: { contains: today },
					...(trigger.kind === 'system' && trigger.cause === 'time'
						? { terms: { some: { id: { in: trigger.records } } } }
						: {})
				},
				fields: ['employee_number', 'effective_range'],
				entity_id: { fields: ['confidential'] },
				employee_id: { fields: ['name'] },
				terms: { fields: ['effective_from', 'engagement', 'signed_contract_period', 'clears'] }
			}
		});
		const obligations = [];
		const notices: Notice[] = [];

		for (const stint of employment.rows) {
			const { entity_id: company, employee_id: person, employee_number: empNo } = stint;
			// Skip stints whose exit / last working day is already recorded.
			if (stint.effective_range.to !== null || company === null || person === null) continue;

			const changes = stint.terms.map((row) => termsChange(jsonObject(row)));
			const termsOn = (day: string) => inForce(changes, day, 1).state;
			const signedTo = (terms: JsonObject) => {
				const { to } = objectValue(terms.signed_contract_period);
				return typeof to === 'string' ? to : null;
			};
			const terms = termsOn(today);
			const endDate = signedTo(terms);
			if (endDate === null || endDate < today || endDate > horizon) continue;

			// Skip if a later contract_terms row already renews the term or clears it to open-ended.
			const nextEnd = signedTo(termsOn(addDays(endDate, 1)));
			if (nextEnd === null || nextEnd > endDate) continue;

			const engagement = typeof terms.engagement === 'string' ? terms.engagement : 'EMPLOYEE';
			const key = `CONTRACT_RENEWAL:${stint.id}:${endDate}`;
			const title = `Contract renewal review: ${person.name} (${empNo}, ends ${endDate})`;
			obligations.push({
				entity_id: company.id,
				employee_id: person.id,
				employment_id: stint.id,
				kind: 'CONTRACT_RENEWAL' as const,
				title,
				due_on: PlainDate.unsafe(endDate),
				occurrence_key: key
			});
			notices.push({
				title: msg('notifications.contract_renewal.title', { name: person.name, empNo, endDate }),
				description: msg('notifications.contract_renewal.description', { engagement, endDate }),
				to: company.confidential
					? [{ policy: 'hr_manager' }]
					: [{ policy: 'hr_controller' }, { policy: 'hr_manager' }],
				link: { model: 'employee_profile', id: person.id },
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
