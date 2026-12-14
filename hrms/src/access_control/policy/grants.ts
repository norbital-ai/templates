import { type Clock, type Id, type PolicyCtx, type WorkspaceQuery } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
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
	'bank',
	'source_reference',
	'late_notice_minutes',
	'late_notice_policies'
] as const;

type VerdictQuery = Pick<Clock, 'actor' | 'today'> & { readonly query: WorkspaceQuery['query'] };
type ScopeMode = 'non_confidential' | 'assigned';

export const ownsEmployments = Effect.fn('policy.ownsEmployments')(function* (
	ctx: VerdictQuery,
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

/** Whether every target employment belongs to a non-confidential entity where the signed-in member is employed. */
export const ownsEntityEmployments = Effect.fn('policy.ownsEntityEmployments')(function* (
	ctx: VerdictQuery,
	values: readonly (Id<'employment'> | null | undefined)[]
) {
	if (ctx.actor.kind !== 'member' || values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const [mine, targets] = yield* Effect.all([
		ctx.query({
			employment: {
				where: {
					employee_id: { is: { user_id: { eq: ctx.actor.id } } },
					effective_range: { contains: ctx.today }
				},
				fields: ['entity_id'],
				limit: 10000,
				entity_id: { fields: ['confidential'] }
			}
		}),
		ctx.query({
			employment: {
				where: { id: { in: ids } },
				fields: ['entity_id'],
				limit: 10000,
				entity_id: { fields: ['confidential'] }
			}
		})
	]);
	const myEntities = new Set(
		mine.employment.rows.flatMap((row) =>
			row.entity_id?.confidential === false ? [row.entity_id.id] : []
		)
	);
	return (
		myEntities.size > 0 &&
		targets.employment.next === null &&
		targets.employment.rows.length === ids.length &&
		targets.employment.rows.every(
			(row) => row.entity_id?.confidential === false && myEntities.has(row.entity_id.id)
		)
	);
});

/** Entities explicitly assigned to the current member via `entity_hr_controller`. */
const assignedEntityIds = Effect.fn('policy.assignedEntityIds')(function* (ctx: VerdictQuery) {
	if (ctx.actor.kind !== 'member') return new Set<Id<'entity'>>();
	const { entity } = yield* ctx.query({
		entity: {
			where: {
				hr_controllers: { some: { user_id: { eq: ctx.actor.id } } }
			},
			fields: ['id'],
			limit: 10000
		}
	});
	return new Set(entity.rows.map((row) => row.id));
});

const allowedInScope = (
	entityId: Id<'entity'>,
	confidential: boolean,
	assigned: ReadonlySet<Id<'entity'>> | null
): boolean => (assigned === null ? !confidential : assigned.has(entityId));

const scopeSet = (ctx: VerdictQuery, mode: ScopeMode) =>
	mode === 'assigned'
		? assignedEntityIds(ctx)
		: Effect.succeed<ReadonlySet<Id<'entity'>> | null>(null);

const ownsScopedEntities = Effect.fn('policy.ownsScopedEntities')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'entity'> | null | undefined)[]
) {
	if (values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const [assigned, got] = yield* Effect.all(
		[
			scopeSet(ctx, mode),
			ctx.query({
				entity: { where: { id: { in: ids } }, fields: ['id', 'confidential'], limit: 10000 }
			})
		],
		{ concurrency: 'unbounded' }
	);
	return (
		(assigned === null || assigned.size > 0) &&
		got.entity.next === null &&
		got.entity.rows.length === ids.length &&
		got.entity.rows.every((row) => allowedInScope(row.id, row.confidential, assigned))
	);
});

const ownsScopedEmployments = Effect.fn('policy.ownsScopedEmployments')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'employment'> | null | undefined)[]
) {
	if (values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const [assigned, got] = yield* Effect.all(
		[
			scopeSet(ctx, mode),
			ctx.query({
				employment: {
					where: { id: { in: ids } },
					fields: ['entity_id'],
					limit: 10000,
					entity_id: { fields: ['confidential'] }
				}
			})
		],
		{ concurrency: 'unbounded' }
	);
	return (
		got.employment.next === null &&
		got.employment.rows.length === ids.length &&
		got.employment.rows.every(
			({ entity_id: entity }) =>
				entity != null && allowedInScope(entity.id, entity.confidential, assigned)
		)
	);
});

const ownsScopedEmployees = Effect.fn('policy.ownsScopedEmployees')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'employee_profile'> | null | undefined)[]
) {
	if (ctx.actor.kind !== 'member' || values.some((v) => v == null)) return false;
	const actorId = ctx.actor.id;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const [assigned, got] = yield* Effect.all(
		[
			scopeSet(ctx, mode),
			ctx.query({
				employee_profile: {
					where: { id: { in: ids } },
					fields: ['created_by'],
					limit: 10000,
					employment: { fields: ['entity_id'], entity_id: { fields: ['confidential'] } }
				}
			})
		],
		{ concurrency: 'unbounded' }
	);
	if (
		(assigned !== null && assigned.size === 0) ||
		got.employee_profile.next !== null ||
		got.employee_profile.rows.length !== ids.length
	)
		return false;
	return got.employee_profile.rows.every((row) => {
		if (row.employment.length === 0) return row.created_by === actorId;
		return row.employment.every(
			({ entity_id: entity }) =>
				entity != null && allowedInScope(entity.id, entity.confidential, assigned)
		);
	});
});

const ownsScopedBalances = Effect.fn('policy.ownsScopedBalances')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'employee_balance'> | null | undefined)[]
) {
	if (values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const [assigned, got] = yield* Effect.all(
		[
			scopeSet(ctx, mode),
			ctx.query({
				employee_balance: {
					where: { id: { in: ids } },
					fields: ['employee_id'],
					limit: 10000,
					employee_id: {
						fields: ['name'],
						employment: { fields: ['entity_id'] }
					}
				}
			})
		],
		{ concurrency: 'unbounded' }
	);
	if (
		(assigned !== null && assigned.size === 0) ||
		got.employee_balance.next !== null ||
		got.employee_balance.rows.length !== ids.length
	)
		return false;
	const entityIds = [
		...new Set(
			got.employee_balance.rows.flatMap((row) =>
				(row.employee_id?.employment ?? []).map((s) => s.entity_id)
			)
		)
	];
	if (entityIds.length === 0) return false;
	const ent = yield* ctx.query({
		entity: { where: { id: { in: entityIds } }, fields: ['id', 'confidential'], limit: 10000 }
	});
	const confidentialByEntity = new Map(ent.entity.rows.map((row) => [row.id, row.confidential]));
	return got.employee_balance.rows.every((row) => {
		const stints = row.employee_id?.employment ?? [];
		if (stints.length === 0) return false;
		return stints.every((stint) =>
			allowedInScope(stint.entity_id, confidentialByEntity.get(stint.entity_id) ?? true, assigned)
		);
	});
});

/** The companies a scope writes in, as a filter: ordinary companies or those assigned explicitly. */
const scopeWhere = (ctx: VerdictQuery, mode: ScopeMode) =>
	mode === 'non_confidential'
		? NON_CONFIDENTIAL_ENTITY
		: ctx.actor.kind === 'member'
			? {
					hr_controllers: { some: { user_id: { eq: ctx.actor.id } } }
				}
			: null;

// what a company holds is read from the company, so its scope and the rows named are one read
const ownsScopedPayGroups = Effect.fn('policy.ownsScopedPayGroups')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'pay_group'> | null | undefined)[]
) {
	if (values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const scope = scopeWhere(ctx, mode);
	if (scope === null) return false;
	const { entity } = yield* ctx.query({
		entity: {
			where: { ...scope, pay_groups: { some: { id: { in: ids } } } },
			fields: ['id'],
			limit: 10000,
			pay_groups: { where: { id: { in: ids } }, fields: ['id'], limit: 10000 }
		}
	});
	return entity.rows.flatMap((row) => row.pay_groups).length === ids.length;
});

const ownsScopedLeaves = Effect.fn('policy.ownsScopedLeaves')(function* (
	ctx: VerdictQuery,
	mode: ScopeMode,
	values: readonly (Id<'leave_catalog_entry'> | null | undefined)[]
) {
	if (values.some((v) => v == null)) return false;
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ids.length === 0) return true;
	const scope = scopeWhere(ctx, mode);
	if (scope === null) return false;
	const named = { leave_catalog_entry: { some: { id: { in: ids } } } };
	const { entity } = yield* ctx.query({
		entity: {
			where: { ...scope, employment: { some: named } },
			fields: ['id'],
			limit: 10000,
			employment: {
				where: named,
				fields: ['id'],
				limit: 10000,
				leave_catalog_entry: { where: { id: { in: ids } }, fields: ['id'], limit: 10000 }
			}
		}
	});
	return (
		entity.rows.flatMap((row) => row.employment.flatMap((stint) => stint.leave_catalog_entry))
			.length === ids.length
	);
});

const SUPERSEDERS = ['hr_manager'];
type TeamRow = {
	readonly id: Id<'sys_team'>;
	readonly parent: Id<'sys_team'> | null;
	readonly policies: readonly string[];
};
const teamGraph = (ctx: Pick<WorkspaceQuery, 'query'>) =>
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
const managersOf = Effect.fnUntraced(function* <M, V extends 'create' | 'update' | 'delete'>(
	ctx: PolicyCtx<M, V>,
	employmentIds: readonly (Id<'employment'> | null | undefined)[],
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
	const ids = [...new Set(employmentIds.flatMap((id) => (id == null ? [] : [id])))];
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
const membersAt = Effect.fnUntraced(function* <M, V extends 'create' | 'update' | 'delete', E>(
	ctx: PolicyCtx<M, V>,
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
 * of the team they sit in, through its members in the requester's company (see `managersOf`); an HR manager may decide in its place. With no manager the request is refused. Confidential and
 * cross-company requests may be reviewed only by an HR manager.
 */
export const requestReview = Effect.fnUntraced(function* <
	M,
	V extends 'create' | 'update' | 'delete'
>(ctx: PolicyCtx<M, V>, employmentIds: readonly (Id<'employment'> | null | undefined)[]) {
	// A decision grants temporary access to the entire request, including pre-transfer rows.
	const ids = [...new Set(employmentIds.flatMap((id) => (id == null ? [] : [id])))];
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
 * Supervisor in the same company, otherwise HR Manager. Its caller holds the stints to the member's own non-confidential company.
 */
export const scheduleReview = Effect.fnUntraced(function* <
	M,
	V extends 'create' | 'update' | 'delete'
>(ctx: PolicyCtx<M, V>, employmentIds: readonly (Id<'employment'> | null | undefined)[] = []) {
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
/**
 * Narrow read-only scheduling grants scoped strictly to the signed-in member's own non-confidential legal entity.
 * Exposes zero other-employee profile PII (`employee_profile`), zero salary/rates (`contract_terms`), and zero payroll.
 */
export const SCHEDULE_READ_GRANTS = {
	entity: { outputs: { self_service: { where: OWN_NON_CONFIDENTIAL_ENTITY } } },
	jurisdiction: { outputs: { kiosk: {} } },
	employment: {
		outputs: {
			schedule: {
				where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } },
				// A dated lock indicator for the board, never the payroll run reference.
				roster_entry: { where: { payroll_run_id: { is_null: false } } }
			}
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
const payrollPaymentReview = Effect.fnUntraced(function* <
	M,
	V extends 'create' | 'update' | 'delete'
>(ctx: PolicyCtx<M, V>) {
	const teams = yield* teamGraph(ctx);
	const gate = gateOf(holding(teams, SUPERSEDERS), []);
	if (gate === null) return yield* ctx.refuse('errors.no_approver');
	return ctx.approve({ steps: [{ name: 'Payroll payment approval', ...gate }] });
});

/** Whether any of these stints is the signed-in member's own. */
const ownsAnyEmployment = Effect.fn('policy.ownsAnyEmployment')(function* (
	ctx: VerdictQuery,
	values: readonly (Id<'employment'> | null | undefined)[]
) {
	const ids = [...new Set(values.flatMap((v) => (v == null ? [] : [v])))];
	if (ctx.actor.kind !== 'member' || ids.length === 0) return false;
	const { employment } = yield* ctx.query({
		employment: {
			where: { id: { in: ids }, employee_id: { is: { user_id: { eq: ctx.actor.id } } } },
			fields: ['id'],
			limit: 1
		}
	});
	return employment.rows.length > 0;
});
/**
 * HR's leave and claim verbs (within `scope`, when given): HR keys anyone's directly, and its own go to its manager
 * like anyone's.
 */
const keyedUnlessOwn = <M>(scope: ScopeMode | null) => {
	const decide = Effect.fnUntraced(function* <V extends 'create' | 'update' | 'delete'>(
		ctx: PolicyCtx<M, V>,
		scoped: readonly Id<'employment'>[],
		touched: readonly Id<'employment'>[]
	) {
		if (scope !== null && !(yield* ownsScopedEmployments(ctx, scope, scoped)))
			return yield* ctx.refuse('errors.entity_not_assigned');
		return (yield* ownsAnyEmployment(ctx, touched))
			? yield* requestReview(ctx, touched)
			: ctx.allow();
	});
	return {
		create: {
			verdict: function* (
				changes: readonly { readonly set: { readonly employment_id: Id<'employment'> } }[],
				ctx: PolicyCtx<M, 'create'>
			) {
				const ids = changes.map(({ set }) => set.employment_id);
				return yield* decide(ctx, ids, ids);
			}
		},
		update: {
			verdict: function* (
				changes: readonly {
					readonly before: { readonly employment_id: Id<'employment'> };
					readonly after: { readonly employment_id: Id<'employment'> };
				}[],
				ctx: PolicyCtx<M, 'update'>
			) {
				const touched = changes.flatMap(({ before, after }) => [
					before.employment_id,
					after.employment_id
				]);
				return yield* decide(ctx, touched, touched);
			}
		},
		delete: {
			verdict: function* (
				changes: readonly { readonly before: { readonly employment_id: Id<'employment'> } }[],
				ctx: PolicyCtx<M, 'delete'>
			) {
				const ids = changes.map(({ before }) => before.employment_id);
				return yield* decide(ctx, ids, ids);
			}
		}
	};
};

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
	pay_amendment: READ,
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
		...keyedUnlessOwn<'leave_catalog_entry'>(null)
	},
	// slots are written through their leave, which checks the balance and posts to the ledger
	leave_catalog_entry_day: { ...READ, update: {} },
	claim_catalog_entry: {
		...READ_ALL.claim_catalog_entry,
		...keyedUnlessOwn<'claim_catalog_entry'>(null)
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
		update: { moves: 'all' },
		delete: {}
	},
	// a run takes the rows it carries: the update is that seal, as it is for a leave slot
	pay_amendment: { ...READ, update: {} },
	tax_filing: { ...READ_ALL.tax_filing, create: {}, update: {} },
	tax_certificate: { ...READ_ALL.tax_certificate, create: {} },
	obligation: { ...READ_ALL.obligation, create: {}, update: { moves: 'all' }, delete: {} }
} as const;
// Personnel jobs operating across the entire workspace are for the HR manager.
// The annual notice checks its caller's companies. Research has no personnel grants.
export const SCOPED_STARTS = ['statutory_research', 'annual_particulars_notice'] as const;
export const PAYROLL_STARTS = [
	...SCOPED_STARTS,
	'ledger',
	'contract_renewal',
	'late_notice'
] as const;

type EntityWhere = typeof NON_CONFIDENTIAL_ENTITY | typeof ASSIGNED_ENTITY;

/**
 * Strictly entity-scoped read grants across every HR/payroll model, including nested `employment` relation
 * filters on `employee_profile`, `employment`, `dependant`, `employee_balance`, `payslip`, and `pay_amendment`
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
		},
		pay_amendment: {
			outputs: {
				default: {
					where: { pay_group_id: { is: byEntity } },
					employee_id: { employment: { where: byEntity } }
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
	const guardCreateEntity = <M>() => ({
		verdict: function* (
			changes: readonly { readonly set: { readonly entity_id: Id<'entity'> } }[],
			ctx: PolicyCtx<M, 'create'>
		) {
			return (yield* ownsScopedEntities(
				ctx,
				mode,
				changes.map(({ set }) => set.entity_id)
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	// a row moved to another company is that company's too: an update holds both sides
	const guardChangedEntity = <M>() => ({
		verdict: function* (
			changes: readonly {
				readonly before: { readonly entity_id: Id<'entity'> };
				readonly after: { readonly entity_id: Id<'entity'> };
			}[],
			ctx: PolicyCtx<M, 'update'>
		) {
			return (yield* ownsScopedEntities(
				ctx,
				mode,
				changes.flatMap(({ before, after }) => [before.entity_id, after.entity_id])
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	const guardBeforeEntity = <M>() => ({
		verdict: function* (
			changes: readonly { readonly before: { readonly entity_id: Id<'entity'> } }[],
			ctx: PolicyCtx<M, 'delete'>
		) {
			return (yield* ownsScopedEntities(
				ctx,
				mode,
				changes.map(({ before }) => before.entity_id)
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	const guardCreateEmployment = <M>() => ({
		verdict: function* (
			changes: readonly { readonly set: { readonly employment_id: Id<'employment'> } }[],
			ctx: PolicyCtx<M, 'create'>
		) {
			return (yield* ownsScopedEmployments(
				ctx,
				mode,
				changes.map(({ set }) => set.employment_id)
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	const guardChangedEmployment = <M>() => ({
		verdict: function* (
			changes: readonly {
				readonly before: { readonly employment_id: Id<'employment'> };
				readonly after: { readonly employment_id: Id<'employment'> };
			}[],
			ctx: PolicyCtx<M, 'update'>
		) {
			return (yield* ownsScopedEmployments(
				ctx,
				mode,
				changes.flatMap(({ before, after }) => [before.employment_id, after.employment_id])
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	const guardBeforeEmployment = <M>() => ({
		verdict: function* (
			changes: readonly { readonly before: { readonly employment_id: Id<'employment'> } }[],
			ctx: PolicyCtx<M, 'delete'>
		) {
			return (yield* ownsScopedEmployments(
				ctx,
				mode,
				changes.map(({ before }) => before.employment_id)
			))
				? ctx.allow()
				: yield* ctx.refuse('errors.entity_not_assigned');
		}
	});
	const entityCrud = <M>() => ({
		create: guardCreateEntity<M>(),
		update: guardChangedEntity<M>(),
		delete: guardBeforeEntity<M>()
	});
	const employmentCrud = <M>() => ({
		create: guardCreateEmployment<M>(),
		update: guardChangedEmployment<M>(),
		delete: guardBeforeEmployment<M>()
	});
	return {
		...reads,
		entity: {
			...reads.entity,
			...(options.allowEntityCreate ? { create: { fields: NON_CONFIDENTIAL_ENTITY_FIELDS } } : {}),
			update: {
				fields: NON_CONFIDENTIAL_ENTITY_FIELDS,
				verdict: function* (
					changes: readonly { readonly before: { readonly id: Id<'entity'> } }[],
					ctx: PolicyCtx<'entity', 'update'>
				) {
					return (yield* ownsScopedEntities(
						ctx,
						mode,
						changes.map(({ before }) => before.id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		entity_change: { ...reads.entity_change, ...entityCrud<'entity_change'>() },
		pay_group: {
			...reads.pay_group,
			create: guardCreateEntity<'pay_group'>(),
			update: guardChangedEntity<'pay_group'>()
		},
		holiday: { ...reads.holiday, ...entityCrud<'holiday'>() },
		shift_definition: { ...reads.shift_definition, ...entityCrud<'shift_definition'>() },
		shift_pattern: { ...reads.shift_pattern, ...entityCrud<'shift_pattern'>() },
		work_event: { ...reads.work_event, ...entityCrud<'work_event'>() },
		workplace_case_catalog_entry: {
			...reads.workplace_case_catalog_entry,
			create: guardCreateEntity<'workplace_case_catalog_entry'>(),
			update: guardChangedEntity<'workplace_case_catalog_entry'>()
		},
		tax_filing: {
			...reads.tax_filing,
			create: {
				verdict: function* (
					changes: readonly {
						readonly set: {
							readonly entity_id: Id<'entity'>;
							readonly partner_id?: Id<'entity'> | null;
						};
					}[],
					ctx: PolicyCtx<'tax_filing', 'create'>
				) {
					return (yield* ownsScopedEntities(
						ctx,
						mode,
						changes.flatMap((c) =>
							c.set.partner_id ? [c.set.entity_id, c.set.partner_id] : [c.set.entity_id]
						)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			update: {
				verdict: function* (
					changes: readonly {
						readonly before: {
							readonly entity_id: Id<'entity'>;
							readonly partner_id?: Id<'entity'> | null;
						};
					}[],
					ctx: PolicyCtx<'tax_filing', 'update'>
				) {
					return (yield* ownsScopedEntities(
						ctx,
						mode,
						changes.flatMap((c) =>
							c.before.partner_id ? [c.before.entity_id, c.before.partner_id] : [c.before.entity_id]
						)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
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
					ctx: PolicyCtx<'tax_certificate', 'create'>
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
							...held.flatMap((f) => (f.partner_id ? [f.entity_id, f.partner_id] : [f.entity_id]))
						]))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		obligation: {
			...reads.obligation,
			create: guardCreateEntity<'obligation'>(),
			update: {
				moves: 'all' as const,
				...guardChangedEntity<'obligation'>()
			},
			delete: guardBeforeEntity<'obligation'>()
		},
		employee_profile: {
			...reads.employee_profile,
			create: {
				verdict: function* (
					_changes: readonly unknown[],
					ctx: PolicyCtx<'employee_profile', 'create'>
				) {
					if (mode === 'non_confidential') return ctx.allow();
					return (yield* assignedEntityIds(ctx)).size > 0
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			update: {
				verdict: function* (
					changes: readonly { readonly before: { readonly id: Id<'employee_profile'> } }[],
					ctx: PolicyCtx<'employee_profile', 'update'>
				) {
					return (yield* ownsScopedEmployees(
						ctx,
						mode,
						changes.map(({ before }) => before.id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		employment: {
			...reads.employment,
			create: guardCreateEntity<'employment'>(),
			update: {
				verdict: function* (
					changes: readonly {
						readonly before: { readonly entity_id: Id<'entity'> };
						readonly after: { readonly entity_id: Id<'entity'> };
					}[],
					ctx: PolicyCtx<'employment', 'update'>
				) {
					return (yield* ownsScopedEntities(
						ctx,
						mode,
						changes.flatMap(({ before, after }) => [before.entity_id, after.entity_id])
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			delete: guardBeforeEntity<'employment'>()
		},
		contract_terms: { ...reads.contract_terms, ...employmentCrud<'contract_terms'>() },
		statutory_parameters: {
			...reads.statutory_parameters,
			...employmentCrud<'statutory_parameters'>()
		},
		dependant: {
			...reads.dependant,
			create: {
				verdict: function* (
					changes: readonly { readonly set: { readonly employee_id: Id<'employee_profile'> } }[],
					ctx: PolicyCtx<'dependant', 'create'>
				) {
					return (yield* ownsScopedEmployees(
						ctx,
						mode,
						changes.map(({ set }) => set.employee_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			update: {
				verdict: function* (
					changes: readonly { readonly before: { readonly employee_id: Id<'employee_profile'> } }[],
					ctx: PolicyCtx<'dependant', 'update'>
				) {
					return (yield* ownsScopedEmployees(
						ctx,
						mode,
						changes.map(({ before }) => before.employee_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			},
			delete: {
				verdict: function* (
					changes: readonly { readonly before: { readonly employee_id: Id<'employee_profile'> } }[],
					ctx: PolicyCtx<'dependant', 'delete'>
				) {
					return (yield* ownsScopedEmployees(
						ctx,
						mode,
						changes.map(({ before }) => before.employee_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		ledger_entry: {
			...reads.ledger_entry,
			create: {
				verdict: function* (
					changes: readonly { readonly set: { readonly balance_id: Id<'employee_balance'> } }[],
					ctx: PolicyCtx<'ledger_entry', 'create'>
				) {
					return (yield* ownsScopedBalances(
						ctx,
						mode,
						changes.map(({ set }) => set.balance_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		leave_catalog_entry: {
			...reads.leave_catalog_entry,
			...keyedUnlessOwn<'leave_catalog_entry'>(mode)
		},
		leave_catalog_entry_day: {
			...reads.leave_catalog_entry_day,
			update: {
				verdict: function* (
					changes: readonly {
						readonly before: { readonly leave_entry_id: Id<'leave_catalog_entry'> };
					}[],
					ctx: PolicyCtx<'leave_catalog_entry_day', 'update'>
				) {
					return (yield* ownsScopedLeaves(
						ctx,
						mode,
						changes.map(({ before }) => before.leave_entry_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		},
		claim_catalog_entry: {
			...reads.claim_catalog_entry,
			...keyedUnlessOwn<'claim_catalog_entry'>(mode)
		},
		adhoc_catalog_entry: {
			...reads.adhoc_catalog_entry,
			...employmentCrud<'adhoc_catalog_entry'>()
		},
		loan_catalog_entry: { ...reads.loan_catalog_entry, ...employmentCrud<'loan_catalog_entry'>() },
		loan_catalog_entry_repayment: {
			...reads.loan_catalog_entry_repayment,
			...employmentCrud<'loan_catalog_entry_repayment'>()
		},
		roster_entry: { ...reads.roster_entry, ...employmentCrud<'roster_entry'>() },
		payroll_run: {
			...reads.payroll_run,
			create: guardCreateEntity<'payroll_run'>(),
			update: {
				moves: 'all' as const,
				verdict: function* (
					changes: readonly {
						readonly before: { readonly entity_id: Id<'entity'> };
						readonly after: { readonly state: string };
					}[],
					ctx: PolicyCtx<'payroll_run', 'update'>
				) {
					const entityIds = changes.map(({ before }) => before.entity_id);
					if (!(yield* ownsScopedEntities(ctx, mode, entityIds)))
						return yield* ctx.refuse('errors.entity_not_assigned');
					const paying = changes.some(({ after }) => after.state === 'PAID');
					return paying ? yield* payrollPaymentReview(ctx) : ctx.allow();
				}
			},
			delete: guardBeforeEntity<'payroll_run'>()
		},
		pay_amendment: {
			...reads.pay_amendment,
			update: {
				verdict: function* (
					changes: readonly { readonly before: { readonly pay_group_id: Id<'pay_group'> } }[],
					ctx: PolicyCtx<'pay_amendment', 'update'>
				) {
					return (yield* ownsScopedPayGroups(
						ctx,
						mode,
						changes.map(({ before }) => before.pay_group_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.entity_not_assigned');
				}
			}
		}
	} as const;
};
