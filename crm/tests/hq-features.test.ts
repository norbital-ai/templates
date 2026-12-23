import { expect, it } from '@effect/vitest';
import { Effect, Layer, Schema } from 'effect';
import { Instant } from '@norbital-ai/fuselage';
import { Convert, Port } from '@norbital-ai/fuselage/engine';
import { JobResult } from '@norbital-ai/fuselage-cli/test';
import { linkCitations, parseResearch, parseUseCase } from '../src/lib/research.js';
import { answeringModel, scriptedModel } from './model.js';
import { pageOf, recordOf, runRows, targetOf, webSearch, workspace } from './workspace.js';

it('parses cited company research into clean markdown, references, and linked citations', () => {
	const raw = [
		'## Overview',
		'',
		'What it does. Acme regulates construction safety [1][2].',
		'',
		'## References',
		'',
		'[1] [Acme Charter](https://acme.example.org/charter)',
		'[2] [Annual Report](https://reports.example.com/2026)'
	].join('\n');

	const parsed = parseResearch(raw);
	expect(parsed.references).toHaveLength(2);
	expect(parsed.references[0]).toMatchObject({
		n: 1,
		title: 'Acme Charter',
		url: 'https://acme.example.org/charter',
		host: 'acme.example.org'
	});
	expect(parsed.markdown).toContain('**What it does.**');
	expect(parsed.markdown).toContain('[[1]](#hq-ref-1)');
	expect(parsed.markdown).toContain('[[2]](#hq-ref-2)');
	expect(parsed.markdown).not.toContain('Acme Charter');
});

it('parses use cases into title + body and links shared citations', () => {
	const parsed = parseResearch('[1] [Official Notice](https://notice.example.org/1)');
	const uc = parseUseCase('Field inspection: Mobile checklists with timestamped photos [1].');
	expect(uc.title).toBe('Field inspection');
	expect(linkCitations(uc.body, parsed.byNumber)).toBe(
		'Mobile checklists with timestamped photos [[1]](#hq-ref-1).'
	);
});

it.live(
	'supports multiple recordings per meeting with isolated speakers and auto-writes minutes',
	() =>
		Effect.gen(function* () {
			const model = scriptedModel([
				{
					summary: '- Covered FX volume and onboarding timeline.',
					decisions: ['Proceed with FX account review'],
					requirements: ['Settle suppliers in USD and EUR'],
					actions: []
				}
			]);
			let call = 0;
			const convert = Layer.succeed(Convert, {
				targets: [],
				convert: () => Port.unavailable('convert'),
				ingest: () =>
					Effect.sync(() => {
						call += 1;
						const text =
							call === 1
								? 'Part one covers wholesale shipping.'
								: 'Part two covers USD and EUR FX settlements.';
						return {
							kind: 'document' as const,
							html: `<section data-speaker="S1" data-start="0" data-end="4"><time>00:00:00</time> ${text}</section>`,
							images: [],
							meta: { stats: { pages: null, bytes: 3, cpuMs: 0, wallMs: 0 } }
						};
					})
			});
			const t = yield* workspace({
				now: '2026-10-01T02:00:00Z',
				ports: Layer.merge(model.ports, convert)
			});
			const admin = yield* t.as(t.admin);
			const [u1, u2] = yield* Effect.all([
				admin.upload('meeting_recordings.audio', {
					name: 'part1.m4a',
					mime: 'audio/mp4',
					bytes: new Uint8Array([1, 2])
				}),
				admin.upload('meeting_recordings.audio', {
					name: 'part2.m4a',
					mime: 'audio/mp4',
					bytes: new Uint8Array([3, 4])
				})
			]);
			if (u1.kind !== 'committed' || u2.kind !== 'committed') throw new Error('upload failed');
			const created = yield* admin.act({
				'activities.create': [
					{
						kind: 'meeting',
						subject: 'Multi-part call',
						occurred_at: Instant.make('2026-10-01T02:00:00Z')
					}
				]
			});
			if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
			const meetingId = recordOf(created.records, 'activities', 0).id;

			const recs = yield* admin.act({
				'meeting_recordings.create': [
					{ meeting: meetingId, title: 'Part 1', audio: u1.output },
					{ meeting: meetingId, title: 'Part 2', audio: u2.output }
				]
			});
			expect(recs.kind).toBe('committed');
			yield* t.run_due();

			const recRows = pageOf(
				yield* admin.query({
					meeting_recordings: {
						where: { meeting: { eq: meetingId } },
						speakers: { fields: ['label'] }
					}
				}),
				'meeting_recordings'
			).rows;
			expect(recRows).toHaveLength(2);
			expect(recRows.every((r) => r['transcription'] === 'done')).toBe(true);
			const speakersShape = Schema.Array(Schema.Struct({ label: Schema.String }));
			for (const row of recRows) {
				const parsedSpeakers = Schema.decodeUnknownSync(speakersShape)(row['speakers']);
				expect(parsedSpeakers).toHaveLength(1);
				expect(parsedSpeakers[0]?.label).toBe('S1');
			}

			// Minutes were auto-generated from both recordings' transcriptions.
			const notesRuns = yield* runRows(t, 'meeting_notes');
			expect(notesRuns.length).toBeGreaterThanOrEqual(1);
			expect(model.prompts.at(-1)).toContain('wholesale shipping');
			expect(model.prompts.at(-1)).toContain('USD and EUR FX settlements');
			const actRow = pageOf(
				yield* admin.query({ activities: { where: { id: { eq: meetingId } }, fields: ['notes'] } }),
				'activities'
			).rows[0];
			expect(String(actRow?.['notes'] ?? '')).toContain('Proceed with FX account review');
			expect(String(actRow?.['notes'] ?? '')).toContain(
				'## Requirements\n\n- Settle suppliers in USD and EUR'
			);
		}).pipe(Effect.scoped)
);

it.live('research_lead evaluates the runtime products and offering_settings', () =>
	Effect.gen(function* () {
		const model = scriptedModel([
			{
				findings: 'Pacific Wholesale moves bulk goods across borders [1].',
				use_cases: ['FX & Cross-Border Payments: Large USD/CNY supplier settlements [1].'],
				angle: 'Focus on FX spread savings.',
				sources: [{ url: 'https://pacific.example.com', title: 'Pacific Wholesale' }]
			}
		]);
		const t = yield* workspace({
			now: '2026-10-01T02:00:00Z',
			ports: model.ports,
			host: webSearch
		});
		const admin = yield* t.as(t.admin);
		yield* admin.act({
			'offering_settings.create': [
				{
					seller_name: 'Example Payments',
					offering_summary: 'Global business accounts, FX and cross-border payments.',
					research_focus: 'Check cross-border trade volume and foreign currency exposure.'
				}
			],
			'products.create': [
				{
					name: 'FX & Cross-Border Payments',
					category: 'Treasury & FX',
					summary: 'Multi-currency conversions and international wires.',
					fit_criteria:
						'Ideal for wholesale trading companies moving large quantities of goods across borders.'
				}
			]
		});
		const comp = yield* admin.act({ 'companies.create': [{ name: 'Pacific Wholesale' }] });
		if (comp.kind !== 'committed') throw new Error(JSON.stringify(comp));
		const companyId = recordOf(comp.records, 'companies', 0).id;

		yield* t.run_due();

		const updated = pageOf(
			yield* admin.query({
				companies: {
					where: { id: { eq: companyId } },
					fields: ['research', 'research_error', 'use_cases']
				}
			}),
			'companies'
		).rows[0];
		expect(updated?.['research_error']).toBeNull();
		expect(model.prompts[0]).toContain('Example Payments');
		expect(model.prompts[0]).toContain('FX & Cross-Border Payments');
		expect(model.prompts[0]).toContain('wholesale trading companies');
		expect(String(updated?.['research'] ?? '')).toContain('Pacific Wholesale moves bulk goods');
		expect(updated?.['use_cases']).toEqual([
			'FX & Cross-Border Payments: Large USD/CNY supplier settlements [1].'
		]);
	}).pipe(Effect.scoped)
);

it.live(
	'sweeps unresearched companies in batches and extracts profile from company documents in the same automation',
	() =>
		Effect.gen(function* () {
			const model = answeringModel((prompt) => {
				if (prompt.includes('Unresearched Co') && prompt.includes('Offering summary')) {
					return {
						findings: 'Unresearched Co imports electronics across ASEAN [1].',
						use_cases: ['FX & Cross-Border Payments: Multi-currency supplier wires [1].'],
						angle: 'Focus on FX savings.',
						sources: [{ url: 'https://delta.example.com', title: 'Unresearched Co' }]
					};
				}
				if (prompt.includes('business nature or industry')) {
					return {
						industry: 'Electronics wholesale',
						description: 'Imports and distributes electronics across ASEAN.',
						preferences: [{ topic: 'Currency', preference: 'Settles in USD and SGD', sources: [] }]
					};
				}
				return {
					findings: 'Researched [1].',
					use_cases: [],
					angle: '',
					sources: [{ url: 'https://example.com', title: 'Example' }]
				};
			});
			const t = yield* workspace({
				now: '2026-10-01T02:00:00Z',
				ports: model.ports,
				host: webSearch
			});
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'offering_settings.create': [
					{
						seller_name: 'Example Payments',
						offering_summary: 'Global accounts and FX.',
						research_focus: 'Cross-border trade flows.'
					}
				]
			});
			const two = yield* admin.act({
				'companies.create': [{ name: 'Already Researched Co' }, { name: 'Unresearched Co' }]
			});
			if (two.kind !== 'committed') throw new Error('create failed');
			const alreadyId = recordOf(two.records, 'companies', 0).id;
			const unresearchedId = recordOf(two.records, 'companies', 1).id;
			yield* t.run_due();
			// Reset Unresearched Co to unresearched and add an activity, while keeping Already Researched Co researched.
			const unresearched = yield* targetOf(t, 'companies', unresearchedId);
			const already = yield* targetOf(t, 'companies', alreadyId);
			yield* admin.act({
				'companies.update': [
					{
						target: already,
						set: { research: 'Existing', researched_at: Instant.make('2026-09-01T00:00:00Z') }
					},
					{
						target: unresearched,
						set: { research: null, researched_at: null, profiled_at: null, industry: null }
					}
				],
				'activities.create': [
					{
						kind: 'note',
						subject: 'FX needs',
						company: unresearchedId,
						detail: 'Settles in USD and SGD.'
					}
				]
			});
			// the evidence's effects queue its customer's profile, which waits for the evidence to settle
			yield* t.run_due();
			t.clock.advance('10min');
			yield* t.run_due();
			const refreshed = pageOf(
				yield* admin.query({
					companies: {
						where: { id: { eq: unresearchedId } },
						fields: ['research', 'industry', 'description', 'researched_at', 'profiled_at']
					}
				}),
				'companies'
			).rows[0];
			expect(refreshed?.['researched_at']).not.toBeNull();
			expect(refreshed?.['profiled_at']).not.toBeNull();
			expect(refreshed?.['industry']).toBe('Electronics wholesale');

			// Running sweep `{}` when all companies already have `researched_at` triggers zero new research calls.
			const beforeSweep = model.prompts.length;
			yield* admin.run('research_lead', {}, JobResult);
			yield* t.run_due();
			expect(model.prompts.length).toBe(beforeSweep);
		}).pipe(Effect.scoped)
);

it.live(
	'runs exactly one infer call per lead across research, projects and outreach, and never re-researches unless manually triggered for that specific company',
	() =>
		Effect.gen(function* () {
			let runCount = 0;
			const model = answeringModel(() => {
				runCount += 1;
				return {
					findings: `### Company research\nV${runCount} operates regional vessels [1].\n\n### PIC research\nDirector oversees fleet ops [1].`,
					use_cases: ['FX & Cross-Border Payments: Multi-currency port settlements [1].'],
					angle: 'Lead with FX savings on bunker settlements.',
					sources: [{ url: 'https://vessel.example.com', title: 'Vessel Co' }],
					pic_seniority: 'owner',
					projects: [
						'Automate USD/SGD bunker payment rails',
						'Multi-currency port disbursement cards'
					],
					outreach: {
						subject: 'Cutting FX spread on Vessel Co settlements',
						body: 'Hi Alex, saw your regional fleet expansion.'
					}
				};
			});
			const t = yield* workspace({
				now: '2026-10-01T02:00:00Z',
				ports: model.ports,
				host: webSearch
			});
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'outreach_settings.create': [{ projects_prompt: 'Propose 2–3 FX/payment projects.' }]
			});
			const created = yield* admin.act({
				'companies.create': [
					{
						name: 'Vessel Co',
						contacts: [
							{
								full_name: 'Alex Tan',
								job_title: 'Managing Director',
								email: 'alex@vessel.example.com',
								is_primary: true
							}
						]
					}
				]
			});
			if (created.kind !== 'committed') throw new Error('create failed');
			const companyId = recordOf(created.records, 'companies', 0).id;
			yield* t.run_due();

			// Exactly ONE infer call handled the research, PIC seniority, potential projects and outreach draft.
			expect(model.prompts).toHaveLength(1);
			const [companyRow] = pageOf(
				yield* admin.query({
					companies: {
						where: { id: { eq: companyId } },
						fields: ['research', 'researched_at']
					}
				}),
				'companies'
			).rows;
			expect(companyRow?.['researched_at']).not.toBeNull();
			expect(String(companyRow?.['research'] ?? '')).toContain('V1 operates regional vessels');
			expect(
				pageOf(
					yield* admin.query({
						potential_projects: { where: { company: { eq: companyId } }, fields: ['summary'] }
					}),
					'potential_projects'
				).rows
			).toHaveLength(2);
			expect(
				pageOf(
					yield* admin.query({
						tasks: { where: { company: { eq: companyId } }, fields: ['subject'] }
					}),
					'tasks'
				).rows
			).toHaveLength(1);

			// Sweep `{}` and batch `{ companies: [companyId], force: true }` NEVER re-research an already-researched company.
			yield* admin.run('research_lead', {}, JobResult);
			yield* admin.run('research_lead', { companies: [companyId], force: true }, JobResult);
			yield* t.run_due();
			expect(model.prompts).toHaveLength(1);

			// Only an explicit manual trigger for THAT specific company (`{ company, force: true }`) re-researches it.
			yield* admin.run('research_lead', { company: companyId, force: true }, JobResult);
			yield* t.run_due();
			expect(model.prompts).toHaveLength(2);
		}).pipe(Effect.scoped)
);

it.live('researches a new lead on a workspace with no products or offering settings', () =>
	Effect.gen(function* () {
		const model = answeringModel(() => ({
			findings: 'Repairs harbour cranes [1].',
			use_cases: ['Maintenance log: One record per crane [1].'],
			angle: 'Less downtime.',
			sources: [{ url: 'https://cranes.example.com', title: 'Crane Works' }]
		}));
		const t = yield* workspace({ ports: model.ports, host: webSearch });
		const admin = yield* t.as(t.admin);
		const created = yield* admin.act({
			'companies.create': [{ name: 'Crane Works', website: 'https://cranes.example.com' }]
		});
		if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
		yield* t.run_due();
		expect(model.prompts).toHaveLength(1);
		expect(model.prompts[0]).toContain('Research Crane Works (https://cranes.example.com)');
		const row = pageOf(
			yield* admin.query({
				companies: { fields: ['research', 'research_error', 'researched_at', 'use_cases'] }
			}),
			'companies'
		).rows[0];
		expect(row).toMatchObject({
			research_error: null,
			use_cases: ['Maintenance log: One record per crane [1].']
		});
		expect(row?.['researched_at']).not.toBeNull();
		expect(String(row?.['research'])).toBe(
			'## Company research\n\nRepairs harbour cranes [1].\n\n## References\n\n[1] [Crane Works](https://cranes.example.com)'
		);
	}).pipe(Effect.scoped)
);
