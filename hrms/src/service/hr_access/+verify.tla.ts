// Direct-import formal verification of HRMS access scope hierarchy (`canManageHr`, `isHr`, `mayWrite`).
import type { Actor, Id } from '@norbital-ai/fuselage';
import { canManageHr, isHr, mayWrite } from './+service.ts';

type ActorKind = 'member' | 'system' | 'envoy' | 'null';
type Role = 'employee' | 'manager' | 'hr_manager' | 'hr_controller' | 'entity_hr_controller';
type Grant = 'none' | 'denied' | 'allow' | 'conditional';
type CaseIdx = 0 | 1 | 2 | 3;

const GRANTS: readonly [Grant, Grant, Grant, Grant] = ['none', 'denied', 'allow', 'conditional'];

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

let actorKind: ActorKind = 'member';
let isAdmin = false;
let role: Role = 'employee';
let caseIdx: CaseIdx = 0;

export function setActorKind(kind: ActorKind) {
	actorKind = kind;
}

export function setAdmin(admin: boolean) {
	isAdmin = admin;
}

export function setRole(r: Role) {
	role = r;
}

export function setGrantCase(idx: CaseIdx) {
	caseIdx = idx;
}

function buildActor(kind: ActorKind, admin: boolean): Actor | null {
	if (kind === 'null') return null;
	if (kind === 'system') {
		return { kind: 'system', run: testId<'sys_run'>('run_1'), by: { platform: 'agent' } };
	}
	if (kind === 'envoy') {
		return {
			kind: 'envoy',
			envoy: testId<'sys_envoy'>('env_1'),
			instance: testId<'sys_integration'>('inst_1'),
			sender: '+6512345678',
			member: null
		};
	}
	return {
		kind: 'member',
		id: testId<'sys_user'>('u1'),
		email: 'u1@example.test',
		phone: null,
		external: false,
		party: null,
		teams: [],
		team_path: [],
		admin
	};
}

/**
 * Every HR operator (`canManageHr`) is also recognized as HR (`isHr`), member admin implies HR operator,
 * and non-member actors (`system`, `envoy`, `null`) gain authority strictly from explicit policies.
 */
export function hrOperatorHierarchySound() {
	const viewer: Parameters<typeof canManageHr>[0] = {
		actor: buildActor(actorKind, isAdmin),
		policies: [role]
	};
	const manage = canManageHr(viewer);
	const hr = isHr(viewer);
	if (manage && !hr) return false;
	const memberAdmin = actorKind === 'member' && isAdmin;
	const expectedManage =
		memberAdmin ||
		role === 'hr_controller' ||
		role === 'entity_hr_controller' ||
		role === 'hr_manager';
	if (manage !== expectedManage) return false;
	if (hr !== (expectedManage || role === 'manager')) return false;
	return true;
}

/** `mayWrite` returns true if and only if the catalog grant is `'allow'` or `'conditional'`. */
export function mayWriteMatchesCatalogGrant() {
	const grant = GRANTS[caseIdx];
	const ctx: Parameters<typeof mayWrite>[0] = {
		ui: {
			kinds: {
				catalog:
					grant === 'none'
						? {}
						: {
								leave_catalog_entry: {
									label: [],
									fields: {},
									grants: { create: grant, update: grant, delete: grant }
								}
							}
			}
		}
	};
	const ok = mayWrite(ctx, 'leave_catalog_entry', 'create');
	return ok === (grant === 'allow' || grant === 'conditional');
}
