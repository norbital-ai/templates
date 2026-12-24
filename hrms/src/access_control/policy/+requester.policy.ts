import { policy } from '@norbital-ai/fuselage';
import { OWN, OWN_EMPLOYEE, OWN_EMPLOYMENT, ownsEmployments, requestReview } from './grants.js';
const claimColumns = [
	'entity_id',
	'employment_id',
	'catalog_code',
	'quantity',
	'incurred_on',
	'evidence_file'
] as const;
const claimUpdateColumns = ['quantity', 'incurred_on', 'evidence_file'] as const;
const leaveColumns = ['entity_id', 'employment_id', 'catalog_code', 'evidence_file'] as const;
const leaveUpdateColumns = ['catalog_code', 'evidence_file'] as const;
export default policy({
	description:
		'Optional leave and claim requests for the linked employee. No team receives this by default.',
	// the leave form asks the server what a request takes; the call checks its caller against the person
	capabilities: { automations: ['leave_days'] },
	grants: {
		// Ref fields require a readable target. Do not expose payroll terms through the link.
		entity: { outputs: { self_service: { where: { employment: { some: OWN_EMPLOYMENT } } } } },
		employment: { outputs: { kiosk: { where: OWN_EMPLOYMENT } } },
		// The after-approval carry check reads only this person's leave and claim postings.
		ledger_entry: {
			outputs: {
				default: {
					where: {
						account: { in: ['leave', 'claim'] },
						balance_id: { is: { employee_id: { is: OWN_EMPLOYEE } } }
					}
				}
			}
		},
		claim_catalog_entry: {
			outputs: { default: { where: OWN } },
			create: {
				fields: claimColumns,
				verdict: function* (changes, ctx) {
					const employmentIds = changes.map((c) => c.after.employment_id);
					if (!(yield* ownsEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.employee_own_claim_submit');
					return yield* requestReview(ctx, employmentIds);
				}
			},
			update: {
				fields: claimUpdateColumns,
				verdict: function* (changes, ctx) {
					const employmentIds = changes.map((c) => c.before.employment_id);
					if (!(yield* ownsEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.employee_own_claim_update');
					return yield* requestReview(ctx, employmentIds);
				}
			}
		},
		leave_catalog_entry: {
			outputs: { default: { where: OWN } },
			create: {
				fields: leaveColumns,
				leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
				verdict: function* (changes, ctx) {
					const employmentIds = changes.map((c) => c.after.employment_id);
					if (!(yield* ownsEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.employee_own_leave_request');
					return yield* requestReview(ctx, employmentIds);
				}
			},
			update: {
				fields: leaveUpdateColumns,
				leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
				verdict: function* (changes, ctx) {
					const employmentIds = changes.map((c) => c.before.employment_id);
					if (!(yield* ownsEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.employee_own_leave_update');
					return yield* requestReview(ctx, employmentIds);
				}
			}
		}
	}
});
