// Direct-import formal verification of CRM message routing precedence and cross-company project isolation.
import {
	evidentJob,
	route,
	type ClassifierOutcome,
	type RoutingCompany,
	type RoutingProject
} from './+service.ts';

type ClsMode = 'disabled' | 'kept_out' | 'unavailable' | 'ignored_sure' | 'ignored_weak' | 'useful';
type ContactKind = 'none' | 'c1' | 'c2';
type ModelPick = 'none' | 'p1' | 'p2_other_company';

const COMPANIES: readonly RoutingCompany[] = [
	{ id: 'c1', name: 'Harbour' },
	{ id: 'c2', name: 'Beacon' }
];

const PROJECTS: readonly RoutingProject[] = [
	{ id: 'p1', name: 'Pier', company_id: 'c1', status: 'active' },
	{ id: 'p2', name: 'Dock', company_id: 'c2', status: 'active' }
];

let clsMode: ClsMode = 'useful';
let contactKind: ContactKind = 'c1';
let modelPick: ModelPick = 'p1';
let dirComplete = true;

export function setClassifier(m: ClsMode, complete: boolean) {
	clsMode = m;
	dirComplete = complete;
}

export function setActors(c: ContactKind, pick: ModelPick) {
	contactKind = c;
	modelPick = pick;
}

/** Routing never attaches a project from a different company, respects hard filters, and never drops strangers. */
export function routingIsolatesCompaniesAndHonorsPrecedence() {
	const contact: { readonly id: string; readonly company_id: string } | null =
		contactKind === 'none' ? null : { id: `ct_${contactKind}`, company_id: contactKind };
	const ev = evidentJob('Pier update', contact?.company_id ?? null, PROJECTS);
	const classifier: ClassifierOutcome =
		clsMode === 'disabled'
			? { kind: 'disabled' }
			: clsMode === 'kept_out'
				? { kind: 'kept_out' }
				: clsMode === 'unavailable'
					? { kind: 'unavailable', reason: 'offline' }
					: {
							kind: 'ok',
							reading: {
								relevance: {
									choice: clsMode.startsWith('ignored') ? 'ignored' : 'useful',
									confidence: clsMode === 'ignored_sure' ? 0.95 : 0.7
								},
								company: { choice: 'c1', confidence: 0.5 },
								project: {
									choice: modelPick === 'p2_other_company' ? 'p2' : modelPick,
									confidence: 0.8
								},
								needs_update: { noul: 0 }
							}
						};
	const res = route({
		classifier,
		contact,
		evident: ev,
		companies: COMPANIES,
		projects: PROJECTS,
		directoryComplete: dirComplete
	});

	if (clsMode === 'disabled') return res.kind === 'classifierOff';
	if (clsMode === 'kept_out') return res.kind === 'keptOut';
	if (res.project_id !== null) {
		const proj = PROJECTS.find((p) => p.id === res.project_id);
		if (!proj || proj.company_id !== res.company) return false;
	}
	if (clsMode === 'useful' && contact === null && res.kind !== 'stranger') return false;
	return true;
}
