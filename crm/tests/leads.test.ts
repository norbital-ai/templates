/**
 * Leads from CSV and Apollo are read into one shape and planned against what is stored, and a company is one row however
 * it arrives (the form, the agent, a spreadsheet, Apollo): one per `company_key`, domain and UEN; one PIC per email.
 */
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, Layer, Result, Schema } from 'effect';
import { Convert, Port } from '@norbital-ai/fuselage/engine';
import { committed, JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import {
	apolloContactRows,
	companyKey,
	domainOf,
	leadsFromSheet,
	planLeads
} from '../src/lib/leads.js';
import { idOf, runRows, sharedWorkspace } from './workspace.js';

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
	name: 'Leads',
	columns: ['Company', 'Website', 'Name', 'Email'],
	rows: [
		['HARBOUR MERGE PTE. LTD.', 'https://harbour-merge.test', 'Ben Tan', 'ben@harbour-merge.test']
	]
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

const ContactSearch = Schema.Struct({
	path: Schema.String,
	body: Schema.Struct({ page: Schema.Number, per_page: Schema.Number })
});
const savedContact = (n: number, minute = n) => ({
	id: `apollo-${n}`,
	updated_at: new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString(),
	name: `Lead ${n}`,
	email: `lead${n}@company${n % 3}.test`,
	organization: { name: `Company ${n % 3}`, primary_domain: `company${n % 3}.test` }
});

layer(sharedWorkspace({ ports: convert }), { excludeTestServices: true })('leads', (it) => {
	it.effect('a company is one per domain however it is written, and a PIC one per email', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const first = yield* admin.create.companies([
				{
					name: 'Harbour Unique',
					website: 'https://www.Harbour-Unique.test/',
					contacts: [{ full_name: 'Ana', email: 'Ana@Harbour-Unique.test', is_primary: true }]
				}
			]);
			const id = committed(first).of('companies').id;
			expect(
				(yield* admin.query.companies({ name: 'default', where: { id: { eq: id } } })).rows[0]
			).toMatchObject({ domain: 'harbour-unique.test', stage: 'lead' });
			expect(
				yield* Effect.flip(
					admin.create.companies([{ name: 'Harbour Unique again', domain: 'harbour-unique.test' }])
				)
			).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* Effect.flip(
					admin.create.contacts([{ full_name: 'Ana twice', email: 'ana@harbour-unique.test' }])
				)
			).toMatchObject({ _tag: 'ActRefused' });
		})
	);

	it.effect(
		'one company however it arrives: the form, a spreadsheet, Apollo and a second create',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const created = yield* admin.create.companies([{ name: 'Harbour Merge' }]);
				const harbour = committed(created).of('companies').id;
				const count = Effect.map(
					admin.query.companies({ name: 'default', where: { id: { eq: harbour } } }),
					(answer) => answer.rows
				);
				expect(yield* count).toMatchObject([
					{ name: 'Harbour Merge', company_key: companyKey('Harbour Merge') }
				]);

				const upload = yield* admin.upload('import_leads.$input.file', {
					name: 'leads.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode('x')
				});
				if (upload.kind !== 'committed') throw new Error(JSON.stringify(upload));
				yield* admin.run('import_leads', { file: upload.output }, JobResult);
				yield* t.run_due();

				const apollo = yield* admin.create.sys_integration([
					{ integration: 'apollo', name: 'Apollo Merge' }
				]);
				const apolloId = committed(apollo).of('sys_integration').id;
				t.fakes.links.answer = () =>
					Effect.succeed({
						status: 200,
						body: {
							contacts: [
								{
									id: 'apollo-cara',
									updated_at: '2026-10-01T00:00:00.000+00:00',
									name: 'Cara Lim',
									email: 'cara@harbour-merge.test',
									organization: {
										name: 'Harbour Merge Private Limited',
										primary_domain: 'harbour-merge.test'
									}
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
				expect(
					(yield* admin.query.contacts({
						name: 'crm',
						where: { company_id: { eq: harbour } }
					})).rows
						.map((row) => row.email)
						.sort()
				).toEqual(['ben@harbour-merge.test', 'cara@harbour-merge.test']);

				const refused = yield* Effect.flip(
					admin.create.companies([{ name: 'Harbour Merge Pte Ltd' }])
				);
				expect(refused).toMatchObject({ _tag: 'ActRefused' });
				expect(refused.message).toContain('Harbour Merge');

				const researchedBefore = (yield* runRows(t, 'research_lead')).length;
				const [row] = (yield* admin.query.companies({
					name: 'default',
					where: { id: { eq: harbour } },
					limit: 1
				})).rows;
				yield* admin.update.companies([
					{
						target: { id: harbour, revision: Number(row?.['revision']) },
						set: { notes: 'Edited' }
					}
				]);
				yield* t.run_due();
				expect((yield* runRows(t, 'research_lead')).length).toBe(researchedBefore);
			})
	);

	it.effect('two racing creates of one company leave one row', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const outcomes = yield* Effect.all(
				[
					admin.create.companies([{ name: 'Quay Race Pte Ltd', source: 'csv' }]),
					admin.create.companies([{ name: 'QUAY RACE', source: 'apollo' }])
				].map(Effect.result),
				{ concurrency: 'unbounded' }
			);
			expect(outcomes.filter(Result.isSuccess)).toHaveLength(1);
			expect(
				(yield* admin.query.companies({
					name: 'default',
					where: { company_key: { eq: 'quay race' } }
				})).rows
			).toHaveLength(1);
		})
	);

	it.effect(
		'the Apollo sync reads every page once, then only the contacts Apollo changed since',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const created = yield* admin.create.sys_integration([
					{ integration: 'apollo', name: 'Apollo Paged' }
				]);
				const apollo = committed(created).of('sys_integration').id;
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
					admin.query.contacts({ name: 'crm', where: { email: { like: 'lead%' } }, limit: 1_000 }),
					(answer) => answer.rows.map((row) => String(row['email'])).sort()
				);
				yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apollo });
				yield* t.run_due();
				expect(searches).toBe(2);
				expect(yield* pics).toHaveLength(150);

				searches = 0;
				yield* t.syncs.read('apollo_contacts.sync.apollo', { instance: apollo });
				expect(searches).toBe(1);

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
			})
	);
});
