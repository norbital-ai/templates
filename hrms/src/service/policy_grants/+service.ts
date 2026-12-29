// Pure zero-runtime-dep HRMS policy grant constants, scope filter builders, and approval gating logic.
import type { Actor } from '@norbital-ai/fuselage';
import type { Id, PlainDate } from '@norbital-ai/fuselage/pure';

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
export const NON_CONFIDENTIAL_ENTITY_FIELDS = [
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

export type EntityWhere = typeof NON_CONFIDENTIAL_ENTITY | typeof ASSIGNED_ENTITY;

/** The companies a verdict holds: every ordinary one, those assigned to the member, or the ordinary one employing them. */
export type ScopeMode = 'non_confidential' | 'assigned' | 'employer';

export type TeamRow = {
	readonly id: Id<'sys_team'>;
	readonly parent: Id<'sys_team'> | null;
	readonly policies: readonly string[];
};

type NonEmpty<T> = readonly [T, ...T[]];

/** One approval step's resolved deciders: non-empty teams, non-empty users, or both. */
export type ApprovalGate =
	| { readonly teams: NonEmpty<Id<'sys_team'>>; readonly users: NonEmpty<Id<'sys_user'>> }
	| { readonly teams: NonEmpty<Id<'sys_team'>> }
	| { readonly users: NonEmpty<Id<'sys_user'>> };

export type EmploymentCompanyRow = {
	readonly entity_id: {
		readonly id: Id<'entity'>;
		readonly confidential: boolean;
	} | null;
};

export type RosterDayRef = {
	readonly employment_id: Id<'employment'>;
	readonly work_date: string;
};

export type ClosedAttendanceWindow = {
	readonly runId: Id<'payroll_run'>;
	readonly from: string;
	readonly to: string;
};

/** Teams whose members see every company: HR. */
const GROUP_WIDE: readonly string[] = ['hr_manager', 'hr_controller'];
const DEFAULT_MANAGER_POLICIES: readonly string[] = ['hr_controller', 'hr_manager', 'supervisor'];

const isNonEmpty = <T>(items: readonly T[]): items is NonEmpty<T> => items.length > 0;
const isGroupWide = (team: TeamRow): boolean =>
	team.policies.some((policy) => GROUP_WIDE.includes(policy));
const holdsRequestedPolicy = (team: TeamRow, policies?: readonly string[]): boolean => {
	const allowed = policies ?? DEFAULT_MANAGER_POLICIES;
	return team.policies.some((policy) => allowed.includes(policy));
};

/** One approval step's deciders: these teams and these people, or nobody. */
const gateOf = (
	teamIds: readonly Id<'sys_team'>[],
	userIds: readonly Id<'sys_user'>[]
): ApprovalGate | null =>
	isNonEmpty(teamIds)
		? isNonEmpty(userIds)
			? { teams: teamIds, users: userIds }
			: { teams: teamIds }
		: isNonEmpty(userIds)
			? { users: userIds }
			: null;

/** The teams that may decide in a manager's place: HR managers'. */
export const superseders = (teams: readonly TeamRow[]): readonly Id<'sys_team'>[] =>
	teams.filter((team) => team.policies.includes('hr_manager')).map((team) => team.id);

/**
 * For each starting team of an actor, walks `sys_team.parent` (cycle-safe) up to the first
 * group-wide team (`hr_manager` / `hr_controller`) holding a requested policy.
 */
export const buildAncestorChains = (
	actorTeams: readonly Id<'sys_team'>[],
	teams: readonly TeamRow[],
	policies?: readonly string[]
): readonly (readonly TeamRow[])[] => {
	const byId = new Map(teams.map((team) => [team.id, team] as const));
	return actorTeams.map((start) => {
		const chain: TeamRow[] = [];
		const seen = new Set<string>([start]);
		let at = byId.get(start)?.parent ?? null;
		while (at !== null && !seen.has(at)) {
			seen.add(at);
			const team = byId.get(at);
			if (team === undefined) break;
			chain.push(team);
			if (isGroupWide(team) && holdsRequestedPolicy(team, policies)) break;
			at = team.parent;
		}
		return chain;
	});
};

/** Unique non-group-wide ancestor team ids holding a requested policy that need active company-member lookup. */
export const boundManagerTeamIds = (
	chains: readonly (readonly TeamRow[])[],
	policies?: readonly string[]
): readonly Id<'sys_team'>[] => [
	...new Set(
		chains.flatMap((chain) =>
			chain
				.filter((team) => !isGroupWide(team) && holdsRequestedPolicy(team, policies))
				.map((team) => team.id)
		)
	)
];

/**
 * Resolves the approval gate from ancestor chains and active company members per bound team.
 * A group-wide team decides as a team; any other decides through its active members in the
 * stints' company, escalating further up if none qualify. Returns `null` when nobody qualifies.
 */
export const resolveManagerGate = (
	chains: readonly (readonly TeamRow[])[],
	membersByTeam: ReadonlyMap<Id<'sys_team'>, readonly Id<'sys_user'>[]>,
	policies?: readonly string[]
): ApprovalGate | null => {
	const teamIds = new Set<Id<'sys_team'>>();
	const userIds = new Set<Id<'sys_user'>>();
	for (const chain of chains) {
		for (const team of chain) {
			if (!holdsRequestedPolicy(team, policies)) continue;
			if (isGroupWide(team)) {
				teamIds.add(team.id);
				break;
			}
			const here = membersByTeam.get(team.id) ?? [];
			for (const user of here) userIds.add(user);
			if (here.length > 0) break;
		}
	}
	return gateOf([...teamIds], [...userIds]);
};

/**
 * Returns `true` only when the full, unpaginated employment batch resolves to a single non-confidential
 * company. Confidential, cross-company, incomplete, empty, or paginated batches fail closed (`false`),
 * restricting approvers to `['hr_manager']`.
 */
export const isSingleNonConfidentialCompany = (
	rows: readonly EmploymentCompanyRow[],
	requestedCount: number,
	hasNext: boolean
): boolean => {
	const company = rows[0]?.entity_id;
	return (
		company != null &&
		company.confidential === false &&
		!hasNext &&
		rows.length === requestedCount &&
		rows.every((row) => row.entity_id?.id === company.id)
	);
};

/** Whether any proposed roster day falls inside a closed on-cycle attendance window that paid that stint. */
export const hasClosedRosterDay = (
	days: readonly RosterDayRef[],
	closedWindows: readonly ClosedAttendanceWindow[],
	paidKeys: ReadonlySet<string>
): boolean =>
	closedWindows.some(({ runId, from, to }) =>
		days.some(
			(day) =>
				from <= day.work_date &&
				day.work_date <= to &&
				paidKeys.has(`${runId} ${day.employment_id}`)
		)
	);

/** The companies a scope holds, as an entity filter; `null` for a non-member (or missing user id) on member-scoped modes. */
export const scopeWhereForActor = (
	actorKind: Actor['kind'],
	actorId: Id<'sys_user'> | null,
	today: PlainDate,
	mode: ScopeMode
) => {
	if (mode === 'non_confidential') return NON_CONFIDENTIAL_ENTITY;
	if (actorKind !== 'member' || actorId === null) return null;
	const me = { user_id: { eq: actorId } };
	return mode === 'assigned'
		? { hr_controllers: { some: me } }
		: {
				...NON_CONFIDENTIAL_ENTITY,
				employment: {
					some: { employee_id: { is: me }, effective_range: { contains: today } }
				}
			};
};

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
export const RUN_UPDATE = {
	fields: ['state', 'people'],
	adhoc: { fields: [] },
	moves: { state: ['DRAFT->CLOSED', 'CLOSED->PREPARING'] }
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

/** The rows a scope of companies holds, whichever model they are of. */
export const rowsOf = <W extends EntityWhere>(entityWhere: W) => {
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
