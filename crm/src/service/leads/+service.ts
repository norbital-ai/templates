// Pure zero-runtime-dep lead normalization, sheet extraction, and deduplication planning service.
import type { CreateInput, Id, IngestSheet, Json } from '@norbital-ai/fuselage';

/** A company's dedupe key: the host of a domain or website, lower case, without `www.`; `null` when there is none. */
export const domainOf = (value: string | null | undefined): string | null => {
	const host = (value ?? '')
		.trim()
		.toLowerCase()
		.replace(/^[a-z]+:\/\//, '')
		.replace(/^www\./, '')
		.split(/[/?#:\s]/)[0];
	return host !== undefined && host.includes('.') ? host : null;
};

const LEGAL_FORM =
	/(\s(private|pte|pvt|public|limited|ltd|sdn|bhd|berhad|inc|incorporated|llc|llp|lp|plc|pty|corp|corporation|co|company|gmbh|ag|sa|bv|nv|tbk|pt|jsc))+$/;

export const companyKey = (name: string): string =>
	name
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^0-9a-z\u00c0-\uffff]+/g, ' ')
		.trim()
		.replace(LEGAL_FORM, '')
		.trim();

export type Lead = {
	readonly company: string;
	readonly domain: string | null;
	readonly website: string | null;
	readonly industry: string | null;
	readonly full_name: string | null;
	readonly job_title: string | null;
	readonly email: string | null;
	readonly phone: string | null;
};

const COLUMNS = {
	company: ['company', 'company name', 'organization', 'organisation', 'account'],
	domain: ['domain', 'company domain'],
	website: ['website', 'company website', 'url'],
	industry: ['industry'],
	full_name: ['name', 'full name', 'contact', 'contact name', 'pic', 'person in charge'],
	first_name: ['first name'],
	last_name: ['last name'],
	job_title: ['title', 'job title', 'position', 'role'],
	email: ['email', 'email address', 'work email'],
	phone: ['phone', 'mobile', 'phone number', 'work phone']
} as const;

const norm = (header: string) =>
	header
		.trim()
		.toLowerCase()
		.replace(/[_\s]+/g, ' ');

const text = (value: Json | undefined) => {
	const out = value == null ? '' : String(value).trim();
	return out === '' ? null : out;
};

export const leadsFromSheet = (sheet: Pick<IngestSheet, 'columns' | 'rows'>): Lead[] => {
	const headers = sheet.columns.map(norm);
	const cell = (row: readonly Json[], names: readonly string[]) => {
		const at = headers.findIndex((header) => names.includes(header));
		return at < 0 ? null : text(row[at]);
	};
	return sheet.rows.flatMap((row) => {
		const website = cell(row, COLUMNS.website);
		const email = cell(row, COLUMNS.email)?.toLowerCase() ?? null;
		const domain = domainOf(cell(row, COLUMNS.domain) ?? website ?? email?.split('@')[1]);
		const company = cell(row, COLUMNS.company) ?? domain;
		if (company === null) return [];
		const named = [cell(row, COLUMNS.first_name), cell(row, COLUMNS.last_name)]
			.filter((part) => part !== null)
			.join(' ');
		return [
			{
				company,
				domain,
				website,
				industry: cell(row, COLUMNS.industry),
				full_name: cell(row, COLUMNS.full_name) ?? (named === '' ? null : named),
				job_title: cell(row, COLUMNS.job_title),
				email,
				phone: cell(row, COLUMNS.phone)
			}
		];
	});
};

type Pic = Pick<
	CreateInput<'contacts'>,
	'full_name' | 'job_title' | 'email' | 'phone' | 'is_primary'
>;

export const planLeads = <CompanyId extends string = Id<'companies'>>(
	leads: readonly Lead[],
	stored: {
		readonly companies: readonly {
			readonly id: CompanyId;
			readonly company_key: string | null;
			readonly domain: string | null;
		}[];
		readonly emails: ReadonlySet<string>;
	},
	defaults: Pick<CreateInput<'companies'>, 'source' | 'owner'>
) => {
	const known = new Map<string, CompanyId>();
	for (const company of stored.companies) {
		if (company.company_key !== null) known.set(`name:${company.company_key}`, company.id);
		if (company.domain !== null) known.set(`domain:${company.domain}`, company.id);
	}
	const fresh = new Map<string, { company: CreateInput<'companies'>; pics: Pic[] }>();
	const added: (Pic & { readonly company_id: CompanyId })[] = [];
	const emails = new Set(stored.emails);
	let skipped = 0;
	for (const lead of leads) {
		const name = `name:${companyKey(lead.company)}`;
		const key = lead.domain === null ? name : `domain:${lead.domain}`;
		const id = known.get(key) ?? known.get(name);
		const draft = id === undefined ? (fresh.get(key) ?? fresh.get(name)) : undefined;
		const pic: Pic | null =
			(lead.full_name ?? lead.email) === null || (lead.email !== null && emails.has(lead.email))
				? null
				: {
						full_name: lead.full_name ?? lead.email ?? '',
						job_title: lead.job_title,
						email: lead.email,
						phone: lead.phone,
						is_primary: id === undefined && (draft?.pics.length ?? 0) === 0
					};
		if (pic === null) skipped++;
		if (pic?.email != null) emails.add(pic.email);
		if (id !== undefined) {
			if (pic !== null) added.push({ ...pic, company_id: id });
		} else if (draft !== undefined) {
			if (pic !== null) draft.pics.push(pic);
		} else {
			const created = {
				company: {
					name: lead.company,
					domain: lead.domain,
					website: lead.website,
					industry: lead.industry,
					...defaults
				},
				pics: pic === null ? [] : [pic]
			};
			fresh.set(key, created);
			fresh.set(name, created);
		}
	}
	return {
		companies: [...new Set(fresh.values())].map(({ company, pics }) => ({
			...company,
			contacts: pics
		})),
		contacts: added,
		skipped
	};
};

export type ApolloContactInput = {
	readonly id: string;
	readonly updated_at?: string | null | undefined;
	readonly name?: string | null | undefined;
	readonly title?: string | null | undefined;
	readonly email?: string | null | undefined;
	readonly organization_name?: string | null | undefined;
	readonly phone_numbers?:
		readonly { readonly sanitized_number?: string | null | undefined }[] | null | undefined;
	readonly organization?:
		| {
				readonly name?: string | null | undefined;
				readonly website_url?: string | null | undefined;
				readonly primary_domain?: string | null | undefined;
				readonly industry?: string | null | undefined;
		  }
		| null
		| undefined;
};

export const mapApolloContact = (
	c: ApolloContactInput
): (Lead & { readonly $id: string; readonly $version?: string }) | null => {
	const website = c.organization?.website_url ?? null;
	const domain = domainOf(c.organization?.primary_domain ?? website ?? c.email?.split('@')[1]);
	const company = c.organization?.name ?? c.organization_name ?? domain;
	if (company == null) return null;
	return {
		$id: c.id,
		...(c.updated_at == null ? {} : { $version: c.updated_at }),
		company,
		domain,
		website,
		industry: c.organization?.industry ?? null,
		full_name: c.name ?? null,
		job_title: c.title ?? null,
		email: c.email?.toLowerCase() ?? null,
		phone: c.phone_numbers?.[0]?.sanitized_number ?? null
	};
};
