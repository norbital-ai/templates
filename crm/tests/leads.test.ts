/**
 * Leads from CSV and Apollo are read into one shape and planned against what is stored, and a company is one row however
 * it arrives (the form, the agent, a spreadsheet, Apollo): one per `company_key`, domain and UEN; one PIC per email.
 */
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer, Result, Schema } from 'effect';
import { Convert, Port } from '@norbital-ai/fuselage/engine';
import { JobResult } from '@norbital-ai/fuselage-cli/test';
import {
	apolloContactRows,
	companyKey,
	domainOf,
	leadsFromSheet,
	planLeads
} from '../src/lib/leads.js';
import { idOf, pageOf, recordOf, runRows, workspace } from './workspace.js';

const companyId = Schema.decodeUnknownSync(idOf('companies'));

describe('domainOf', () => {
	it.each([
		['https://www.Example.test/about', 'example.test'],
		['example.test', 'example.test'],
		['WWW.example.test:8080', 'example.test'],
		['not a domain', null],
		[null, null]
	] as const)('%s → %s', (value, domain) => {
		expect(domainOf(value)).toBe(domain);
	});
});

it('reads a CSV by its headers, any case, taking the domain from the website or email', () => {
	const leads = leadsFromSheet({
		columns: ['Company Name', 'Website', 'First Name', 'Last Name', 'Job Title', 'Email'],
		rows: [
			['Harbour Co', 'https://harbour.test', 'Ana', 'Lim', 'Director', 'Ana@Harbour.test'],
			['', '', 'Ben', 'Tan', 'Clerk', 'ben@quay.test'],
			['', '', '', '', '', '']
		]
	});
	expect(leads).toEqual([
		{
			company: 'Harbour Co',
			domain: 'harbour.test',
			website: 'https://harbour.test',
			industry: null,
			full_name: 'Ana Lim',
			job_title: 'Director',
			email: 'ana@harbour.test',
			phone: null
		},
		{
			company: 'quay.test',
			domain: 'quay.test',
			website: null,
			industry: null,
			full_name: 'Ben Tan',
			job_title: 'Clerk',
			email: 'ben@quay.test',
			phone: null
		}
	]);
});

it('reads Apollo contacts keyed by their Apollo id and leaves out one without a company', () => {
	expect(
		apolloContactRows([
			{
				id: 'apollo-cara',
				updated_at: '2026-10-01T00:00:00.000+00:00',
				name: 'Cara',
				title: 'Owner',
				email: 'cara@dock.test',
				organization: { name: 'Dock', primary_domain: 'dock.test' }
			},
			{ id: 'apollo-nobody', name: 'Nobody' }
		])
	).toEqual([
		{
			$id: 'apollo-cara',
			$version: '2026-10-01T00:00:00.000+00:00',
			company: 'Dock',
			domain: 'dock.test',
			website: null,
			industry: null,
			full_name: 'Cara',
			job_title: 'Owner',
			email: 'cara@dock.test',
			phone: null
		}
	]);
});

it('plans one company per domain and one PIC per email, joining stored companies', () => {
	const stored = companyId('019b76da-afd0-7000-8a8f-a44b6ff1a5be');
	const lead = { website: null, industry: null, job_title: null, phone: null };
	const plan = planLeads(
		[
			{
				...lead,
				company: 'Harbour',
				domain: 'harbour.test',
				full_name: 'Ana',
				email: 'ana@harbour.test'
			},
			{
				...lead,
				company: 'Harbour Pte',
				domain: 'harbour.test',
				full_name: 'Ben',
				email: 'ben@harbour.test'
			},
			{ ...lead, company: 'Dock', domain: 'dock.test', full_name: 'Cara', email: 'cara@dock.test' },
			{
				...lead,
				company: 'Dock',
				domain: 'dock.test',
				full_name: 'Cara again',
				email: 'cara@dock.test'
			},
			{ ...lead, company: 'Quay', domain: 'quay.test', full_name: 'Dee', email: 'dee@quay.test' }
		],
		{
			companies: [{ id: stored, company_key: 'quay', domain: 'quay.test' }],
			emails: new Set(['dee@quay.test'])
		},
		{ source: 'csv', owner: null }
	);
	expect(
		plan.companies.map((c) => [
			c.name,
			c.domain,
			c.contacts.map((p) => [p.full_name, p.is_primary])
		])
	).toEqual([
		[
			'Harbour',
			'harbour.test',
			[
				['Ana', true],
				['Ben', false]
			]
		],
		['Dock', 'dock.test', [['Cara', true]]]
	]);
	expect(plan.contacts).toEqual([]);
	expect(plan.skipped).toBe(2);
});

it.live('a company is one per domain however it is written, and a PIC one per email', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const first = yield* admin.act({
			'companies.create': [
				{
					name: 'Harbour',
					website: 'https://www.Harbour.test/',
					contacts: [{ full_name: 'Ana', email: 'Ana@Harbour.test', is_primary: true }]
				}
			]
		});
		expect(first.kind).toBe('committed');
		expect(
			pageOf(yield* admin.query({ companies: { fields: ['domain', 'stage'] } }), 'companies')
				.rows[0]
		).toMatchObject({ domain: 'harbour.test', stage: 'lead' });
		expect(
			yield* Effect.flip(
				admin.act({ 'companies.create': [{ name: 'Harbour again', domain: 'harbour.test' }] })
			)
		).toMatchObject({ _tag: 'ActRefused' });
		expect(
			yield* Effect.flip(
				admin.act({ 'contacts.create': [{ full_name: 'Ana twice', email: 'ana@harbour.test' }] })
			)
		).toMatchObject({ _tag: 'ActRefused' });
	}).pipe(Effect.scoped)
);

describe('companyKey', () => {
	it.each([
		['Harbour Pte. Ltd.', 'harbour'],
		['HARBOUR PRIVATE LIMITED', 'harbour'],
		['Harbour', 'harbour'],
		['A&B Co', 'a and b'],
		['Acme Sdn. Bhd.', 'acme'],
		['Ltd', 'ltd'],
		['Café Nordic AG', 'café nordic'],
		['港湾物流', '港湾物流']
	] as const)('%s → %s', (name, key) => {
		expect(companyKey(name)).toBe(key);
	});
});

it('plans one company for a name with and without its domain', () => {
	const lead = { website: null, industry: null, job_title: null, phone: null, email: null };
	const plan = planLeads(
		[
			{ ...lead, company: 'Harbour', domain: 'harbour.test', full_name: 'Ana' },
			{ ...lead, company: 'Harbour Pte. Ltd.', domain: null, full_name: 'Ben' }
		],
		{ companies: [], emails: new Set() },
		{ source: 'csv', owner: null }
	);
	expect(plan.companies.map((c) => [c.name, c.contacts.length])).toEqual([['Harbour', 2]]);
});

const sheet = {
	columns: ['Company', 'Website', 'Name', 'Email'],
	rows: [['HARBOUR PTE. LTD.', 'https://harbour.test', 'Ben Tan', 'ben@harbour.test']]
};
const convert = Layer.succeed(Convert, {
	targets: [],
	convert: () => Port.unavailable('convert'),
	ingest: () =>
		Effect.succeed({
			kind: 'data' as const,
			json: { sheets: [sheet] },
			images: [],
			meta: { stats: { pages: null, bytes: 1, cpuMs: 0, wallMs: 0 } }
		})
});

it.live('one company however it arrives: the form, a spreadsheet, Apollo and a second create', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ ports: convert });
		const admin = yield* t.as(t.admin);
		const count = Effect.map(
			admin.query({ companies: { fields: ['name', 'company_key'] } }),
			(answer) => pageOf(answer, 'companies').rows
		);
		// the form (and the agent, through the same create)
		const created = yield* admin.act({ 'companies.create': [{ name: 'Harbour' }] });
		if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
		const harbour = recordOf(created.records, 'companies').id;
		// the database computes the key exactly as the importer plans with it
		expect(yield* count).toMatchObject([{ name: 'Harbour', company_key: companyKey('Harbour') }]);

		// a spreadsheet naming it differently joins it, adding its PIC
		const upload = yield* admin.upload('import_leads.$input.file', {
			name: 'leads.csv',
			mime: 'text/csv',
			bytes: new TextEncoder().encode('x')
		});
		if (upload.kind !== 'committed') throw new Error(JSON.stringify(upload));
		yield* admin.run('import_leads', { file: upload.output }, JobResult);
		yield* t.run_due();

		// Apollo naming it a third way joins it too
		const apollo = yield* admin.act({
			'sys_integration.create': [{ integration: 'apollo', name: 'Apollo' }]
		});
		if (apollo.kind !== 'committed') throw new Error(JSON.stringify(apollo));
		const apolloId = recordOf(apollo.records, 'sys_integration').id;
		t.fakes.links.answer = () =>
			Effect.succeed({
				status: 200,
				body: {
					contacts: [
						{
							id: 'apollo-cara',
							updated_at: '2026-10-01T00:00:00.000+00:00',
							name: 'Cara Lim',
							email: 'cara@harbour.test',
							organization: { name: 'Harbour Private Limited', primary_domain: 'harbour.test' }
						}
					],
					pagination: { total_pages: 1 }
				}
			});
		yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apolloId });
		yield* t.run_due();
		expect((yield* runRows(t, 'import_leads')).map((run) => run.state)).toEqual([
			'succeeded',
			'succeeded'
		]);
		expect((yield* count).map((row) => row.name)).toEqual(['Harbour']);
		expect(
			pageOf(
				yield* admin.query({
					contacts: { output: 'crm', where: { company_id: { eq: harbour } }, fields: ['email'] }
				}),
				'contacts'
			)
				.rows.map((row) => row.email)
				.sort()
		).toEqual(['ben@harbour.test', 'cara@harbour.test']);

		// a person creating it again is told which record it is
		const refused = yield* Effect.flip(
			admin.act({ 'companies.create': [{ name: 'Harbour Pte Ltd' }] })
		);
		expect(refused).toMatchObject({ _tag: 'ActRefused' });
		expect(refused.message).toContain('Harbour');

		// researched once, on create, and never by a later edit
		const researched = (yield* runRows(t, 'research_lead')).length;
		expect(researched).toBe(1);
		const [row] = pageOf(
			yield* admin.query({
				companies: { where: { id: { eq: harbour } }, fields: ['revision'], limit: 1 }
			}),
			'companies'
		).rows;
		yield* admin.act({
			'companies.update': [
				{ target: { id: harbour, revision: Number(row?.['revision']) }, set: { notes: 'Edited' } }
			]
		});
		yield* t.run_due();
		expect((yield* runRows(t, 'research_lead')).length).toBe(researched);
	}).pipe(Effect.scoped)
);

it.live('two racing creates of one company leave one row', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const outcomes = yield* Effect.all(
			[
				admin.act({ 'companies.create': [{ name: 'Quay Pte Ltd', source: 'csv' }] }),
				admin.act({ 'companies.create': [{ name: 'QUAY', source: 'apollo' }] })
			].map(Effect.result),
			{ concurrency: 'unbounded' }
		);
		expect(outcomes.filter(Result.isSuccess)).toHaveLength(1);
		expect(
			pageOf(yield* admin.query({ companies: { fields: ['name'] } }), 'companies').rows
		).toHaveLength(1);
	}).pipe(Effect.scoped)
);

/** The contacts search the Apollo sync sends. */
const ContactSearch = Schema.Struct({
	path: Schema.String,
	body: Schema.Struct({ page: Schema.Number, per_page: Schema.Number })
});
/** One saved Apollo contact, changed `minute` minutes into the day; every third shares a company. */
const savedContact = (n: number, minute = n) => ({
	id: `apollo-${n}`,
	updated_at: new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString(),
	name: `Lead ${n}`,
	email: `lead${n}@company${n % 3}.test`,
	organization: { name: `Company ${n % 3}`, primary_domain: `company${n % 3}.test` }
});

it.live('the Apollo sync reads every page once, then only the contacts Apollo changed since', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const created = yield* admin.act({
			'sys_integration.create': [{ integration: 'apollo', name: 'Apollo' }]
		});
		if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
		const apollo = recordOf(created.records, 'sys_integration').id;
		// oldest change first; Apollo answers newest first, a page at a time
		let saved = Array.from({ length: 150 }, (_, i) => savedContact(i + 1));
		let searches = 0;
		t.fakes.links.answer = (_instance, raw) => {
			const search = Schema.decodeUnknownOption(ContactSearch)(raw);
			if (search._tag === 'None' || search.value.path !== '/api/v1/contacts/search')
				return Effect.succeed({ status: 200, body: { organization: null, person: null } });
			searches++;
			const { page, per_page } = search.value.body;
			const newestFirst = [...saved].reverse();
			return Effect.succeed({
				status: 200,
				body: {
					contacts: newestFirst.slice((page - 1) * per_page, page * per_page),
					pagination: { total_pages: Math.ceil(saved.length / per_page) }
				}
			});
		};
		const pics = Effect.map(
			admin.query({
				contacts: {
					output: 'crm',
					where: { email: { like: 'lead%' } },
					fields: ['email'],
					limit: 1_000
				}
			}),
			(answer) =>
				pageOf(answer, 'contacts')
					.rows.map((row) => String(row['email']))
					.sort()
		);
		yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apollo });
		yield* t.run_due();
		expect(searches).toBe(2);
		expect(yield* pics).toHaveLength(150);

		// nothing changed in Apollo: one request, and nothing written
		searches = 0;
		yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apollo });
		expect(searches).toBe(1);

		// a contact Apollo changed and one it added are read on the next pass
		saved = [
			...saved.filter((contact) => contact.id !== 'apollo-3'),
			savedContact(151),
			{ ...savedContact(3, 200), email: 'lead3.new@company0.test' }
		];
		yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apollo });
		yield* t.run_due();
		expect(yield* pics).toEqual(
			expect.arrayContaining(['lead151@company1.test', 'lead3.new@company0.test'])
		);
		expect(yield* pics).toHaveLength(152);
	}).pipe(Effect.scoped)
);
