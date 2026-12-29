// Thin Effect / ctx.query policy verdict wrappers delegating pure rules to `./+service.js`.
import type { Id, PolicyCtx, Row } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { attendanceOf } from '../../data/model/payroll_run/service/pay_cycle.js';
import { jsonObject } from '../foundation/+service.js';
import { restOf } from '../reads/io.js';
import {
	boundManagerTeamIds,
	buildAncestorChains,
	hasClosedRosterDay,
	isSingleNonConfidentialCompany,
	NON_CONFIDENTIAL_ENTITY_FIELDS,
	READ_ALL,
	resolveManagerGate,
	rowsOf,
	RUN_UPDATE,
	scopedReadGrants,
	scopeWhereForActor,
	superseders,
	type EntityWhere,
	type ScopeMode,
	type TeamRow
} from './+service.js';

/** What a verdict's helpers use, whichever model and verb it judges. */
type VerdictCtx = Pick<
	PolicyCtx<'entity', 'delete'>,
	'actor' | 'today' | 'query' | 'allow' | 'refuse' | 'approve'
>;

type OfStint = { readonly employment_id: Id<'employment'> };

const ENTITY_NOT_ASSIGNED = 'errors.entity_not_assigned' as const;

/** Companies found by who controls them or works for them, neither of which they answer. */
const COMPANIES = {
	name: 'default',
	omit: ['changes', 'hr_controllers', 'pay_groups', 'shift_definition', 'employment']
} as const;

/** Whether one of these stints is the caller's own: a member's, or the member's an envoy answers. */
const ownsOne = Effect.fnUntraced(function* (ctx: VerdictCtx, ids: readonly Id<'employment'>[]) {
	const { actor } = ctx;
	const me = actor.kind === 'member' ? actor.id : actor.kind === 'envoy' ? actor.member : null;
	if (me === null) return false;
	const employment = yield* ctx.query.employment({
		name: 'member',
		where: { id: { in: ids }, employee_id: { is: { user_id: { eq: me } } } },
		limit: 1
	});
	return employment.rows.length > 0;
});

/** The companies a scope holds, as a filter; none for a caller who is no member. */
const scopeWhere = (ctx: VerdictCtx, mode: ScopeMode) =>
	scopeWhereForActor(
		ctx.actor.kind,
		ctx.actor.kind === 'member' ? ctx.actor.id : null,
		ctx.today,
		mode
	);

/** Whether the scope holds every company named. */
const ownsCompanies = Effect.fnUntraced(function* (
	ctx: VerdictCtx,
	mode: ScopeMode,
	values: readonly Id<'entity'>[]
) {
	const ids = [...new Set(values)];
	const scope = scopeWhere(ctx, mode);
	if (scope === null) return false;
	const entity = yield* ctx.query.entity({
		...COMPANIES,
		where: { and: [scope, { id: { in: ids } }] },
		limit: 10000
	});
	return entity.rows.length === ids.length;
});

/** Whether the scope holds every stint named. */
const ownsStints = Effect.fnUntraced(function* (
	ctx: VerdictCtx,
	mode: ScopeMode,
	values: readonly Id<'employment'>[]
) {
	const ids = [...new Set(values)];
	const scope = scopeWhere(ctx, mode);
	if (scope === null) return false;
	const { entity, employment } = yield* Effect.all(
		{
			entity: ctx.query.entity({
				...COMPANIES,
				where: { and: [scope, { employment: { some: { id: { in: ids } } } }] },
				limit: 10000
			}),
			employment: ctx.query.employment({
				name: 'kiosk',
				where: { id: { in: ids } },
				limit: 10000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const held = new Set(entity.rows.map((row) => row.id));
	return employment.rows.filter((row) => held.has(row.entity_id)).length === ids.length;
});

const teamGraph = (ctx: Pick<VerdictCtx, 'query'>) =>
	ctx.query
		.sys_team({ name: 'default', limit: 10000 })
		.pipe(Effect.map((sys_team): readonly TeamRow[] => sys_team.rows));

/**
 * Each of these teams' active members who holds a stint in force today at one of these companies, by team. The
 * companies' read runs beside the members' own.
 */
const membersAt = Effect.fnUntraced(function* <E>(
	ctx: VerdictCtx,
	teamIds: readonly Id<'sys_team'>[],
	companies: Effect.Effect<readonly Id<'entity'>[], E>
) {
	const [entityIds, sys_user] = yield* Effect.all(
		[
			companies,
			ctx.query.sys_user({
				name: 'default',
				where: { team: { in: teamIds }, active: { eq: true } },
				omit: ['preferences'],
				limit: 10000
			})
		],
		{ concurrency: 'unbounded' }
	);
	const teamOf = new Map(sys_user.rows.map((user) => [user.id, user.team] as const));
	const members = new Map<Id<'sys_team'>, Id<'sys_user'>[]>();
	if (teamOf.size === 0 || entityIds.length === 0) return members;
	const staff = yield* ctx.query.employment({
		name: 'member',
		where: {
			entity_id: { in: [...new Set(entityIds)] },
			effective_range: { contains: ctx.today },
			employee_id: { is: { user_id: { in: [...teamOf.keys()] } } }
		},
		limit: 10000
	});
	for (const row of staff.rows) {
		const user = row.employee_id?.user_id;
		if (user == null) continue;
		const team = teamOf.get(user);
		if (team == null) continue;
		members.set(team, [...(members.get(team) ?? []), user]);
	}
	return members;
});

/**
 * The nearest managers above the member's teams (`sys_team.parent`) for a request about these stints, with the team
 * graph. A team that sees every company decides as a team; any other decides only through its members employed in the
 * stints' company, and with none there the walk goes on up. With `policies`, an ancestor holding none is passed over.
 */
const managersOf = Effect.fnUntraced(function* (
	ctx: VerdictCtx,
	employmentIds: readonly Id<'employment'>[],
	policies?: readonly string[]
) {
	const teams = yield* teamGraph(ctx);
	const actorTeams = ctx.actor.kind === 'member' ? ctx.actor.teams : [];
	const chains = buildAncestorChains(actorTeams, teams, policies);
	const bound = boundManagerTeamIds(chains, policies);
	const ids = [...new Set(employmentIds)];
	// who of the teams that decide through their members, active, works in the stints' company today
	const members =
		bound.length === 0
			? new Map<Id<'sys_team'>, Id<'sys_user'>[]>()
			: yield* membersAt(
					ctx,
					bound,
					ctx.query
						.employment({ name: 'kiosk', where: { id: { in: ids } }, limit: 10000 })
						.pipe(Effect.map((employment) => employment.rows.map((row) => row.entity_id)))
				);
	return { gate: resolveManagerGate(chains, members, policies), teams };
});

/**
 * Leave and claim requests, whoever asks: the requester's direct manager decides, the parent team (`sys_team.parent`)
 * of the team they sit in, through its members in the requester's company (see `managersOf`); an HR manager may decide
 * in its place. With no manager the request is refused. Confidential and cross-company requests may be reviewed only by
 * an HR manager.
 */
export const requestReview = Effect.fnUntraced(function* (
	ctx: VerdictCtx,
	employmentIds: readonly Id<'employment'>[]
) {
	// A decision grants temporary access to the entire request, including pre-transfer rows.
	const ids = [...new Set(employmentIds)];
	const employment = yield* ctx.query.employment({
		name: 'member',
		where: { id: { in: ids } },
		limit: 10000
	});
	const singleCompany = isSingleNonConfidentialCompany(
		employment.rows,
		ids.length,
		employment.next !== null
	);
	const { gate, teams } = yield* managersOf(
		ctx,
		employmentIds,
		singleCompany ? undefined : ['hr_manager']
	);
	if (gate === null) return yield* ctx.refuse('errors.no_manager');
	return ctx.approve({
		steps: [{ name: 'Manager review', ...gate }],
		superseded_by: superseders(teams)
	});
});

/**
 * Schedule upload approval flow: team leaders submit schedule changes for their nearest Production Manager /
 * Supervisor in the same company, otherwise HR Manager. Every stint must be of the member's own non-confidential company.
 */
export const scheduleReview = Effect.fnUntraced(function* (
	ctx: VerdictCtx,
	employmentIds: readonly Id<'employment'>[]
) {
	if (!(yield* ownsStints(ctx, 'employer', employmentIds)))
		return yield* ctx.refuse(ENTITY_NOT_ASSIGNED);
	const { gate, teams } = yield* managersOf(ctx, employmentIds, ['supervisor', 'hr_manager']);
	return ctx.approve({
		steps: [
			{
				name: 'Schedule approval',
				...(gate ?? { policy: 'hr_manager', no_approver: 'errors.no_approver' })
			}
		],
		superseded_by: superseders(teams)
	});
});

/** A day of a closed month is HR's to correct: the next run pays, or takes back, what it changes. */
export const openDays = Effect.fn('policy.openDays')(function* (
	ctx: VerdictCtx,
	days: readonly Pick<Row<'roster_entry'>, 'employment_id' | 'work_date'>[]
) {
	const own = { employment_id: { in: [...new Set(days.map((day) => day.employment_id))] } };
	const paid = { state: { eq: 'CLOSED' }, kind: { eq: 'ON_CYCLE' } } as const;
	const theirs = {
		name: 'payroll',
		where: { ...own, payroll_run_id: { is: paid } },
		omit: ['employee_id', 'breakdown'],
		limit: 10000,
		as_of: 'approved'
	} as const;
	const { payroll_run, payslip } = yield* Effect.all(
		{
			payroll_run: ctx.query.payroll_run({
				name: 'default',
				where: { ...paid, payslips: { some: own } },
				omit: ['entity_id', 'payslips'],
				limit: 10000,
				as_of: 'approved'
			}),
			payslip: ctx.query.payslip(theirs)
		},
		{ concurrency: 'unbounded' }
	);
	const later = yield* restOf(payslip, (after) => ctx.query.payslip({ ...theirs, after }));
	const paidKeys = new Set(
		[...payslip.rows, ...later].map((slip) => `${slip.payroll_run_id?.id} ${slip.employment_id}`)
	);
	const closedWindows = payroll_run.rows.map(({ id, salary_coverage, pay_group_id }) => ({
		runId: id,
		...attendanceOf(jsonObject(pay_group_id?.payment_schedule), {
			from: salary_coverage.from,
			to: String(salary_coverage.to)
		})
	}));
	if (hasClosedRosterDay(days, closedWindows, paidKeys))
		yield* ctx.refuse('errors.roster_day_priced');
});

/** HR keys anyone's leave and claims directly; its own go to its manager like anyone's. */
const ownToManager = <C>(named: (change: C) => Id<'employment'>) => ({
	verdict: function* (changes: readonly C[], ctx: VerdictCtx) {
		const ids = changes.map(named);
		return (yield* ownsOne(ctx, ids)) ? yield* requestReview(ctx, ids) : ctx.allow();
	}
});

const KEYED = {
	create: ownToManager(({ after }: { readonly after: OfStint }) => after.employment_id),
	update: ownToManager(({ before }: { readonly before: OfStint }) => before.employment_id),
	delete: ownToManager(({ before }: { readonly before: OfStint }) => before.employment_id)
};

export const HR_OPERATIONS = {
	entity: { ...READ_ALL.entity, create: {}, update: {} },
	entity_hr_controller: { ...READ_ALL.entity_hr_controller, create: {}, delete: {} },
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
	leave_catalog_entry: { ...READ_ALL.leave_catalog_entry, ...KEYED },
	// slots are written through their leave, which checks the balance and posts to the ledger
	leave_catalog_entry_day: READ_ALL.leave_catalog_entry_day,
	claim_catalog_entry: { ...READ_ALL.claim_catalog_entry, ...KEYED },
	adhoc_catalog_entry: {
		...READ_ALL.adhoc_catalog_entry,
		create: {},
		update: {},
		delete: {}
	},
	// no create: a loan is the HR manager's or an HR controller's to make
	loan_catalog_entry: { ...READ_ALL.loan_catalog_entry, update: {}, delete: {} },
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
		// what a run pays is worked out, never keyed
		update: RUN_UPDATE,
		delete: {}
	},
	tax_filing: { ...READ_ALL.tax_filing, create: {}, update: {} },
	tax_certificate: { ...READ_ALL.tax_certificate, create: {} },
	obligation: { ...READ_ALL.obligation, create: {}, update: { moves: 'all' }, delete: {} }
} as const;

const movedCompanyVerdict = (mode: 'non_confidential' | 'assigned') =>
	function* (
		changes: readonly { readonly after: { readonly entity_id: Id<'entity'> } }[],
		ctx: VerdictCtx
	) {
		const reached = changes.map(({ after }) => after.entity_id);
		return (yield* ownsCompanies(ctx, mode, reached))
			? ctx.allow()
			: yield* ctx.refuse(ENTITY_NOT_ASSIGNED);
	};

const movedStintVerdict = (mode: 'non_confidential' | 'assigned') =>
	function* (changes: readonly { readonly after: OfStint }[], ctx: VerdictCtx) {
		const reached = changes.map(({ after }) => after.employment_id);
		return (yield* ownsStints(ctx, mode, reached))
			? ctx.allow()
			: yield* ctx.refuse(ENTITY_NOT_ASSIGNED);
	};

// a member no company is assigned to makes nobody
const assignedProfileCreate = (mode: 'non_confidential' | 'assigned') => ({
	verdict: function* (_changes: readonly unknown[], ctx: VerdictCtx) {
		const where = scopeWhere(ctx, mode);
		if (where === null) return yield* ctx.refuse(ENTITY_NOT_ASSIGNED);
		const entity = yield* ctx.query.entity({ ...COMPANIES, where, limit: 1 });
		return entity.rows.length > 0 ? ctx.allow() : yield* ctx.refuse(ENTITY_NOT_ASSIGNED);
	}
});

// a payment decision changes payroll: an HR manager's, never read-only management's
const payrollRunStateVerdict = function* (
	changes: readonly { readonly set: { readonly state?: unknown } }[],
	ctx: VerdictCtx
) {
	// what a draft pays is reviewed as it is closed
	if (changes.every(({ set }) => set.state === undefined)) return ctx.allow();
	return ctx.approve({
		steps: [
			{
				name: 'Payroll payment approval',
				policy: 'hr_manager',
				no_approver: 'errors.no_approver'
			}
		]
	});
};

/**
 * Strictly entity-scoped HR read + write grants shared by `hr_controller` (all non-confidential entities)
 * and `entity_hr_controller` (explicitly assigned entities only, and it makes no company).
 * Neither role can toggle `entity.confidential`, or modify `entity_hr_controller`.
 */
export const scopedHrGrants = <W extends EntityWhere>(
	entityWhere: W,
	mode: 'non_confidential' | 'assigned'
) => {
	const reads = scopedReadGrants(entityWhere);
	const rows = rowsOf(entityWhere);
	const refuse = ENTITY_NOT_ASSIGNED;
	/** A write is refused whole unless the scope holds every row it names. */
	const company = { where: rows.byEntity, refuse } as const;
	const stint = { where: rows.byEmployment, refuse } as const;
	const person = { where: rows.byPerson, refuse } as const;
	const filers = { where: rows.byFilers, refuse } as const;
	const byCompany = { create: company, update: company, delete: company } as const;
	const byStint = { create: stint, update: stint, delete: stint } as const;
	// an update that names the row's company or stint may move it to another: `where` holds the side it leaves, this the
	// side it reaches
	const movedCompany = { ...company, verdict: movedCompanyVerdict(mode) };
	const movedStint = { ...stint, verdict: movedStintVerdict(mode) };
	const keyed = {
		create: { ...stint, ...KEYED.create },
		update: { ...stint, ...KEYED.update },
		delete: { ...stint, ...KEYED.delete }
	};
	return {
		...reads,
		entity: {
			...reads.entity,
			...(mode === 'assigned' ? {} : { create: { fields: NON_CONFIDENTIAL_ENTITY_FIELDS } }),
			update: { fields: NON_CONFIDENTIAL_ENTITY_FIELDS, where: entityWhere, refuse }
		},
		entity_change: { ...reads.entity_change, ...byCompany },
		pay_group: { ...reads.pay_group, create: company, update: company },
		holiday: { ...reads.holiday, ...byCompany, update: movedCompany },
		shift_definition: { ...reads.shift_definition, ...byCompany, update: movedCompany },
		shift_pattern: { ...reads.shift_pattern, ...byCompany, update: movedCompany },
		work_event: { ...reads.work_event, ...byCompany },
		workplace_case_catalog_entry: {
			...reads.workplace_case_catalog_entry,
			create: stint,
			update: movedStint
		},
		tax_filing: { ...reads.tax_filing, create: filers, update: filers },
		tax_certificate: {
			...reads.tax_certificate,
			create: { where: { ...rows.byEntity, filing_id: { is: rows.byFilers } }, refuse }
		},
		obligation: { ...reads.obligation, ...byCompany, update: { moves: 'all', ...company } },
		employee_profile: {
			...reads.employee_profile,
			create: mode === 'non_confidential' ? {} : assignedProfileCreate(mode),
			update: { where: rows.wholePerson, refuse }
		},
		employment: { ...reads.employment, ...byCompany },
		contract_terms: { ...reads.contract_terms, ...byStint },
		statutory_parameters: { ...reads.statutory_parameters, ...byStint },
		dependant: { ...reads.dependant, create: person, update: person, delete: person },
		employee_balance: {
			...reads.employee_balance,
			update: { fields: ['kept_from'], where: { employee_id: { is: rows.everyStint } }, refuse }
		},
		ledger_entry: {
			...reads.ledger_entry,
			create: {
				where: { balance_id: { is: { employee_id: { is: rows.everyStint } } } },
				refuse
			}
		},
		leave_catalog_entry: { ...reads.leave_catalog_entry, ...keyed },
		claim_catalog_entry: { ...reads.claim_catalog_entry, ...keyed },
		adhoc_catalog_entry: { ...reads.adhoc_catalog_entry, ...byStint },
		loan_catalog_entry: { ...reads.loan_catalog_entry, ...byStint, update: movedStint },
		loan_catalog_entry_repayment: {
			...reads.loan_catalog_entry_repayment,
			...byStint,
			update: movedStint
		},
		roster_entry: { ...reads.roster_entry, ...byStint },
		payroll_run: {
			...reads.payroll_run,
			...byCompany,
			update: {
				...RUN_UPDATE,
				...company,
				verdict: payrollRunStateVerdict
			}
		}
	} as const;
};
