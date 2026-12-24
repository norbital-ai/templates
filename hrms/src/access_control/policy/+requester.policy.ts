import { policy } from '@norbital-ai/fuselage';
import { OWN, OWN_EMPLOYEE, OWN_EMPLOYMENT, requestReview } from './grants.js';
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
				where: OWN,
				refuse: 'errors.employee_own_claim_submit',
				verdict: function* (changes, ctx) {
					return yield* requestReview(
						ctx,
						changes.map((c) => c.after.employment_id)
					);
				}
			},
			update: {
				fields: claimUpdateColumns,
				where: OWN,
				refuse: 'errors.employee_own_claim_update',
				verdict: function* (changes, ctx) {
					return yield* requestReview(
						ctx,
						changes.map((c) => c.before.employment_id)
					);
				}
			}
		},
		leave_catalog_entry: {
			outputs: { default: { where: OWN } },
			create: {
				fields: leaveColumns,
				leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
				where: OWN,
				refuse: 'errors.employee_own_leave_request',
				verdict: function* (changes, ctx) {
					return yield* requestReview(
						ctx,
						changes.map((c) => c.after.employment_id)
					);
				}
			},
			update: {
				fields: leaveUpdateColumns,
				leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
				where: OWN,
				refuse: 'errors.employee_own_leave_update',
				verdict: function* (changes, ctx) {
					return yield* requestReview(
						ctx,
						changes.map((c) => c.before.employment_id)
					);
				}
			}
		}
	}
});
