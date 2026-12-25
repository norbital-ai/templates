import type { Id, PolicyCtx, Row } from '@norbital-ai/fuselage';
import { Array as Arr, Effect } from 'effect';
import { attendanceOf } from '../../data/model/payroll_run/service/pay_cycle.js';
import { jsonObject } from '../../lib/foundation.js';
import { restOf } from '../../lib/reads.js';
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
/** Companies found by who controls them or works for them, neither of which they answer. */
const COMPANIES = {
	name: 'default',
	omit: ['changes', 'hr_controllers', 'pay_groups', 'shift_definition', 'employment']
} as const;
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

type TeamRow = {
	readonly id: Id<'sys_team'>;
	readonly parent: Id<'sys_team'> | null;
	readonly policies: readonly string[];
};
const teamGraph = (ctx: Pick<VerdictCtx, 'query'>) =>
	ctx.query
		.sys_team({ name: 'default', limit: 10000 })
		.pipe(Effect.map((sys_team): readonly TeamRow[] => sys_team.rows));
/** The teams that may decide in a manager's place: HR managers'. */
const superseders = (teams: readonly TeamRow[]) =>
	teams.filter((team) => team.policies.includes('hr_manager')).map((team) => team.id);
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
					ctx.query
						.employment({ name: 'kiosk', where: { id: { in: ids } }, limit: 10000 })
						.pipe(Effect.map((employment) => employment.rows.map((row) => row.entity_id)))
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
	const members = new Map<string, Id<'sys_user'>[]>();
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
	const employment = yield* ctx.query.employment({
		name: 'member',
		where: { id: { in: ids } },
		limit: 10000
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
		return yield* ctx.refuse('errors.entity_not_assigned');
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
	const paidIn = new Set(
		[...payslip.rows, ...later].map((slip) => `${slip.payroll_run_id?.id} ${slip.employment_id}`)
	);
	const closed = payroll_run.rows.some(({ id, salary_coverage, pay_group_id }) => {
		const { from, to } = attendanceOf(jsonObject(pay_group_id?.payment_schedule), {
			from: salary_coverage.from,
			to: String(salary_coverage.to)
		});
		return days.some(
			(day) =>
				from <= day.work_date && day.work_date <= to && paidIn.has(`${id} ${day.employment_id}`)
		);
	});
	if (closed) yield* ctx.refuse('errors.roster_day_priced');
});
/**
 * Narrow read-only scheduling grants scoped strictly to the signed-in member's own non-confidential legal entity.
 * Exposes zero other-employee profile PII (`employee_profile`), zero salary/rates (`contract_terms`), and zero payroll.
 */
export const SCHEDULE_READ_GRANTS = {
	entity: { queries: { self_service: { where: OWN_NON_CONFIDENTIAL_ENTITY } } },
	employment: {
		queries: {
			schedule: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } }
		}
	},
	shift_definition: {
		queries: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	shift_pattern: {
		queries: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	holiday: {
		queries: { kiosk: { where: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
	},
	leave_catalog_entry: {
		queries: {
			kiosk: {
				where: {
					employment_id: { is: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } },
					encashment: { eq: false }
				}
			}
		}
	},
	roster_entry: {
		queries: {
			schedule: {
				where: { employment_id: { is: { entity_id: { is: OWN_NON_CONFIDENTIAL_ENTITY } } } }
			}
		}
	}
} as const;

/** HR keys anyone's leave and claims directly; its own go to its manager like anyone's. */
const ownToManager = <C>(named: (change: C) => Id<'employment'>) => ({
	verdict: function* (changes: readonly C[], ctx: VerdictCtx) {
		const ids = changes.map(named);
		return (yield* ownsOne(ctx, ids)) ? yield* requestReview(ctx, ids) : ctx.allow();
	}
});
type OfStint = { readonly employment_id: Id<'employment'> };
const KEYED = {
	create: ownToManager(({ after }: { readonly after: OfStint }) => after.employment_id),
	update: ownToManager(({ before }: { readonly before: OfStint }) => before.employment_id),
	delete: ownToManager(({ before }: { readonly before: OfStint }) => before.employment_id)
};

const READ = { queries: { default: {} } } as const;
const HISTORY = { queries: { default: { history: true } } } as const;
export const READ_ALL = {
	entity: { queries: { default: { history: true }, self_service: {} } },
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
	tax_certificate: { queries: { default: {}, personal: { where: OWN_EMPLOYMENT } } },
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
/** A person closes a run, reopens it, or changes whom and what an off-cycle one names. Only its automation works it out. */
const RUN_UPDATE = {
	fields: ['state', 'people'],
	adhoc: { fields: [] },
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
	leave_catalog_entry: { ...READ_ALL.leave_catalog_entry, ...KEYED },
	// slots are written through their leave, which checks the balance and posts to the ledger
	leave_catalog_entry_day: READ,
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

/** The rows a scope of companies holds, whichever model they are of. */
const rowsOf = <W extends EntityWhere>(entityWhere: W) => {
	const byEntity = { entity_id: { is: entityWhere } } as const;
	const byEmployment = { employment_id: { is: byEntity } } as const;
	// a person is held through every company of theirs, former ones too; one with no stint yet, by whoever made the profile
	const everyStint = { employment: { some: byEntity, none: { not: byEntity } } } as const;
	const wholePerson = {
		or: [everyStint, { created_by: { eq: { var: 'actor.id' } }, employment: { none: {} } }]
	} as const;
	const byPerson = { employee_id: { is: wholePerson } } as const;
	const byFilers = {
		...byEntity,
		or: [{ partner_id: { is_null: true } }, { partner_id: { is: entityWhere } }]
	} as const;
	return { byEntity, byEmployment, everyStint, wholePerson, byPerson, byFilers };
};

/**
 * Strictly entity-scoped read grants across every HR/payroll model, including nested `employment` relation
 * filters on `employee_profile`, `employment`, `dependant`, `employee_balance` and `payslip`
 * so cross-entity transfers never leak confidential or unassigned stints/salaries.
 */
export const scopedReadGrants = <W extends EntityWhere>(entityWhere: W) => {
	const { byEntity, byEmployment, byPerson, byFilers } = rowsOf(entityWhere);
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
	// Each named query owns its entire relation tree, including the path back through a contract.
	const datedOut = {
		default: { ...empOut.default, employment_id: { employee_id: profile } }
	} as const;
	return {
		jurisdiction: READ_ALL.jurisdiction,
		jurisdiction_change: READ_ALL.jurisdiction_change,
		statutory_finding: READ_ALL.statutory_finding,
		statutory_source: READ_ALL.statutory_source,
		entity: {
			queries: {
				default: {
					history: true,
					where: entityWhere,
					employment: { employee_id: { where: scopedPerson } }
				},
				self_service: { where: entityWhere }
			}
		},
		entity_hr_controller: { queries: { default: { where: byEntity } } },
		entity_change: { queries: entityOut },
		pay_group: { queries: entityOut },
		holiday: { queries: entityOut },
		shift_definition: { queries: entityOut },
		shift_pattern: { queries: entityOut },
		work_event: { queries: entityOut },
		workplace_case_catalog_entry: { queries: empOut },
		tax_filing: { queries: { default: { where: byFilers } } },
		tax_certificate: {
			queries: {
				default: { where: { ...byEntity, ...byPerson, filing_id: { is: byFilers } } },
				personal: { where: OWN_EMPLOYMENT }
			}
		},
		obligation: { queries: { default: { where: taskScope } } },
		employee_profile: {
			queries: {
				default: {
					history: true,
					...personal
				}
			}
		},
		employment: {
			queries: {
				default: {
					history: true,
					where: byEntity,
					employee_id: personal
				}
			}
		},
		contract_terms: { queries: datedOut },
		statutory_parameters: { queries: datedOut },
		dependant: {
			queries: {
				default: {
					history: true,
					where: byPerson,
					employee_id: { employment: { where: byEntity } }
				}
			}
		},
		employee_balance: {
			queries: {
				default: {
					where: byPerson,
					employee_id: { employment: { where: byEntity } }
				}
			}
		},
		ledger_entry: { queries: { default: { where: { balance_id: { is: byPerson } } } } },
		leave_catalog_entry: { queries: empOut },
		leave_catalog_entry_day: {
			queries: { default: { where: { leave_entry_id: { is: byEmployment } } } }
		},
		claim_catalog_entry: { queries: empOut },
		adhoc_catalog_entry: { queries: empOut },
		loan_catalog_entry: { queries: empOut },
		loan_catalog_entry_repayment: { queries: empOut },
		roster_entry: { queries: empOut },
		payroll_run: { queries: entityOut },
		payslip: {
			queries: {
				default: {
					history: true,
					where: { payroll_run_id: { is: byEntity } },
					employment_id: { employee_id: { where: scopedPerson } },
					employee_id: profile
				}
			}
		}
	} as const;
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
	const refuse = 'errors.entity_not_assigned';
	/** A write is refused whole unless the scope holds every row it names. */
	const company = { where: rows.byEntity, refuse } as const;
	const stint = { where: rows.byEmployment, refuse } as const;
	const person = { where: rows.byPerson, refuse } as const;
	const filers = { where: rows.byFilers, refuse } as const;
	const byCompany = { create: company, update: company, delete: company } as const;
	const byStint = { create: stint, update: stint, delete: stint } as const;
	// an update that names the row's company or stint may move it to another: `where` holds the side it leaves, this the
	// side it reaches
	const movedCompany = {
		...company,
		verdict: function* (
			changes: readonly { readonly after: { readonly entity_id: Id<'entity'> } }[],
			ctx: VerdictCtx
		) {
			const reached = changes.map(({ after }) => after.entity_id);
			return (yield* ownsCompanies(ctx, mode, reached)) ? ctx.allow() : yield* ctx.refuse(refuse);
		}
	};
	const movedStint = {
		...stint,
		verdict: function* (changes: readonly { readonly after: OfStint }[], ctx: VerdictCtx) {
			const reached = changes.map(({ after }) => after.employment_id);
			return (yield* ownsStints(ctx, mode, reached)) ? ctx.allow() : yield* ctx.refuse(refuse);
		}
	};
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
			create:
				mode === 'non_confidential'
					? {}
					: {
							// a member no company is assigned to makes nobody
							verdict: function* (_changes: readonly unknown[], ctx: VerdictCtx) {
								const where = scopeWhere(ctx, mode);
								if (where === null) return yield* ctx.refuse(refuse);
								const entity = yield* ctx.query.entity({ ...COMPANIES, where, limit: 1 });
								return entity.rows.length > 0 ? ctx.allow() : yield* ctx.refuse(refuse);
							}
						},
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
			// a payment decision changes payroll: an HR manager's, never read-only management's
			update: {
				...RUN_UPDATE,
				...company,
				verdict: function* (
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
				}
			}
		}
	} as const;
};
