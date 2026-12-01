import type { Clock, Id, PolicyCtx, WorkspaceQuery } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
export const MEMBER_LIMITS = { act: '600/min', read: '600/min', agent: '100/h' } as const;
export const AUTOMATION_LIMITS = { act: '600/min', read: '600/min' } as const;
export const OWN_EMPLOYEE = { user_id: { eq: { var: 'actor.id' } } } as const;
export const OWN_EMPLOYMENT = { employee_id: { is: OWN_EMPLOYEE } } as const;
export const OWN = { employment_id: { is: OWN_EMPLOYMENT } } as const;
export const ownsEmployments = Effect.fn('policy.ownsEmployments')(function* (
	ctx: Pick<Clock, 'actor'> & { readonly query: WorkspaceQuery['query'] },
	values: readonly (Id<'employment'> | null)[]
) {
	if (ctx.actor.kind !== 'member' || values.some((v) => v === null)) return false;
	const actorId = ctx.actor.id;
	const ids = [...new Set(values.flatMap((v) => (v === null ? [] : [v])))],
		got = yield* ctx.query({
			employment: {
				where: { id: { in: ids } },
				fields: ['employee_id'],
				limit: 10000,
				employee_id: { fields: ['user_id'] }
			}
		});
	return (
		got.employment.next === null &&
		got.employment.rows.length === ids.length &&
		got.employment.rows.every((c) => c.employee_id?.user_id === actorId)
	);
});
const SUPERSEDERS = ['hr_manager', 'senior_management'];
/**
 * A flow whose approvers are the teams holding each step's policies when the request opens; an HR manager or senior
 * management may decide in any step's place. A step nobody can decide refuses the write.
 */
const review = Effect.fnUntraced(function* <M, V extends 'create' | 'update' | 'delete'>(
	ctx: PolicyCtx<M, V>,
	steps: Arr.NonEmptyReadonlyArray<{ readonly name: string; readonly policies: readonly string[] }>
) {
	const { sys_team } = yield* ctx.query({
		sys_team: {
			where: {
				or: [...steps.flatMap((step) => step.policies), ...SUPERSEDERS].map((policy) => ({
					policies: { has: policy }
				}))
			},
			fields: ['id', 'policies']
		}
	});
	const holding = (policies: readonly string[]) =>
		sys_team.rows
			.filter((team) => team.policies.some((policy) => policies.includes(policy)))
			.map((team) => team.id);
	const decided = steps.flatMap((step) => {
		const teams = holding(step.policies);
		return Arr.isReadonlyArrayNonEmpty(teams) ? [{ name: step.name, teams }] : [];
	});
	if (!Arr.isReadonlyArrayNonEmpty(decided) || decided.length !== steps.length)
		return yield* ctx.refuse('errors.no_approver');
	return ctx.approve({ steps: decided, superseded_by: holding(SUPERSEDERS) });
});
export const requestReview = <M, V extends 'create' | 'update' | 'delete'>(ctx: PolicyCtx<M, V>) =>
	review(ctx, [
		{ name: 'Supervisor review', policies: ['supervisor', 'manager'] },
		{ name: 'HR review', policies: ['hr_controller', 'hr_manager'] }
	]);
export const payrollPaymentReview = <M, V extends 'create' | 'update' | 'delete'>(
	ctx: PolicyCtx<M, V>
) =>
	review(ctx, [
		{
			name: 'Payroll payment approval',
			policies: ['hr_manager', 'manager', 'senior_management']
		}
	]);
const READ = { outputs: { default: {} } } as const;
const HISTORY = { outputs: { default: { history: true } } } as const;
export const READ_ALL = {
	entity: { outputs: { default: { history: true }, self_service: {} } },
	pay_group: HISTORY,
	employee_profile: HISTORY,
	employment: HISTORY,
	contract_terms: HISTORY,
	statutory_parameters: HISTORY,
	dependant: HISTORY,
	entity_change: HISTORY,
	jurisdiction: HISTORY,
	jurisdiction_change: HISTORY,
	statutory_finding: HISTORY,
	statutory_source: HISTORY,
	leave_catalog_entry: HISTORY,
	leave_catalog_entry_day: READ,
	claim_catalog_entry: HISTORY,
	adhoc_catalog_entry: HISTORY,
	loan_catalog_entry: HISTORY,
	loan_catalog_entry_repayment: HISTORY,
	employee_balance: READ,
	ledger_entry: READ,
	holiday: HISTORY,
	shift_definition: HISTORY,
	shift_pattern: HISTORY,
	roster_entry: HISTORY,
	work_event: HISTORY,
	workplace_case_catalog_entry: HISTORY,
	payroll_run: HISTORY,
	payslip: HISTORY,
	pay_amendment: READ,
	obligation: HISTORY,
	sys_user: READ,
	sys_invitation: READ
} as const;
export const CONFIGURATION = {
	jurisdiction: { ...READ_ALL.jurisdiction, create: {}, update: {} },
	jurisdiction_change: { ...READ_ALL.jurisdiction_change, create: {}, update: {}, delete: {} },
	statutory_finding: { ...READ_ALL.statutory_finding, create: {}, update: { moves: 'all' } },
	statutory_source: { ...READ_ALL.statutory_source, create: {}, update: { moves: 'all' } },
	work_event: { ...READ_ALL.work_event, create: {}, update: {}, delete: {} }
} as const;
export const HR_OPERATIONS = {
	entity: { ...READ_ALL.entity, create: {}, update: {} },
	pay_group: { ...READ_ALL.pay_group, create: {}, update: {} },
	employee_profile: { ...READ_ALL.employee_profile, create: {}, update: {} },
	entity_change: { ...READ_ALL.entity_change, create: {}, update: {}, delete: {} },
	employment: { ...READ_ALL.employment, create: {}, update: {}, delete: {} },
	contract_terms: { ...READ_ALL.contract_terms, create: {}, update: {}, delete: {} },
	statutory_parameters: {
		...READ_ALL.statutory_parameters,
		create: {},
		update: {},
		delete: {}
	},
	dependant: { ...READ_ALL.dependant, create: {}, update: {}, delete: {} },
	leave_catalog_entry: {
		...READ_ALL.leave_catalog_entry,
		create: {},
		update: {},
		delete: {}
	},
	// slots are written through their leave, which checks the balance and posts to the ledger
	leave_catalog_entry_day: { ...READ, update: {} },
	claim_catalog_entry: {
		...READ_ALL.claim_catalog_entry,
		create: {},
		update: {},
		delete: {}
	},
	adhoc_catalog_entry: {
		...READ_ALL.adhoc_catalog_entry,
		create: {},
		update: {},
		delete: {}
	},
	loan_catalog_entry: {
		...READ_ALL.loan_catalog_entry,
		create: {},
		update: {},
		delete: {}
	},
	loan_catalog_entry_repayment: {
		...READ_ALL.loan_catalog_entry_repayment,
		create: {},
		update: {},
		delete: {}
	},
	holiday: { ...READ_ALL.holiday, create: {}, update: {}, delete: {} },
	shift_definition: { ...READ_ALL.shift_definition, create: {}, update: {}, delete: {} },
	shift_pattern: { ...READ_ALL.shift_pattern, create: {}, update: {}, delete: {} },
	roster_entry: { ...READ_ALL.roster_entry, create: {}, update: {}, delete: {} },
	workplace_case_catalog_entry: {
		...READ_ALL.workplace_case_catalog_entry,
		create: {},
		update: {}
	},
	payroll_run: {
		...READ_ALL.payroll_run,
		create: {},
		update: { moves: 'all' },
		delete: {}
	},
	// a run takes the rows it carries: the update is that seal, as it is for a leave slot
	pay_amendment: { ...READ, update: {} },
	obligation: { ...READ_ALL.obligation, create: {}, update: { moves: 'all' }, delete: {} }
} as const;
export const PAYROLL_STARTS = [
	'statutory_research',
	'ledger',
	'annual_particulars_notice',
	'late_notice'
] as const;
