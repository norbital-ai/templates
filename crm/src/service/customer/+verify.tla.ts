// Direct-import formal verification of CRM `src/service/customer/+service.ts`.
// Proves project-owned records always inherit their project's customer (overriding stale explicit company)
// and customer-only records retain their explicit company.
import { customerForProject } from './+service.js';

type ProjectLink = 'none' | 'p1' | 'p2_null_company' | 'unknown';
type ExplicitCompany = 'none' | 'c1' | 'c2';

let projectLink: ProjectLink = 'none';
let explicitCompany: ExplicitCompany = 'none';

export function setCustomerFilingCase(p: ProjectLink, c: ExplicitCompany) {
	projectLink = p;
	explicitCompany = c;
}

const PROJECTS = [
	{ id: 'p1', company_id: 'c1' },
	{ id: 'p2_null_company', company_id: null }
] as const;

/** Project customer always overrides explicit filing when linked; unlinked records keep explicit filing. */
export function customerDerivationSound() {
	const after = {
		project_id: projectLink === 'none' ? null : projectLink,
		company: explicitCompany === 'none' ? null : explicitCompany
	};
	const derived = customerForProject(after, PROJECTS);
	if (projectLink === 'p1') return derived === 'c1';
	if (projectLink === 'p2_null_company' || projectLink === 'unknown') return derived === null;
	return derived === (explicitCompany === 'none' ? null : explicitCompany);
}
