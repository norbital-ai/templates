import type { BodyError, Id, PolicyCtx, Row, Verdict } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
import { attendanceOf } from '../../data/model/payroll_run/service/pay_cycle.js';
import { jsonObject } from '../../lib/foundation.js';
export const MEMBER_LIMITS = { act: '600/min', read: '600/min', agent: '100/h' } as const;
export const AUTOMATION_LIMITS = { act: '600/min', read: '600/min' } as const;
export const OWN_EMPLOYEE = { user_id: { eq: { var: 'actor.id' } } } as const;
export const OWN_EMPLOYMENT = { employee_id: { is: OWN_EMPLOYEE } } as const;
export const OWN = { employment_id: { is: OWN_EMPLOYMENT } } as const;
/** Matches only non-confidential legal entities (`confidential = false`). */
export const NON_CONFIDENTIAL_ENTITY = { confidential: { eq: false } } as const;
/** Each roster read uses the current employment on the workspace calendar. */
export const OWN_NON_CONFIDENTIAL_ENTITY = {
	confidential: { eq: false },
	employment: {
		some: { ...OWN_EMPLOYMENT, effective_range: { contains: { var: 'today' } } }
	}
} as const;
/** Matches only legal entities explicitly assigned to the signed-in member. */
export const ASSIGNED_ENTITY = {
	hr_controllers: { some: { user_id: { eq: { var: 'actor.id' } } } }
} as const;
/** Entity fields editable by non-privileged HR controllers (`confidential` is reserved for HR Manager & above). */
const NON_CONFIDENTIAL_ENTITY_FIELDS = [
	'code',
	'name',
	'settings_code',
	'representative_name',
	'registered_address',
	'time_zone',
	'true_as_of',
	'bank',
	'source_reference',
	'late_notice_minutes',
	'late_notice_policies'
] as const;

/** What a verdict's helpers use, whichever model and verb it judges. */
type VerdictCtx = Pick<
	PolicyCtx<'entity', 'delete'>,
	'actor' | 'today' | 'query' | 'allow' | 'refuse' | 'approve'
>;
/** The companies a verdict holds: every ordinary one, those assigned to the member, or the ordinary one employing them. */
type ScopeMode = 'non_confidential' | 'assigned' | 'employer';

/** How many of these stints are the signed-in member's own. */
const ownStints = Effect.fn('policy.ownStints')(function* (
	ctx: VerdictCtx,
	ids: readonly Id<'employment'>[]
) {
	if (ctx.actor.kind !== 'member') return 0;
	const { employment } = yield* ctx.query({
		employment: {
			where: { id: { in: ids }, employee_id: { is: { user_id: { eq: ctx.actor.id } } } },
			fields: ['id'],
			limit: 10000
		}
	});
	return employment.rows.length;
});

/** Whether every one of these stints is the signed-in member's own. */
export const ownsEmployments = Effect.fn('policy.ownsEmployments')(function* (
	ctx: VerdictCtx,
	values: readonly Id<'employment'>[]
) {
	const ids = [...new Set(values)];
	return (yield* ownStints(ctx, ids)) === ids.length;
});

/** The companies a scope holds, as a filter; none for a caller who is no member. */
const scopeWhere = (ctx: VerdictCtx, mode: ScopeMode) => {
	if (mode === 'non_confidential') return NON_CONFIDENTIAL_ENTITY;
	if (ctx.actor.kind !== 'member') return null;
	const me = { user_id: { eq: ctx.actor.id } };
	return mode === 'assigned'
		? { hr_controllers: { some: me } }
		: {
				...NON_CONFIDENTIAL_ENTITY,
				employment: {
					some: { employee_id: { is: me }, effective_range: { contains: ctx.today } }
				}
			};
};
type ScopeWhere = NonNullable<ReturnType<typeof scopeWhere>>;
type Owns<I> = (
	ctx: VerdictCtx,
	mode: ScopeMode,
	values: readonly I[]
) => Effect.Effect<boolean, BodyError>;
/** Whether the scope holds every row named: `held` counts, of the distinct ids, those inside it. */
const owns = <I extends string>(
	span: string,
	held: (
		ctx: VerdictCtx,
		scope: ScopeWhere,
		ids: readonly I[],
		mode: ScopeMode
	) => Effect.Effect<number, BodyError>
): Owns<I> =>
	Effect.fn(span)(function* (ctx: VerdictCtx, mode: ScopeMode, values: readonly I[]) {
		const ids = [...new Set(values)];
		const scope = scopeWhere(ctx, mode);
		return scope !== null && (yield* held(ctx, scope, ids, mode)) === ids.length;
	});

// what a company holds is read from the company, so its scope and the rows named are one read
const ownsScopedEntities = owns<Id<'entity'>>('policy.ownsScopedEntities', (ctx, scope, ids) =>
	ctx
		.query({
			entity: { where: { and: [scope, { id: { in: ids } }] }, fields: ['id'], limit: 10000 }
		})
		.pipe(Effect.map(({ entity }) => entity.rows.length))
);

const ownsScopedEmployments = owns<Id<'employment'>>(
	'policy.ownsScopedEmployments',
	(ctx, scope, ids) => {
		const named = { id: { in: ids } };
		return ctx
			.query({
				entity: {
					where: { and: [scope, { employment: { some: named } }] },
					fields: ['id'],
					limit: 10000,
					employment: { where: named, fields: ['id'], limit: 10000 }
				}
			})
			.pipe(Effect.map(({ entity }) => entity.rows.flatMap((row) => row.employment).length));
	}
);

// a person is held through every company of theirs, former ones too; one with no stint yet, by whoever made the profile
const ownsScopedEmployees = owns<Id<'employee_profile'>>(
	'policy.ownsScopedEmployees',
	(ctx, scope, ids, mode) =>
		ctx
			.query({
				entity: { where: scope, fields: ['id'], limit: 10000 },
				employee_profile: {
					where: { id: { in: ids } },
					fields: ['created_by'],
					limit: 10000,
					employment: { fields: ['entity_id'] }
				}
			})
			.pipe(
				Effect.map(({ entity, employee_profile }) => {
					const { actor } = ctx;
					const companies = new Set(entity.rows.map((row) => row.id));
					if (actor.kind !== 'member' || (mode === 'assigned' && companies.size === 0)) return 0;
					return employee_profile.rows.filter(({ created_by, employment }) =>
						employment.length === 0
							? created_by === actor.id
							: employment.every((stint) => companies.has(stint.entity_id))
					).length;
				})
			)
);

const ownsScopedBalances = owns<Id<'employee_balance'>>(
	'policy.ownsScopedBalances',
	(ctx, scope, ids) =>
		ctx
			.query({
				entity: { where: scope, fields: ['id'], limit: 10000 },
				employee_balance: {
					where: { id: { in: ids } },
					fields: ['employee_id'],
					limit: 10000,
					employee_id: { fields: ['name'], employment: { fields: ['entity_id'] } }
				}
			})
			.pipe(
				Effect.map(({ entity, employee_balance }) => {
					const companies = new Set(entity.rows.map((row) => row.id));
					return employee_balance.rows.filter(({ employee_id }) => {
						const stints = employee_id?.employment ?? [];
						return stints.length > 0 && stints.every((stint) => companies.has(stint.entity_id));
					}).length;
				})
			)
);

type Ref<K extends string, I> = { readonly [P in K]: I };
type Before<K extends string, I> = { readonly before: Ref<K, I> };
/** One write's verdict over the ids `named` takes from each of its changes. */
type Judge<I> = <C>(named: (change: C) => readonly I[]) => {
	readonly verdict: (
		changes: readonly C[],
		ctx: VerdictCtx
	) => Effect.fn.Return<Verdict, BodyError>;
};
/** A model's writes judged by its ref `key`. A row moved to another company is that company's too: an update holds both sides. */
const writesBy = <K extends string, I>(key: K, judge: Judge<I>) => ({
	create: judge(({ set }: { readonly set: Ref<K, I> }) => [set[key]]),
	update: judge(({ before, after }: Before<K, I> & { readonly after: Ref<K, I> }) => [
		before[key],
		after[key]
	]),
	delete: judge(({ before }: Before<K, I>) => [before[key]])
});

const SUPERSEDERS = ['hr_manager'];
type TeamRow = {
	readonly id: Id<'sys_team'>;
	readonly parent: Id<'sys_team'> | null;
	readonly policies: readonly string[];
};
const teamGraph = (ctx: Pick<VerdictCtx, 'query'>) =>
	ctx
		.query({ sys_team: { fields: ['id', 'parent', 'policies'], limit: 10000 } })
		.pipe(Effect.map(({ sys_team }): readonly TeamRow[] => sys_team.rows));
const holding = (teams: readonly TeamRow[], policies: readonly string[]) =>
	teams
		.filter((team) => team.policies.some((policy) => policies.includes(policy)))
		.map((team) => team.id);
/** Teams whose members see every company: HR. */
const GROUP_WIDE = ['hr_manager', 'hr_controller'];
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
	const byId = new Map(teams.map((team) => [team.id, team] as const));
	const wide = (team: TeamRow) => team.policies.some((policy) => GROUP_WIDE.includes(policy));
	const asked = (team: TeamRow) =>
		team.policies.some((policy) =>
			(policies ?? ['hr_controller', 'hr_manager', 'supervisor']).includes(policy)
		);
	// each of the member's teams, its ancestors up to the first that sees every company
	const chains = (ctx.actor.kind === 'member' ? ctx.actor.teams : []).map((start) => {
		const chain: TeamRow[] = [];
		const seen = new Set<string>([start]);
		let at = byId.get(start)?.parent ?? null;
		while (at !== null && !seen.has(at)) {
			seen.add(at);
			const team = byId.get(at);
			if (team === undefined) break;
			chain.push(team);
			if (wide(team) && asked(team)) break;
			at = team.parent;
		}
		return chain;
	});
	const bound = [
		...new Set(
			chains.flatMap((chain) =>
				chain.filter((team) => !wide(team) && asked(team)).map((team) => team.id)
			)
		)
	];
	const ids = [...new Set(employmentIds)];
	// who of the teams that decide through their members, active, works in the stints' company today
	const members =
		bound.length === 0
			? new Map<string, Id<'sys_user'>[]>()
			: yield* membersAt(
					ctx,
					bound,
					ctx
						.query({
							employment: { where: { id: { in: ids } }, fields: ['entity_id'], limit: 10000 }
						})
						.pipe(Effect.map(({ employment }) => employment.rows.map((row) => row.entity_id)))
				);
	const found = { teams: new Set<Id<'sys_team'>>(), users: new Set<Id<'sys_user'>>() };
	for (const chain of chains)
		for (const team of chain) {
			if (!asked(team)) continue;
			if (wide(team)) {
				found.teams.add(team.id);
				break;
			}
			const here = members.get(team.id) ?? [];
			for (const user of here) found.users.add(user);
			if (here.length > 0) break;
		}
	return { gate: gateOf([...found.teams], [...found.users]), teams };
});
/**
 * Each of these teams' active members who holds a stint in force today at one of these companies, by team. The
 * companies' read runs beside the members' own.
 */
const membersAt = Effect.fnUntraced(function* <E>(
	ctx: VerdictCtx,
	teamIds: readonly Id<'sys_team'>[],
	companies: Effect.Effect<readonly Id<'entity'>[], E>
) {
	const [entityIds, { sys_user }] = yield* Effect.all(
		[
			companies,
			ctx.query({
				sys_user: {
					where: { team: { in: teamIds }, active: { eq: true } },
					fields: ['team'],
					limit: 10000
				}
			})
		],
		{ concurrency: 'unbounded' }
	);
	const teamOf = new Map(sys_user.rows.map((user) => [user.id, user.team] as const));
	const members = new Map<string, Id<'sys_user'>[]>();
	if (teamOf.size === 0 || entityIds.length === 0) return members;
	const staff = yield* ctx.query({
		employment: {
			where: {
				entity_id: { in: [...new Set(entityIds)] },
				effective_range: { contains: ctx.today },
				employee_id: { is: { user_id: { in: [...teamOf.keys()] } } }
			},
			fields: ['employee_id'],
			limit: 10000,
			employee_id: { fields: ['user_id'] }
		}
	});
	for (const row of staff.employment.rows) {
		const user = row.employee_id?.user_id;
		const team = user == null ? undefined : teamOf.get(user);
		if (user == null || team == null) continue;
		members.set(team, [...(members.get(team) ?? []), user]);
	}
	return members;
});
/** One approval step's deciders: these teams and these people, or nobody. */
const gateOf = (teamIds: readonly Id<'sys_team'>[], userIds: readonly Id<'sys_user'>[]) =>
	Arr.isReadonlyArrayNonEmpty(teamIds)
		? Arr.isReadonlyArrayNonEmpty(userIds)
			? { teams: teamIds, users: userIds }
			: { teams: teamIds }
		: Arr.isReadonlyArrayNonEmpty(userIds)
			? { users: userIds }
			: null;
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
	const { employment } = yield* ctx.query({
		employment: {
			where: { id: { in: ids } },
			fields: ['entity_id'],
			entity_id: { fields: ['confidential'] },
			limit: 10000
		}
	});
	const company = employment.rows[0]?.entity_id;
	const singleCompany =
		company?.confidential === false &&
		employment.next === null &&
		employment.rows.length === ids.length &&
		employment.rows.every((row) => row.entity_id?.id === company.id);
	const { gate, teams } = yield* managersOf(
		ctx,
		employmentIds,
		singleCompany ? undefined : ['hr_manager']
	);
	if (gate === null) return yield* ctx.refuse('errors.no_manager');
	return ctx.approve({
		steps: [{ name: 'Manager review', ...gate }],
		superseded_by: holding(teams, SUPERSEDERS)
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
	if (!(yield* ownsScopedEmployments(ctx, 'employer', employmentIds)))
		return yield* ctx.refuse('errors.entity_not_assigned');
	const { gate, teams } = yield* managersOf(ctx, employmentIds, ['supervisor', 'hr_manager']);
	return ctx.approve({
		steps: [
			{
				name: 'Schedule approval',
				...(gate ?? { policy: 'hr_manager', no_approver: 'errors.no_approver' })
			}
		],
		superseded_by: holding(teams, SUPERSEDERS)
	});
});
/** A day of a closed month is HR's to correct: the next run pays, or takes back, what it changes. */
export const openDays = Effect.fn('policy.openDays')(function* (
	ctx: VerdictCtx,
	days: readonly Pick<Row<'roster_entry'>, 'employment_id' | 'work_date'>[]
) {
	const own = { employment_id: { in: [...new Set(days.map((day) => day.employment_id))] } };
	const { payroll_run } = yield* ctx.query({
		payroll_run: {
			where: { state: { eq: 'CLOSED' }, kind: { eq: 'ON_CYCLE' }, payslips: { some: own } },
			fields: ['salary_coverage'],
			limit: 10000,
			as_of: 'approved',
			pay_group_id: { fields: ['payment_schedule'] },
			payslips: { where: own, fields: ['employment_id'], limit: 10000 }
		}
	});
	const closed = payroll_run.rows.some(({ salary_coverage, pay_group_id, payslips }) => {
		const { from, to } = attendanceOf(jsonObject(pay_group_id?.payment_schedule), {
			from: salary_coverage.from,
			to: String(salary_coverage.to)
		});
		return days.some(
			(day) =>
				from <= day.work_date &&
				day.work_date <= to &&
				payslips.some(({ employment_id }) => employment_id === day.employment_id)
		);
	});
	if (closed) yield* ctx.refuse('errors.roster_day_priced');
});
/**
 * Narrow read-only scheduling grants scoped strictly to the signed-in member's own non-confidential legal entity.
 * Exposes zero other-employee profile PII (`employee_profile`), zero salary/rates (`contract_terms`), and zero payroll.
 */
export const SCHEDULE_READ_GRANTS = {
	entity: { outputs: { self_service: { where: OWN_NON_CONFIDENTIAL_ENTITY } } },
	employment: {
		outputs: {
			schedule: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } }
		}
	},
	shift_definition: {
		outputs: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	shift_pattern: {
		outputs: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	holiday: {
		outputs: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	leave_catalog_entry: {
		outputs: {
			kiosk: {
				where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY }, encashment: { eq: false } }
			}
		}
	},
	roster_entry: {
		outputs: {
			schedule: {
				where: { employment_id: { is: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
			}
		}
	}
} as const;
// A payment decision changes payroll. Read-only management never receives one.
const payrollPaymentReview = Effect.fnUntraced(function* (ctx: VerdictCtx) {
	const teams = yield* teamGraph(ctx);
	const gate = gateOf(holding(teams, SUPERSEDERS), []);
	if (gate === null) return yield* ctx.refuse('errors.no_approver');
	return ctx.approve({ steps: [{ name: 'Payroll payment approval', ...gate }] });
});

/**
 * HR's leave and claim verbs (within `scope`, when given): HR keys anyone's directly, and its own go to its manager
 * like anyone's.
 */
const keyedUnlessOwn = (scope: ScopeMode | null) =>
	writesBy<'employment_id', Id<'employment'>>('employment_id', (named) => ({
		verdict: function* (changes, ctx) {
			const ids = changes.flatMap((change) => named(change));
			if (scope !== null && !(yield* ownsScopedEmployments(ctx, scope, ids)))
				return yield* ctx.refuse('errors.entity_not_assigned');
			return (yield* ownStints(ctx, ids)) > 0 ? yield* requestReview(ctx, ids) : ctx.allow();
		}
	}));

const READ = { outputs: { default: {} } } as const;
const HISTORY = { outputs: { default: { history: true } } } as const;
export const READ_ALL = {
	entity: { outputs: { default: { history: true }, self_service: {} } },
	entity_hr_controller: READ,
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
	tax_filing: READ,
	tax_certificate: { outputs: { default: {}, personal: { where: OWN_EMPLOYMENT } } },
	obligation: HISTORY,
	sys_team: READ,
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
/** A person closes a run, or reopens it. Only its automation works it out. */
const CLOSE_OR_REOPEN = {
	fields: ['state'],
	moves: { state: ['DRAFT->CLOSED', 'CLOSED->PREPARING'] }
} as const;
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
	leave_catalog_entry: {
		...READ_ALL.leave_catalog_entry,
		...keyedUnlessOwn(null)
	},
	// slots are written through their leave, which checks the balance and posts to the ledger
	leave_catalog_entry_day: READ,
	claim_catalog_entry: {
		...READ_ALL.claim_catalog_entry,
		...keyedUnlessOwn(null)
	},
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
		update: CLOSE_OR_REOPEN,
		delete: {}
	},
	tax_filing: { ...READ_ALL.tax_filing, create: {}, update: {} },
	tax_certificate: { ...READ_ALL.tax_certificate, create: {} },
	obligation: { ...READ_ALL.obligation, create: {}, update: { moves: 'all' }, delete: {} }
} as const;
// Personnel jobs operating across the entire workspace are for the HR manager.
// The annual notice checks its caller's companies, the leave form's call its caller against the person. Research has
// no personnel grants. The tax figures take nothing from their caller and answer nothing.
export const SCOPED_STARTS = [
	'statutory_research',
	'annual_particulars_notice',
	'leave_days',
	'tax_figures'
] as const;
export const PAYROLL_STARTS = [
	...SCOPED_STARTS,
	'ledger',
	'contract_renewal',
	'late_notice'
] as const;

type EntityWhere = typeof NON_CONFIDENTIAL_ENTITY | typeof ASSIGNED_ENTITY;

/**
 * Strictly entity-scoped read grants across every HR/payroll model, including nested `employment` relation
 * filters on `employee_profile`, `employment`, `dependant`, `employee_balance` and `payslip`
 * so cross-entity transfers never leak confidential or unassigned stints/salaries.
 */
export const scopedReadGrants = <W extends EntityWhere>(entityWhere: W) => {
	const byEntity = { entity_id: { is: entityWhere } } as const;
	const byEmployment = { employment_id: { is: byEntity } } as const;
	const wholePerson = {
		or: [
			{ employment: { some: byEntity, none: { not: byEntity } } },
			{ created_by: { eq: { var: 'actor.id' } }, employment: { none: {} } }
		]
	} as const;
	// A shared profile includes current bank, identity and family details. Even a former
	// stint must not grant access when a confidential employer is outside the reader's scope.
	const scopedPerson = {
		or: [
			{
				employment: {
					some: byEntity,
					none: { entity_id: { is: { confidential: { eq: true }, not: entityWhere } } }
				}
			},
			{ created_by: { eq: { var: 'actor.id' } }, employment: { none: {} } }
		]
	} as const;
	const byPerson = { employee_id: { is: wholePerson } } as const;
	const profile = { where: scopedPerson, employment: { where: byEntity } } as const;
	const personal = { ...profile, dependants: { where: byPerson } } as const;
	// A member must be able to see both the company and every person linked by a task.
	const taskScope = {
		...byEntity,
		and: [
			{ or: [{ employee_id: { is_null: true } }, byPerson] },
			{ or: [{ employment_id: { is_null: true } }, byEmployment] }
		]
	} as const;
	const entityOut = { default: { history: true, where: byEntity } } as const;
	const empOut = { default: { history: true, where: byEmployment } } as const;
	// Each named output owns its entire relation tree, including the path back through a contract.
	const datedOut = {
		default: { ...empOut.default, employment_id: { employee_id: profile } }
	} as const;
	return {
		jurisdiction: READ_ALL.jurisdiction,
		jurisdiction_change: READ_ALL.jurisdiction_change,
		statutory_finding: READ_ALL.statutory_finding,
		statutory_source: READ_ALL.statutory_source,
		entity: {
			outputs: {
				default: {
					history: true,
					where: entityWhere,
					employment: { employee_id: { where: scopedPerson } }
				},
				self_service: { where: entityWhere }
			}
		},
		entity_hr_controller: { outputs: { default: { where: byEntity } } },
		entity_change: { outputs: entityOut },
		pay_group: { outputs: entityOut },
		holiday: { outputs: entityOut },
		shift_definition: { outputs: entityOut },
		shift_pattern: { outputs: entityOut },
		work_event: { outputs: entityOut },
		workplace_case_catalog_entry: { outputs: entityOut },
		tax_filing: {
			outputs: {
				default: {
					where: {
						...byEntity,
						or: [{ partner_id: { is_null: true } }, { partner_id: { is: entityWhere } }]
					}
				}
			}
		},
		tax_certificate: {
			outputs: {
				default: {
					where: {
						...byEntity,
						...byPerson,
						filing_id: {
							is: {
								...byEntity,
								or: [{ partner_id: { is_null: true } }, { partner_id: { is: entityWhere } }]
							}
						}
					}
				},
				personal: { where: OWN_EMPLOYMENT }
			}
		},
		obligation: { outputs: { default: { where: taskScope } } },
		employee_profile: {
			outputs: {
				default: {
					history: true,
					...personal
				}
			}
		},
		employment: {
			outputs: {
				default: {
					history: true,
					where: byEntity,
					employee_id: personal
				}
			}
		},
		contract_terms: { outputs: datedOut },
		statutory_parameters: { outputs: datedOut },
		dependant: {
			outputs: {
				default: {
					history: true,
					where: byPerson,
					employee_id: { employment: { where: byEntity } }
				}
			}
		},
		employee_balance: {
			outputs: {
				default: {
					where: byPerson,
					employee_id: { employment: { where: byEntity } }
				}
			}
		},
		ledger_entry: { outputs: { default: { where: { balance_id: { is: byPerson } } } } },
		leave_catalog_entry: { outputs: empOut },
		leave_catalog_entry_day: {
			outputs: { default: { where: { leave_entry_id: { is: byEmployment } } } }
		},
		claim_catalog_entry: { outputs: empOut },
		adhoc_catalog_entry: { outputs: empOut },
		loan_catalog_entry: { outputs: empOut },
		loan_catalog_entry_repayment: { outputs: empOut },
		roster_entry: { outputs: empOut },
		payroll_run: { outputs: entityOut },
		payslip: {
			outputs: {
				default: {
					history: true,
					where: byEntity,
					employment_id: { employee_id: { where: scopedPerson } },
					employee_id: profile
				}
			}
		}
	} as const;
};

/**
 * Strictly entity-scoped HR read + write grants shared by `hr_controller` (all non-confidential entities)
 * and `entity_hr_controller` (explicitly assigned entities only).
 * Neither role can toggle `entity.confidential`, or modify `entity_hr_controller`.
 */
export const scopedHrGrants = <W extends EntityWhere>(
	entityWhere: W,
	mode: ScopeMode,
	options: { readonly allowEntityCreate: boolean }
) => {
	const reads = scopedReadGrants(entityWhere);
	/** A write is refused whole unless the scope holds every row it names. */
	const within =
		<I>(held: Owns<I>): Judge<I> =>
		(named) => ({
			verdict: function* (changes, ctx) {
				return (yield* held(
					ctx,
					mode,
					changes.flatMap((change) => named(change))
				))
					? ctx.allow()
					: yield* ctx.refuse('errors.entity_not_assigned');
			}
		});
	const companies = within(ownsScopedEntities);
	const people = within(ownsScopedEmployees);
	const byCompany = writesBy('entity_id', companies);
	const byStint = writesBy('employment_id', within(ownsScopedEmployments));
	type Filed = {
		readonly entity_id: Id<'entity'>;
		readonly partner_id?: Id<'entity'> | null;
	};
	const filers = ({ entity_id, partner_id }: Filed) =>
		partner_id ? [entity_id, partner_id] : [entity_id];
	return {
		...reads,
		entity: {
			...reads.entity,
			...(options.allowEntityCreate ? { create: { fields: NON_CONFIDENTIAL_ENTITY_FIELDS } } : {}),
			update: {
				fields: NON_CONFIDENTIAL_ENTITY_FIELDS,
				...companies(({ before }: Before<'id', Id<'entity'>>) => [before.id])
			}
		},
		entity_change: { ...reads.entity_change, ...byCompany },
		pay_group: { ...reads.pay_group, create: byCompany.create, update: byCompany.update },
		holiday: { ...reads.holiday, ...byCompany },
		shift_definition: { ...reads.shift_definition, ...byCompany },
		shift_pattern: { ...reads.shift_pattern, ...byCompany },
		work_event: { ...reads.work_event, ...byCompany },
		workplace_case_catalog_entry: {
			...reads.workplace_case_catalog_entry,
			create: byCompany.create,
			update: byCompany.update
		},
		tax_filing: {
			...reads.tax_filing,
			create: companies(({ set }: { readonly set: Filed }) => filers(set)),
			update: companies(({ before }: { readonly before: Filed }) => filers(before))
		},
		tax_certificate: {
			...reads.tax_certificate,
			create: {
				verdict: function* (
					changes: readonly {
						readonly set: {
							readonly entity_id: Id<'entity'>;
							readonly filing_id: Id<'tax_filing'>;
						};
					}[],
					ctx: VerdictCtx
				) {
					const { tax_filing } = yield* ctx.query({
						tax_filing: {
							where: { id: { in: changes.map((c) => c.set.filing_id) } },
							fields: ['entity_id', 'partner_id'],
							limit: 10000
						}
					});
					const held = tax_filing.rows;
					return changes.every((c) => held.some((f) => f.id === c.set.filing_id)) &&
						(yield* ownsScopedEntities(ctx, mode, [
							...changes.map((c) => c.set.entity_id),
							...held.flatMap((f) => filers(f))
						]))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		obligation: {
			...reads.obligation,
			...byCompany,
			update: { moves: 'all' as const, ...byCompany.update }
		},
		employee_profile: {
			...reads.employee_profile,
			create: {
				verdict: function* (_changes: readonly unknown[], ctx: VerdictCtx) {
					if (mode === 'non_confidential') return ctx.allow();
					const scope = scopeWhere(ctx, mode);
					if (scope === null) return yield* ctx.refuse('errors.entity_not_assigned');
					const { entity } = yield* ctx.query({
						entity: { where: scope, fields: ['id'], limit: 1 }
					});
					return entity.rows.length > 0
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			update: people(({ before }: Before<'id', Id<'employee_profile'>>) => [before.id])
		},
		employment: { ...reads.employment, ...byCompany },
		contract_terms: { ...reads.contract_terms, ...byStint },
		statutory_parameters: { ...reads.statutory_parameters, ...byStint },
		dependant: { ...reads.dependant, ...writesBy('employee_id', people) },
		employee_balance: {
			...reads.employee_balance,
			update: {
				fields: ['kept_from'] as const,
				...writesBy('id', within(ownsScopedBalances)).update
			}
		},
		ledger_entry: {
			...reads.ledger_entry,
			create: writesBy('balance_id', within(ownsScopedBalances)).create
		},
		leave_catalog_entry: { ...reads.leave_catalog_entry, ...keyedUnlessOwn(mode) },
		claim_catalog_entry: { ...reads.claim_catalog_entry, ...keyedUnlessOwn(mode) },
		adhoc_catalog_entry: { ...reads.adhoc_catalog_entry, ...byStint },
		loan_catalog_entry: { ...reads.loan_catalog_entry, ...byStint },
		loan_catalog_entry_repayment: { ...reads.loan_catalog_entry_repayment, ...byStint },
		roster_entry: { ...reads.roster_entry, ...byStint },
		payroll_run: {
			...reads.payroll_run,
			...byCompany,
			update: {
				...CLOSE_OR_REOPEN,
				verdict: function* (
					changes: readonly Before<'entity_id', Id<'entity'>>[],
					ctx: VerdictCtx
				) {
					const entityIds = changes.map(({ before }) => before.entity_id);
					if (!(yield* ownsScopedEntities(ctx, mode, entityIds)))
						return yield* ctx.refuse('errors.entity_not_assigned');
					return yield* payrollPaymentReview(ctx);
				}
			}
		}
	} as const;
};
