import { policy } from '@norbital-ai/fuselage';
import { OWN, OWN_EMPLOYEE, OWN_EMPLOYMENT, ownsEmployments, requestReview } from './grants.js';
const profileColumns = [
	'name',
	'email',
	'phone',
	'address',
	'location',
	'date_of_birth',
	'identity_number',
	'gender',
	'birth_city',
	'bank',
	'documents',
	'particulars_confirmed_on',
	'face_embedding',
	'face_templates',
	'face_photo',
	'face_enrollment_status',
	'face_enrolled_at'
] as const;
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
		'Own identity and documents, admitted requests, work, loans, balances, immutable ledger and payslips. User identity is the linked member ID.',
	capabilities: { apps: ['hr_employee'] },
	grants: {
		sys_file: {
			outputs: { meta: { where: { field: { eq: 'employee_profile.face_photo' } } } }
		},
		employee_profile: {
			outputs: { default: { where: OWN_EMPLOYEE } },
			update: {
				fields: profileColumns,
				verdict: function* (changes, ctx) {
					const other = changes.findIndex(
						({ before }) => ctx.actor.kind !== 'member' || before.user_id !== ctx.actor.id
					);
					if (other >= 0)
						return yield* ctx.refuse('errors.employee_own_profile_documents', { row: other });
					const suspended = changes.findIndex(
						({ before, after }) =>
							before.face_enrollment_status !== after.face_enrollment_status &&
							(before.face_enrollment_status === 'SUSPENDED' ||
								after.face_enrollment_status === 'SUSPENDED')
					);
					return suspended < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.kiosk_face_enrollment_undo', {
								row: suspended,
								field: 'face_enrollment_status'
							});
				}
			}
		},
		employment: { outputs: { default: { where: OWN_EMPLOYMENT } } },
		contract_terms: { outputs: { default: { where: OWN } } },
		statutory_parameters: { outputs: { default: { where: OWN } } },
		dependant: { outputs: { default: { where: { employee_id: { is: OWN_EMPLOYEE } } } } },
		entity: {
			outputs: {
				self_service: { where: { employment: { some: OWN_EMPLOYMENT } } }
			}
		},
		holiday: {
			outputs: {
				default: {
					where: {
						entity_id: { is: { employment: { some: OWN_EMPLOYMENT } } },
						or: [{ employee_id: { is_null: true } }, { employee_id: { is: OWN_EMPLOYEE } }]
					}
				}
			}
		},
		jurisdiction: { outputs: { default: {} } },
		jurisdiction_change: { outputs: { default: {} } },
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
		},
		adhoc_catalog_entry: { outputs: { default: { where: OWN } } },
		loan_catalog_entry: { outputs: { default: { where: OWN } } },
		loan_catalog_entry_repayment: { outputs: { default: { where: OWN } } },
		employee_balance: {
			outputs: { default: { where: { employee_id: { is: OWN_EMPLOYEE } } } }
		},
		ledger_entry: {
			outputs: {
				default: { where: { balance_id: { is: { employee_id: { is: OWN_EMPLOYEE } } } } }
			}
		},
		payslip: { outputs: { default: { where: { employee_id: { is: OWN_EMPLOYEE } } } } },
		payroll_run: {
			outputs: {
				default: {
					where: { payslips: { some: { employee_id: { is: OWN_EMPLOYEE } } } },
					payslips: { where: { employee_id: { is: OWN_EMPLOYEE } } }
				}
			}
		},
		roster_entry: {
			outputs: { default: { where: { employment_id: { is: OWN_EMPLOYMENT } } } }
		},
		shift_definition: {
			outputs: {
				default: { where: { entity_id: { is: { employment: { some: OWN_EMPLOYMENT } } } } }
			}
		},
		shift_pattern: {
			outputs: {
				default: { where: { entity_id: { is: { employment: { some: OWN_EMPLOYMENT } } } } }
			}
		},
		// the working week their leave form plans days by
		pay_group: {
			outputs: {
				default: { where: { entity_id: { is: { employment: { some: OWN_EMPLOYMENT } } } } }
			}
		}
	}
});
