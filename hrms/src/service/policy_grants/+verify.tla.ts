// Direct-import formal verification of HRMS policy grant builders, ancestor chain walks,
// manager gate resolution, fail-closed company scoping, and closed-month roster gating (`./+service.ts`).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	ASSIGNED_ENTITY,
	NON_CONFIDENTIAL_ENTITY,
	boundManagerTeamIds,
	buildAncestorChains,
	hasClosedRosterDay,
	isSingleNonConfidentialCompany,
	resolveManagerGate,
	rowsOf,
	scopedReadGrants,
	scopeWhereForActor,
	superseders,
	type ApprovalGate,
	type ClosedAttendanceWindow,
	type EmploymentCompanyRow,
	type TeamRow
} from './+service.ts';

type GraphKind =
	| 'linear_bound_to_hr'
	| 'cycle_direct'
	| 'cycle_ancestor'
	| 'multi_branch_ctrl_hr'
	| 'self_cycle_and_missing';
type PolicyFilter = 'default' | 'hr_manager_only' | 'supervisor_or_hr';
type CaseIdx = 0 | 1 | 2 | 3 | 4 | 5;

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const T_EMP = testId<'sys_team'>('t_emp');
const T_OPS = testId<'sys_team'>('t_ops');
const T_SUP = testId<'sys_team'>('t_sup');
const T_LEAD = testId<'sys_team'>('t_lead');
const T_CTRL = testId<'sys_team'>('t_ctrl');
const T_HR = testId<'sys_team'>('t_hr');
const T_MISSING = testId<'sys_team'>('t_missing');

const U_SUP = testId<'sys_user'>('u_sup');
const U_ACTOR = testId<'sys_user'>('u_actor');

const ENT_PUBLIC_A = testId<'entity'>('ent_pub_a');
const ENT_PUBLIC_B = testId<'entity'>('ent_pub_b');
const ENT_CONF = testId<'entity'>('ent_conf');

const EMP_1 = testId<'employment'>('emp_1');
const EMP_2 = testId<'employment'>('emp_2');
const RUN_1 = testId<'payroll_run'>('run_1');
const TODAY = PlainDate.unsafe('2026-06-15');

const CASE_BY_GRAPH: Readonly<Record<GraphKind, readonly [CaseIdx, CaseIdx]>> = {
	linear_bound_to_hr: [0, 1],
	cycle_direct: [2, 3],
	cycle_ancestor: [4, 5],
	multi_branch_ctrl_hr: [0, 1],
	self_cycle_and_missing: [2, 3]
};

let graphKind: GraphKind = 'linear_bound_to_hr';
let policyFilter: PolicyFilter = 'default';
let supHasMember = false;

export function setGraphAndMember(graph: GraphKind, hasMember: boolean) {
	graphKind = graph;
	supHasMember = hasMember;
}

export function setPolicyFilter(filter: PolicyFilter) {
	policyFilter = filter;
}

function caseIdxOf(kind: GraphKind, hasMember: boolean): CaseIdx {
	return CASE_BY_GRAPH[kind][hasMember ? 1 : 0];
}

function fixtureFor(kind: GraphKind): {
	readonly actorTeams: readonly Id<'sys_team'>[];
	readonly teams: readonly TeamRow[];
} {
	switch (kind) {
		case 'linear_bound_to_hr':
			return {
				actorTeams: [T_EMP],
				teams: [
					{ id: T_EMP, parent: T_SUP, policies: ['employee'] },
					{ id: T_SUP, parent: T_HR, policies: ['supervisor'] },
					{ id: T_HR, parent: null, policies: ['hr_manager'] }
				]
			};
		case 'cycle_direct':
			return {
				actorTeams: [T_EMP],
				teams: [
					{ id: T_EMP, parent: T_SUP, policies: ['employee'] },
					{ id: T_SUP, parent: T_EMP, policies: ['supervisor'] }
				]
			};
		case 'cycle_ancestor':
			return {
				actorTeams: [T_EMP],
				teams: [
					{ id: T_EMP, parent: T_SUP, policies: ['employee'] },
					{ id: T_SUP, parent: T_LEAD, policies: ['supervisor'] },
					{ id: T_LEAD, parent: T_SUP, policies: ['employee'] }
				]
			};
		case 'multi_branch_ctrl_hr':
			return {
				actorTeams: [T_EMP, T_OPS],
				teams: [
					{ id: T_EMP, parent: T_SUP, policies: ['employee'] },
					{ id: T_OPS, parent: T_CTRL, policies: ['employee'] },
					{ id: T_SUP, parent: T_HR, policies: ['supervisor'] },
					{ id: T_CTRL, parent: T_HR, policies: ['hr_controller'] },
					{ id: T_HR, parent: null, policies: ['hr_manager'] }
				]
			};
		case 'self_cycle_and_missing':
			return {
				actorTeams: [T_EMP, T_OPS],
				teams: [
					{ id: T_EMP, parent: T_EMP, policies: ['employee'] },
					{ id: T_OPS, parent: T_MISSING, policies: ['employee'] },
					{ id: T_HR, parent: null, policies: ['hr_manager'] }
				]
			};
	}
}

function policiesFor(filter: PolicyFilter): readonly string[] | undefined {
	if (filter === 'hr_manager_only') return ['hr_manager'];
	if (filter === 'supervisor_or_hr') return ['supervisor', 'hr_manager'];
	return undefined;
}

function sameIds<T extends string>(
	actual: readonly T[] | undefined,
	expected: readonly T[]
): boolean {
	if (expected.length === 0) return actual === undefined;
	if (actual === undefined || actual.length !== expected.length) return false;
	return expected.every((id) => actual.includes(id)) && actual.every((id) => expected.includes(id));
}

function gateMatches(
	gate: ApprovalGate | null,
	expectedTeams: readonly Id<'sys_team'>[],
	expectedUsers: readonly Id<'sys_user'>[]
): boolean {
	if (expectedTeams.length === 0 && expectedUsers.length === 0) return gate === null;
	if (gate === null) return false;
	const teams = 'teams' in gate ? gate.teams : undefined;
	const users = 'users' in gate ? gate.users : undefined;
	return sameIds(teams, expectedTeams) && sameIds(users, expectedUsers);
}

/**
 * `buildAncestorChains` is cycle-safe and stops at the first qualifying group-wide team,
 * `superseders` selects strictly `hr_manager` teams, `boundManagerTeamIds` lists only
 * non-group-wide qualifying teams, and `resolveManagerGate` handles team/user/combined/null gates.
 */
export function teamHierarchyAndManagerGateSound(): boolean {
	const { actorTeams, teams } = fixtureFor(graphKind);
	const policies = policiesFor(policyFilter);
	const expectedSuperseders =
		graphKind === 'cycle_direct' || graphKind === 'cycle_ancestor' ? [] : [T_HR];
	const actualSuperseders = superseders(teams);
	if (
		actualSuperseders.length !== expectedSuperseders.length ||
		!expectedSuperseders.every((id) => actualSuperseders.includes(id))
	)
		return false;

	const chains = buildAncestorChains(actorTeams, teams, policies);
	if (chains.length !== actorTeams.length) return false;
	for (let i = 0; i < chains.length; i++) {
		const chain = chains[i];
		const start = actorTeams[i];
		if (chain === undefined || start === undefined) return false;
		const seen = new Set<string>([start]);
		for (const node of chain) {
			if (seen.has(node.id)) return false;
			seen.add(node.id);
		}
		if (chain.length > teams.length) return false;
	}

	if (graphKind === 'multi_branch_ctrl_hr') {
		const opsChain = chains[1];
		if (opsChain === undefined) return false;
		if (policyFilter === 'default') {
			if (opsChain.length !== 1 || opsChain[0]?.id !== T_CTRL) return false;
		} else {
			if (opsChain.length !== 2 || opsChain[0]?.id !== T_CTRL || opsChain[1]?.id !== T_HR)
				return false;
		}
	}
	if (graphKind === 'self_cycle_and_missing') {
		if (chains[0]?.length !== 0 || chains[1]?.length !== 0) return false;
	}

	const bound = boundManagerTeamIds(chains, policies);
	if (new Set(bound).size !== bound.length) return false;
	if (bound.includes(T_HR) || bound.includes(T_CTRL)) return false;
	const expectsSupBound =
		graphKind !== 'self_cycle_and_missing' && policyFilter !== 'hr_manager_only';
	if (expectsSupBound ? bound.length !== 1 || bound[0] !== T_SUP : bound.length !== 0) return false;

	const membersByTeam = new Map<Id<'sys_team'>, readonly Id<'sys_user'>[]>(
		supHasMember ? [[T_SUP, [U_SUP]]] : []
	);
	const gate = resolveManagerGate(chains, membersByTeam, policies);

	switch (graphKind) {
		case 'linear_bound_to_hr':
			if (policyFilter === 'hr_manager_only') return gateMatches(gate, [T_HR], []);
			return supHasMember ? gateMatches(gate, [], [U_SUP]) : gateMatches(gate, [T_HR], []);
		case 'cycle_direct':
		case 'cycle_ancestor':
			if (policyFilter === 'hr_manager_only') return gateMatches(gate, [], []);
			return supHasMember ? gateMatches(gate, [], [U_SUP]) : gateMatches(gate, [], []);
		case 'multi_branch_ctrl_hr':
			if (policyFilter === 'hr_manager_only') return gateMatches(gate, [T_HR], []);
			if (policyFilter === 'default') {
				return supHasMember
					? gateMatches(gate, [T_CTRL], [U_SUP])
					: gateMatches(gate, [T_HR, T_CTRL], []);
			}
			return supHasMember ? gateMatches(gate, [T_HR], [U_SUP]) : gateMatches(gate, [T_HR], []);
		case 'self_cycle_and_missing':
			return gateMatches(gate, [], []);
	}
}

/**
 * `isSingleNonConfidentialCompany` fails closed (`false`) whenever any employment belongs to a
 * confidential entity, spans multiple companies, is incomplete, empty, null-linked, or paginated.
 */
export function singleNonConfidentialCompanyFailsClosed(): boolean {
	const idx = caseIdxOf(graphKind, supHasMember);
	const publicA: EmploymentCompanyRow = { entity_id: { id: ENT_PUBLIC_A, confidential: false } };
	const publicB: EmploymentCompanyRow = { entity_id: { id: ENT_PUBLIC_B, confidential: false } };
	const confRow: EmploymentCompanyRow = { entity_id: { id: ENT_CONF, confidential: true } };
	const nullRow: EmploymentCompanyRow = { entity_id: null };

	switch (idx) {
		case 0:
			return isSingleNonConfidentialCompany([publicA, publicA], 2, false) === true;
		case 1:
			return isSingleNonConfidentialCompany([confRow], 1, false) === false;
		case 2:
			return isSingleNonConfidentialCompany([publicA, publicB], 2, false) === false;
		case 3:
			return isSingleNonConfidentialCompany([publicA], 2, false) === false;
		case 4:
			return isSingleNonConfidentialCompany([publicA, publicA], 2, true) === false;
		case 5:
			return (
				isSingleNonConfidentialCompany([], 0, false) === false &&
				isSingleNonConfidentialCompany([nullRow], 1, false) === false
			);
	}
}

/**
 * `hasClosedRosterDay` detects overlap against paid closed on-cycle attendance windows
 * (including inclusive endpoints) and ignores unpaid stints or out-of-window dates.
 */
export function closedRosterDayOverlapSound(): boolean {
	const idx = caseIdxOf(graphKind, supHasMember);
	const windows: readonly ClosedAttendanceWindow[] = [
		{ runId: RUN_1, from: '2026-03-01', to: '2026-03-31' }
	];
	const paidKeys = new Set<string>([`${RUN_1} ${EMP_1}`]);

	switch (idx) {
		case 0:
			return hasClosedRosterDay(
				[{ employment_id: EMP_1, work_date: '2026-03-15' }],
				windows,
				paidKeys
			);
		case 1:
			return (
				hasClosedRosterDay(
					[{ employment_id: EMP_1, work_date: '2026-03-01' }],
					windows,
					paidKeys
				) &&
				hasClosedRosterDay([{ employment_id: EMP_1, work_date: '2026-03-31' }], windows, paidKeys)
			);
		case 2:
			return (
				!hasClosedRosterDay(
					[{ employment_id: EMP_1, work_date: '2026-02-28' }],
					windows,
					paidKeys
				) &&
				!hasClosedRosterDay([{ employment_id: EMP_1, work_date: '2026-04-01' }], windows, paidKeys)
			);
		case 3:
			return !hasClosedRosterDay(
				[{ employment_id: EMP_2, work_date: '2026-03-15' }],
				windows,
				paidKeys
			);
		case 4:
			return (
				!hasClosedRosterDay([], windows, paidKeys) &&
				!hasClosedRosterDay([{ employment_id: EMP_1, work_date: '2026-03-15' }], [], paidKeys)
			);
		case 5:
			return hasClosedRosterDay(
				[
					{ employment_id: EMP_1, work_date: '2026-04-02' },
					{ employment_id: EMP_1, work_date: '2026-03-20' }
				],
				windows,
				paidKeys
			);
	}
}

/**
 * `scopeWhereForActor` returns `null` for non-members (or null actor id) on `'assigned'` and
 * `'employer'` modes, and returns the exact entity scope filter otherwise.
 */
export function actorScopeWhereSound(): boolean {
	const idx = caseIdxOf(graphKind, supHasMember);
	switch (idx) {
		case 0: {
			const w = scopeWhereForActor('member', U_ACTOR, TODAY, 'non_confidential');
			return w === NON_CONFIDENTIAL_ENTITY;
		}
		case 1: {
			const w = scopeWhereForActor('system', null, TODAY, 'non_confidential');
			return w === NON_CONFIDENTIAL_ENTITY;
		}
		case 2: {
			const w = scopeWhereForActor('member', U_ACTOR, TODAY, 'assigned');
			return w !== null && 'hr_controllers' in w && w.hr_controllers.some.user_id.eq === U_ACTOR;
		}
		case 3: {
			return (
				scopeWhereForActor('envoy', U_ACTOR, TODAY, 'assigned') === null &&
				scopeWhereForActor('member', null, TODAY, 'assigned') === null
			);
		}
		case 4: {
			const w = scopeWhereForActor('member', U_ACTOR, TODAY, 'employer');
			return (
				w !== null &&
				'employment' in w &&
				w.confidential.eq === false &&
				w.employment.some.employee_id.is.user_id.eq === U_ACTOR &&
				w.employment.some.effective_range.contains === TODAY
			);
		}
		case 5: {
			return (
				scopeWhereForActor('visitor', null, TODAY, 'employer') === null &&
				scopeWhereForActor('api_key', null, TODAY, 'employer') === null &&
				scopeWhereForActor('system', null, TODAY, 'assigned') === null
			);
		}
	}
}

/**
 * `rowsOf` and `scopedReadGrants` consistently apply `entityWhere` across every HR/payroll model
 * and block confidential cross-entity profile/payslip leakage through nested employment relations.
 */
export function scopedReadGrantsPreventCrossEntityLeakage(): boolean {
	const entityWhere = supHasMember ? ASSIGNED_ENTITY : NON_CONFIDENTIAL_ENTITY;
	const rows = rowsOf(entityWhere);
	if (
		rows.byEntity.entity_id.is !== entityWhere ||
		rows.byEmployment.employment_id.is.entity_id.is !== entityWhere ||
		rows.everyStint.employment.some.entity_id.is !== entityWhere ||
		rows.everyStint.employment.none.not.entity_id.is !== entityWhere ||
		rows.byFilers.entity_id.is !== entityWhere
	)
		return false;

	const grants = scopedReadGrants(entityWhere);
	const profileNone = grants.employee_profile.queries.default.where.or[0].employment.none;
	const payslipNone =
		grants.payslip.queries.default.employment_id.employee_id.where.or[0].employment.none;

	return (
		grants.entity.queries.default.where === entityWhere &&
		grants.entity.queries.self_service.where === entityWhere &&
		grants.employment.queries.default.where.entity_id.is === entityWhere &&
		grants.employment.queries.default.employee_id.employment.where.entity_id.is === entityWhere &&
		grants.employee_profile.queries.default.employment.where.entity_id.is === entityWhere &&
		profileNone.entity_id.is.confidential.eq === true &&
		profileNone.entity_id.is.not === entityWhere &&
		grants.payslip.queries.default.where.payroll_run_id.is.entity_id.is === entityWhere &&
		grants.payslip.queries.default.employee_id.employment.where.entity_id.is === entityWhere &&
		payslipNone.entity_id.is.confidential.eq === true &&
		payslipNone.entity_id.is.not === entityWhere &&
		grants.contract_terms.queries.default.where.employment_id.is.entity_id.is === entityWhere &&
		grants.contract_terms.queries.default.employment_id.employee_id.employment.where.entity_id
			.is === entityWhere &&
		grants.dependant.queries.default.employee_id.employment.where.entity_id.is === entityWhere &&
		grants.employee_balance.queries.default.employee_id.employment.where.entity_id.is ===
			entityWhere &&
		grants.payroll_run.queries.default.where.entity_id.is === entityWhere &&
		grants.roster_entry.queries.default.where.employment_id.is.entity_id.is === entityWhere
	);
}
