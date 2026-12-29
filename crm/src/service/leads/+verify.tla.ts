// Direct-import formal verification of CRM lead normalization, sheet parsing, and duplicate-free planning.
import {
	companyKey,
	domainOf,
	leadsFromSheet,
	mapApolloContact,
	planLeads,
	type Lead
} from './+service.ts';

type SecondCompany = 'same_legal_variant' | 'same_domain_diff_name' | 'distinct';
type SecondEmail = 'same_stored' | 'same_batch' | 'fresh';

let secondCompany: SecondCompany = 'same_legal_variant';
let secondEmail: SecondEmail = 'fresh';
let firstStored = false;

export function setScenario(co: SecondCompany, em: SecondEmail, stored: boolean) {
	secondCompany = co;
	secondEmail = em;
	firstStored = stored;
}

/** Lead planning never creates duplicate companies or duplicate PIC emails, and marks <=1 primary PIC per new company. */
export function leadPlanningDeduplicatesCompaniesAndContacts() {
	const parsed = leadsFromSheet({
		columns: ['Company Name', 'Website', 'First Name', 'Last Name', 'Email'],
		rows: [
			[
				'Harbour & Co Pte. Ltd.',
				'https://www.harbour.example/about',
				'Alice',
				'Tan',
				'Alice@Harbour.Example'
			]
		]
	});
	if (
		parsed.length !== 1 ||
		parsed[0]?.domain !== 'harbour.example' ||
		parsed[0]?.full_name !== 'Alice Tan'
	)
		return false;

	const lead1: Lead = {
		company: 'Harbour & Co Pte. Ltd.',
		domain: domainOf('https://www.harbour.example/about'),
		website: 'https://www.harbour.example',
		industry: 'Marine',
		full_name: 'Alice',
		job_title: 'Director',
		email: 'alice@harbour.example',
		phone: null
	};
	const lead2: Lead = {
		company:
			secondCompany === 'same_legal_variant'
				? 'Harbour and Co'
				: secondCompany === 'same_domain_diff_name'
					? 'Harbour Logistics'
					: 'Beacon Marine Sdn Bhd',
		domain:
			secondCompany === 'distinct' ? domainOf('beacon.example') : domainOf('WWW.HARBOUR.EXAMPLE'),
		website: null,
		industry: null,
		full_name: 'Bob',
		job_title: 'Ops',
		email:
			secondEmail === 'same_stored'
				? 'existing@harbour.example'
				: secondEmail === 'same_batch'
					? 'alice@harbour.example'
					: 'bob@harbour.example',
		phone: null
	};

	const plan = planLeads(
		[lead1, lead2],
		{
			companies: firstStored
				? [
						{
							id: 'co_1',
							company_key: companyKey('Harbour & Co Pte Ltd'),
							domain: 'harbour.example'
						}
					]
				: [],
			emails: new Set(['existing@harbour.example'])
		},
		{ source: 'csv', owner: null }
	);

	// Normalization idempotence
	if (companyKey(companyKey(lead1.company)) !== companyKey(lead1.company)) return false;
	if (companyKey('Harbour & Co Pte. Ltd.') !== companyKey('Harbour and Co')) return false;

	// Company dedupe count
	const expectedNewCompanies =
		secondCompany === 'distinct' ? (firstStored ? 1 : 2) : firstStored ? 0 : 1;
	if (plan.companies.length !== expectedNewCompanies) return false;

	// Every newly created company has at most one primary contact
	for (const c of plan.companies) {
		const primaries = c.contacts.filter((p) => p.is_primary);
		if (primaries.length > 1) return false;
		if (c.contacts.length > 0 && primaries.length !== 1) return false;
	}

	// Stored or duplicate emails are never added twice
	const emittedEmails = [
		...plan.companies.flatMap((c) => c.contacts.map((p) => p.email)),
		...plan.contacts.map((p) => p.email)
	].filter((e): e is string => e !== null);
	if (emittedEmails.includes('existing@harbour.example')) return false;
	if (new Set(emittedEmails).size !== emittedEmails.length) return false;

	const mapped = mapApolloContact({
		id: 'ap_1',
		updated_at: '2026-06-01T00:00:00Z',
		name: 'Alice',
		email: 'Alice@Harbour.Example',
		organization: { name: 'Harbour', website_url: 'https://www.harbour.example' }
	});
	if (
		mapped === null ||
		mapped.domain !== 'harbour.example' ||
		mapped.email !== 'alice@harbour.example'
	)
		return false;
	if (mapApolloContact({ id: 'ap_empty' }) !== null) return false;

	return true;
}
