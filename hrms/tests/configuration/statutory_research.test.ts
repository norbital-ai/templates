// Run the research automation against a synthetic rule set, scripted model replies and a local web reader.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, WebRead, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Unavailable } from '@norbital-ai/fuselage/errors';
import { Effect, Layer } from 'effect';
import { lawOn } from '../../src/data/model/jurisdiction/service/law.ts';
import { isJsonObject } from '../../src/lib/foundation.ts';
import {
	FAMILIES,
	WHOLE_ROW,
	officialSource
} from '../../src/data/model/statutory_finding/service/research.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	lawAt,
	lawWith,
	uuid,
	refusal,
	ruleFixture,
	storedQuery,
	storedReader,
	workspace
} from '../kit.ts';

const NOW = '2026-11-05T02:00:00.000Z';
const ENTITY = idOf('entity', '11111111-1111-4111-8111-111111111111');
// The URLs exercise the source classifier. WebRead never leaves this test.
const researchRules = (code: string) => {
	const base = lawWith(ruleFixture(code), {
		lookup: { fund_rates: { band: 0.071, ceiling: 0.083 }, unrelated: { role: 'OTHER_ROLE' } },
		statutory_contribution_catalog: {
			FUND: {
				employer_amount: 'return ctx.subtotals.ORDINARY_WAGES * ctx.lookup.fund_rates.band;',
				references: [{ title: 'Fixture fund rules', url: 'https://www.hasil.gov.my/rules' }]
			}
		}
	});
	if (code !== 'ZF') return base;
	return {
		...base,
		jurisdiction_change: [
			...base.jurisdiction_change,
			{
				id: uuid(884),
				jurisdiction_code: code,
				effective_from: '2027-01-01',
				law: {
					lookup: {
						fund_rates: { band: 0.094, ceiling: 0.108 },
						unrelated: { role: 'OTHER_ROLE' }
					},
					statutory_contribution_catalog: {
						FUND: {
							description: 'Second band starts in January 2027',
							references: [
								{ title: 'Revised fund schedule', url: 'https://www.hasil.gov.my/schedule' }
							]
						}
					}
				}
			}
		]
	};
};
const law = (code: string) => ({
	...researchRules(code),
	entity: [{ id: ENTITY, name: 'Entity', settings_code: code, time_zone: 'Asia/Kuala_Lumpur' }],
	pay_group: [
		{
			id: '11111111-1111-4111-8111-000000000008',
			entity_id: ENTITY,
			name: 'Monthly',
			payment_schedule: {
				frequency: 'MONTHLY',
				business_day: 'PREVIOUS',
				non_working_weekdays: [0, 6],
				short_month: 'LAST_DAY',
				pay_cutoff_day: 1,
				pay_days: [25]
			}
		}
	],
	entity_change: [
		{
			id: '22222222-2222-4222-8222-222222222222',
			entity_id: ENTITY,
			effective_from: '2025-01-01'
		}
	]
});
/** A value under these keys, wherever one of them is missing. */
const at = (value: unknown, ...path: readonly string[]): unknown =>
	path.reduce<unknown>((held, key) => (isJsonObject(held) ? held[key] : undefined), value);
const FUND = ['statutory_contribution_catalog', 'FUND', 'lookup'] as const;
/** The row's table as the fixture's law holds it today: a change to one value carries the rest of it. */
const HELD_LOOKUP = at(
	lawAt('ZZ', NOW.slice(0, 10)).rows.statutory_contribution_catalog.find(
		(row) => row.code === 'FUND'
	),
	'lookup'
);
const HELD = at(HELD_LOOKUP, 'rate');
const answer = (value: unknown) => ({
	content: JSON.stringify(value),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});
/** An agent that calls `refuse`: the inference fails `invalid` with its message. */
const refuses = (message: string) => ({
	content: '',
	tool_calls: [{ id: 'refuse-1', name: 'refuse', input: { message } }],
	finish: 'tool' as const,
	usage: { input: 0, output: 0 }
});
type Turn = ReturnType<typeof answer> | ReturnType<typeof refuses>;
const found = (...findings: readonly object[]) => answer({ findings, new_sources: [] });
const quiet = found();
/** One answer per research agent of a run, all at once: these, then nothing from the rest. */
const AGENTS = FAMILIES.length + 1;
const round = (...answers: readonly Turn[]) => [
	...answers,
	...Array.from({ length: AGENTS - answers.length }, () => quiet)
];
const CITATION = 'Act A2001';
const OFFICIAL = 'https://www.kwsp.gov.my/act-a2001.pdf';
const finding = (over: object = {}) => ({
	instrument: CITATION,
	title: 'Employee rate raised',
	fit: 'VALUE',
	families: ['statutory_contribution_catalog'],
	source_urls: [OFFICIAL],
	source_quote: 'The employee rate becomes 12% from 1 March 2027.',
	...over
});
const rate = (over: object = {}) => ({
	row_code: 'FUND',
	field_path: 'lookup.rate',
	new_value: 0.12,
	effective_from: '2027-03-01',
	...over
});
const ledger = Effect.fnUntraced(function* (t: Kit) {
	const got = yield* storedQuery(t, {
		statutory_finding: { limit: 1000 },
		jurisdiction_change: { where: { finding_id: { is_null: false } }, limit: 1000 },
		statutory_source: { limit: 1000 }
	});
	return {
		findings: got.statutory_finding.rows,
		changes: got.jurisdiction_change.rows.toSorted((left, right) =>
			left.effective_from.localeCompare(right.effective_from)
		),
		sources: got.statutory_source.rows
	};
});
/** The company's law as the workspace holds it on a day. */
const lawOf = (t: Kit, on: string) =>
	lawOn(storedReader(t), [{ entity: ENTITY, on }]).pipe(
		Effect.map(([found]) => {
			assert.ok(found !== undefined, `No law on ${on}`);
			return found;
		})
	);
/** The employee rate the workspace's law holds on a day. */
const rateOn = (t: Kit, on: string) =>
	lawOf(t, on).pipe(
		Effect.map((found) =>
			at(
				found.rows.statutory_contribution_catalog.find((row) => row.code === 'FUND'),
				'lookup',
				'rate'
			)
		)
	);
/** The public web as a test holds it: these pages open, every other does not. */
const web = (pages: { readonly [url: string]: string }) =>
	Layer.succeed(WebRead, {
		read: (url) => {
			const text = pages[url];
			return text === undefined
				? Effect.fail(new Unavailable({ facility: 'web', reason: `${url} does not open` }))
				: Effect.succeed({ url, title: null, text });
		}
	});
const scenario = (
	turns: readonly Turn[],
	body: (t: Kit) => Effect.Effect<void, unknown>,
	code = 'ZZ',
	pages: { readonly [url: string]: string } = {}
) =>
	Effect.gen(function* () {
		yield* body(yield* TestWorkspace);
	}).pipe(
		Effect.provide(
			workspace({
				seed: law(code),
				now: NOW,
				ports: web(pages),
				fakes: { ai: { cassette: { strong: [...turns] } } },
				// this file is the research's own: its weekly schedule fires here, answered by the cassette
				crons_off: [],
				host: {
					agent: {
						host_tools: [
							{
								name: 'web_search',
								caller: 'script',
								description: 'The host search the cassette never calls.',
								input: { type: 'object' },
								read_only: true,
								behavior: {},
								call: async () => []
							}
						]
					}
				}
			})
		)
	);
const first = <A>(rows: readonly A[]): A => {
	const row = rows[0];
	if (row === undefined) throw new Error('no row');
	return row;
};
const research = (t: Kit, input: { code: string } = { code: 'ZZ' }) =>
	t.as(t.admin).pipe(
		Effect.andThen((admin) => admin.run('statutory_research', input, JobResult)),
		Effect.andThen(t.run_due())
	);
/** A finding a person decides, at its stored revision. */
const decide = (t: Kit, id: Id<'statutory_finding'>, status: 'CONFIRMED' | 'REJECTED') =>
	Effect.gen(function* () {
		const { statutory_finding } = yield* storedQuery(t, {
			statutory_finding: { where: { id: { eq: id } }, limit: 1 }
		});
		const admin = yield* t.as(t.admin);
		yield* admin.act({
			'statutory_finding.update': [{ target: first(statutory_finding.rows), set: { status } }]
		});
		yield* t.run_due();
	});
const confirm = (t: Kit, id: Id<'statutory_finding'>) => decide(t, id, 'CONFIRMED');

describe('statutory research', () => {
	it.live('detects a changed rate, files it unconfirmed and dated on the law', () =>
		scenario([...round(found(finding())), answer({ changes: [rate()] })], (t) =>
			Effect.gen(function* () {
				yield* research(t);
				const { findings, changes } = yield* ledger(t);
				assert.equal(findings.length, 1);
				assert.equal(findings[0]?.status, 'PROPOSED');
				assert.equal(findings[0]?.instrument_key, 'act-a2001');
				assert.equal(changes.length, 1);
				assert.equal(typeof HELD, 'number');
				assert.notEqual(HELD, 0.12);
				assert.equal(changes[0]?.finding_id, findings[0]?.id);
				assert.equal(changes[0]?.effective_from, '2027-03-01');
				// the patch names the one lookup key that changed
				assert.deepEqual(changes[0]?.law, {
					statutory_contribution_catalog: { FUND: { lookup: { rate: 0.12 } } }
				});
				// filed, not in force
				assert.equal(yield* rateOn(t, '2027-03-01'), HELD);
			})
		)
	);

	it.live('finds nothing where nothing changed, and records that it looked', () =>
		scenario([...round(), ...round()], (t) =>
			Effect.gen(function* () {
				yield* research(t);
				const first = yield* ledger(t);
				assert.equal(first.findings.length, 0);
				assert.ok(first.sources.some((row) => row.status === 'ACTIVE'));
				assert.ok(first.sources.some((row) => row.url === 'https://www.hasil.gov.my'));
				t.clock.set('2026-11-12T02:00:00.000Z');
				yield* research(t);
				const second = yield* ledger(t);
				assert.ok(
					second.sources
						.filter((row) => row.status === 'ACTIVE')
						.every((row) => String(row.last_checked_on) === '2026-11-12')
				);
				const prompt = JSON.stringify(t.fakes.ai?.requests.at(-1));
				assert.ok(prompt.includes('www.hasil.gov.my'), 'the next run reads its active sources');
			})
		)
	);

	it.live('never adds a value the law already holds on its date', () =>
		scenario([...round(found(finding())), answer({ changes: [rate({ new_value: HELD })] })], (t) =>
			Effect.gen(function* () {
				yield* research(t);
				assert.equal((yield* ledger(t)).changes.length, 0);
			})
		)
	);

	it.live(
		'classifies a new scheme into its family; confirmed, the law holds the row from its date',
		() =>
			scenario(
				[
					...round(
						found(
							finding({
								instrument: 'Act A2003',
								title: 'New savings scheme',
								fit: 'ROW',
								source_quote: 'A savings scheme starts on 1 March 2027.'
							})
						)
					),
					answer({
						changes: [
							{
								row_code: 'NEW_SCHEME',
								field_path: WHOLE_ROW,
								new_value: {
									description: 'A savings scheme',
									kind: 'CONTRIBUTION',
									depends_on: [],
									subtotal: 'BASIC',
									employer_cost_subtotal: 'BASIC',
									lookup: { rate: 0.12 },
									eligibility: 'return true;',
									employee_amount: 'return 0;',
									employer_amount: 'return 0;'
								},
								effective_from: '2027-03-01'
							}
						]
					})
				],
				(t) =>
					Effect.gen(function* () {
						const scheme = (on: string) =>
							lawOf(t, on).pipe(
								Effect.map((found) =>
									found.rows.statutory_contribution_catalog.find((row) => row.code === 'NEW_SCHEME')
								)
							);
						yield* research(t);
						const before = yield* ledger(t);
						const id = first(before.findings).id;
						assert.equal(before.findings[0]?.fit, 'ROW');
						assert.deepEqual(before.findings[0]?.families, ['statutory_contribution_catalog']);
						assert.equal(yield* scheme('2027-03-01'), undefined);
						yield* confirm(t, id);
						const row = yield* scheme('2027-03-01');
						assert.ok(row !== undefined, 'the law holds the new row');
						// a row names its subtotal by code
						assert.equal(row.subtotal, 'BASIC');
						assert.equal(yield* scheme('2027-02-28'), undefined);
						assert.equal((yield* ledger(t)).findings[0]?.status, 'CONFIRMED');
					})
			)
	);

	it.live('keeps what no family can hold out of the ledger of changes', () =>
		scenario(
			round(
				found(
					finding({ title: 'Portable severance account', fit: 'STRUCTURAL', families: [] }),
					finding({ instrument: 'Act A2004', title: 'Family name invented', families: ['visa'] })
				)
			),
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.equal(findings.length, 2);
					assert.ok(findings.every((row) => row.fit === 'STRUCTURAL'));
					assert.equal(changes.length, 0);
					const refused = yield* refusal(confirm(t, first(findings).id));
					assert.equal(refused.key, 'errors.statutory_finding_structural');
				})
		)
	);

	it.live('files one finding across scopes, and merges a repeat into its sources', () =>
		scenario(
			[
				...round(found(finding(), finding({ instrument: 'ACT  A2001', title: 'Again' }))),
				answer({ changes: [rate()] }),
				...round(found(finding({ source_urls: [OFFICIAL, 'https://www.perkeso.gov.my/rates'] })))
			],
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.equal(findings.length, 1);
					assert.equal(changes.length, 1);
					const urls = findings[0]?.source_urls;
					assert.ok(Array.isArray(urls));
					assert.equal(urls.length, 2);
				})
		)
	);

	it.live('a delayed draft cannot change the law after a person confirms the finding', () =>
		scenario([...round(found(finding())), answer({ changes: [rate()] })], (t) =>
			Effect.gen(function* () {
				yield* research(t);
				const { id } = first((yield* ledger(t)).findings);
				yield* confirm(t, id);
				const approved = yield* ledger(t);
				yield* (yield* t.as(t.admin)).run(
					'statutory_filing',
					{
						code: 'ZZ',
						family: 'statutory_contribution_catalog',
						finding: id,
						answer: { changes: [rate({ effective_from: '2027-04-01', new_value: 0.21 })] }
					},
					JobResult
				);
				assert.deepEqual((yield* t.run_due()).failed, []);
				assert.deepEqual(yield* ledger(t), approved);
				assert.equal(yield* rateOn(t, '2027-04-01'), 0.12);
			})
		)
	);

	it.live('never proposes again what a person rejected', () =>
		scenario(
			[...round(found(finding())), answer({ changes: [rate()] }), ...round(found(finding()))],
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					const found = first((yield* ledger(t)).findings);
					yield* (yield* t.as(t.admin)).act({
						'statutory_finding.update': [{ target: found, set: { status: 'REJECTED' } }]
					});
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.equal(findings.length, 1);
					assert.equal(findings[0]?.status, 'REJECTED');
					assert.equal(changes.length, 1);
				})
		)
	);

	it.live('never re-files law already in force from a future date', () =>
		scenario(
			[
				...round(found(finding())),
				answer({ changes: [rate()] }),
				...round(found(finding({ instrument: 'Act A2002' }))),
				answer({ changes: [rate()] })
			],
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					yield* confirm(t, first((yield* ledger(t)).findings).id);
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.equal(findings.length, 2);
					assert.equal(changes.length, 1, 'the law already holds it from 2027-03-01');
				})
		)
	);

	it.live(
		'chains a staged law: each step is its own change, and confirming the finding puts them all in force, each from its date',
		() =>
			scenario(
				[
					...round(found(finding())),
					answer({
						changes: [
							rate({ new_value: 0.13, effective_from: '2027-07-01' }),
							rate({ new_value: 0.12, effective_from: '2027-03-01' })
						]
					})
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(
							changes.map((row) => [
								row.finding_id,
								row.effective_from,
								at(row.law, ...FUND, 'rate')
							]),
							[
								[first(findings).id, '2027-03-01', 0.12],
								[first(findings).id, '2027-07-01', 0.13]
							]
						);
						assert.equal(yield* rateOn(t, '2027-07-01'), HELD);
						yield* confirm(t, first(findings).id);
						assert.equal(yield* rateOn(t, '2027-02-28'), HELD);
						assert.equal(yield* rateOn(t, '2027-03-01'), 0.12);
						assert.equal(yield* rateOn(t, '2027-06-30'), 0.12);
						assert.equal(yield* rateOn(t, '2027-07-01'), 0.13);
					})
			)
	);

	it.live(
		'refuses to confirm without an official source, or with no change drafted: an undated one is noted for a person to date',
		() =>
			scenario(
				[
					...round(found(finding({ source_urls: ['https://example.com/news'] }))),
					answer({ changes: [rate({ effective_from: null })] })
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(changes, []);
						assert.match(String(first(findings).notes), /Undated/);
						const unofficial = yield* refusal(confirm(t, first(findings).id));
						assert.equal(unofficial.key, 'errors.statutory_finding_official_source');
						yield* (yield* t.as(t.admin)).act({
							'statutory_finding.update': [
								{ target: first(findings), set: { source_urls: [OFFICIAL] } }
							]
						});
						const undrafted = yield* refusal(confirm(t, first(findings).id));
						assert.equal(undrafted.key, 'errors.statutory_finding_changes_drafted');
					})
			)
	);

	it.live(
		'only a person activates what research proposes, and a moved source retires the old',
		() =>
			scenario(
				[
					...round(
						answer({
							findings: [],
							new_sources: [
								{
									url: 'https://www2.hasil.gov.my',
									title: 'New legal portal',
									replaces_url: 'https://www.hasil.gov.my'
								}
							]
						})
					),
					...round()
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const before = yield* ledger(t);
						const moved = first(before.sources.filter((row) => row.origin === 'AGENT'));
						assert.equal(moved.status, 'PROPOSED');
						yield* (yield* t.as(t.admin)).act({
							'statutory_source.update': [{ target: moved, set: { status: 'ACTIVE' } }]
						});
						yield* research(t);
						const after = yield* ledger(t);
						assert.equal(
							after.sources.find((row) => row.url === 'https://www.hasil.gov.my')?.status,
							'RETIRED'
						);
					})
			)
	);

	it.live(
		'a filed change is out of force until its finding is confirmed, and out again once it is rejected',
		() =>
			scenario([...round(found(finding())), answer({ changes: [rate()] })], (t) =>
				Effect.gen(function* () {
					yield* research(t);
					const { id } = first((yield* ledger(t)).findings);
					assert.equal(yield* rateOn(t, '2027-03-01'), HELD);
					yield* confirm(t, id);
					assert.equal(yield* rateOn(t, '2027-03-01'), 0.12);
					assert.equal(yield* rateOn(t, '2027-02-28'), HELD, 'from its date, not before');
					yield* decide(t, id, 'REJECTED');
					assert.equal(yield* rateOn(t, '2027-03-01'), HELD);
					assert.equal((yield* ledger(t)).changes.length, 1, 'the change stays on file');
				})
			)
	);

	it.live(
		'the Saturday cron runs one agent per family of each jurisdiction in use, all at once',
		() =>
			scenario(round(), (t) =>
				Effect.gen(function* () {
					t.clock.set('2026-11-07T03:00:00.000Z');
					yield* t.run_due();
					const asked = (t.fakes.ai?.requests ?? []).map((request) => JSON.stringify(request));
					assert.equal(asked.length, AGENTS);
					assert.ok(asked.every((prompt) => prompt.includes('# ZZ/')));
					assert.ok(
						FAMILIES.every((family) => asked.some((prompt) => prompt.includes(`# ZZ/${family}:`)))
					);
				})
			)
	);

	it.live(
		'each family agent puts every value of its family and its citation before the model',
		() =>
			scenario(round(), (t) =>
				Effect.gen(function* () {
					yield* research(t);
					const prompt = (t.fakes.ai?.requests ?? [])
						.map((request) => JSON.stringify(request))
						.find((asked) => asked.includes('# ZZ/statutory_contribution_catalog:'));
					assert.ok(prompt !== undefined);
					assert.ok(prompt.includes('The values of statutory_contribution_catalog in force'));
					assert.ok(prompt.includes('0.05'), 'the row values');
					assert.ok(prompt.includes('Fixture fund rules'), 'the row citations');
				})
			)
	);

	it.live(
		'passes scheduled future-dated law patches scoped to each family into discovery and drafting prompts',
		() =>
			scenario(
				[
					...round(
						found(
							finding({
								instrument: 'Fund Board 2027',
								title: 'Check 2027 Fund',
								families: ['jurisdiction'],
								source_urls: ['https://www.hasil.gov.my/schedule']
							})
						)
					),
					answer({ changes: [] })
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t, { code: 'ZF' });
						const requests = (t.fakes.ai?.requests ?? []).map((request) => JSON.stringify(request));
						const jurisdictionPrompt = requests.find((asked) =>
							asked.includes('# ZF/jurisdiction:')
						);
						assert.ok(jurisdictionPrompt !== undefined);
						assert.ok(
							jurisdictionPrompt.includes('Scheduled changes already filed for jurisdiction'),
							'discovery prompt includes scheduled section'
						);
						assert.ok(
							jurisdictionPrompt.includes('0.094') && jurisdictionPrompt.includes('0.108'),
							'discovery prompt includes 2027-01-01 fund_rates values'
						);
						const contribPrompt = requests.find((asked) =>
							asked.includes('# ZF/statutory_contribution_catalog:')
						);
						assert.ok(contribPrompt !== undefined);
						assert.ok(
							contribPrompt.includes(
								'Scheduled changes already filed for statutory_contribution_catalog'
							)
						);
						assert.ok(
							contribPrompt.includes('Second band starts in January 2027') &&
								contribPrompt.includes('Revised fund schedule'),
							'catalogue discovery prompt includes its 2027-01-01 patch'
						);
						assert.ok(
							!contribPrompt.includes('OTHER_ROLE'),
							'catalogue prompt stays scoped to its family'
						);
						const draftPrompt = requests.find((asked) =>
							asked.includes('# ZF · jurisdiction: Check 2027 Fund')
						);
						assert.ok(draftPrompt !== undefined);
						assert.ok(
							draftPrompt.includes('Scheduled changes already filed for jurisdiction') &&
								draftPrompt.includes('0.094'),
							'drafting prompt includes scheduled future patches'
						);
					}),
				'ZF'
			)
	);

	it.live(
		'a catalogue agent sees the shared lookup its rows read and the change already filed to it: previously scheduled fund rates are no finding',
		() =>
			scenario(
				round(),
				(t) =>
					Effect.gen(function* () {
						yield* research(t, { code: 'ZF' });
						const prompt = (t.fakes.ai?.requests ?? [])
							.map((request) => JSON.stringify(request))
							.find((asked) => asked.includes('# ZF/statutory_contribution_catalog:'));
						assert.ok(prompt !== undefined);
						assert.ok(prompt.includes('The shared `lookup` these rows read'), 'what its rows read');
						assert.ok(prompt.includes('band: 0.071'), 'the rate in force today');
						assert.ok(prompt.includes('band: 0.094'), 'the 2027 rate already filed');
						assert.ok(!prompt.includes('OTHER_ROLE'), 'only what its rows read');
						assert.deepEqual((yield* ledger(t)).findings, []);
					}),
				'ZF'
			)
	);

	it.live('a change the law already holds files nothing: its finding closes, saying why', () =>
		scenario(
			[
				...round(
					found(
						finding({
							instrument: 'Fund senior worker rates 2027',
							title: 'Fund rates for senior workers',
							families: ['jurisdiction'],
							source_urls: ['https://www.hasil.gov.my/schedule'],
							source_quote: 'Revised fund schedule gives a band of 9.4%'
						})
					)
				),
				answer({
					changes: [
						{
							row_code: null,
							field_path: 'lookup.fund_rates.band',
							new_value: 0.094,
							effective_from: '2027-01-01'
						}
					]
				})
			],
			(t) =>
				Effect.gen(function* () {
					yield* research(t, { code: 'ZF' });
					const { findings, changes } = yield* ledger(t);
					assert.deepEqual(changes, []);
					assert.equal(first(findings).status, 'REJECTED');
					assert.match(
						String(first(findings).notes),
						/No change, ZF\/jurisdiction: the law already holds/
					);
				}),
			'ZF'
		)
	);

	it.live(
		'a drafting agent that finds nothing to change says why, and the finding of its family alone closes',
		() =>
			scenario(
				[
					...round(found(finding())),
					answer({ changes: [], notes: 'Act A2001 sets no contribution rate.' })
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(changes, []);
						assert.equal(first(findings).status, 'REJECTED');
						assert.match(
							String(first(findings).notes),
							/No change, ZZ\/statutory_contribution_catalog: Act A2001 sets no contribution rate\./
						);
					})
			)
	);

	it.live(
		'a finding of several families that drafts nothing stays for a person, with each family saying why',
		() =>
			scenario(
				[
					...round(
						found(finding({ families: ['statutory_contribution_catalog', 'jurisdiction'] }))
					),
					answer({ changes: [], notes: 'No contribution rate changes.' }),
					answer({ changes: [], notes: 'No shared table changes.' })
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(changes, []);
						assert.equal(first(findings).status, 'PROPOSED');
						const notes = String(first(findings).notes);
						assert.match(notes, /No change, ZZ\/statutory_contribution_catalog:/);
						assert.match(notes, /No change, ZZ\/jurisdiction:/);
					})
			)
	);

	it.live(
		'a drafting agent that refuses drafts nothing: no run fails, and its finding says why and stays for a person',
		() =>
			scenario(
				[
					...round(found(finding())),
					refuses('Section 43 sets no rate: the figure is the employer’s own.')
				],
				(t) =>
					Effect.gen(function* () {
						const { failed } = yield* research(t);
						assert.deepEqual(
							failed.map((run) => run.automation),
							[]
						);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(changes, []);
						assert.equal(first(findings).status, 'PROPOSED');
						assert.match(
							String(first(findings).notes),
							/Not drafted, ZZ\/statutory_contribution_catalog: .*Section 43 sets no rate/
						);
					})
			)
	);

	it.live(
		'a drafting agent reads the official pages its finding cites, a long one by the lines its quote names; a page that does not open is said so',
		() => {
			const filler = 'An unrelated paragraph of the act.\n'.repeat(2000);
			return scenario(
				[
					...round(
						found(
							finding({
								source_urls: [OFFICIAL, 'https://www.hasil.gov.my/gone', 'https://example.com/news']
							})
						)
					),
					answer({ changes: [rate()] })
				],
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						const draft = (t.fakes.ai?.requests ?? [])
							.map((request) => JSON.stringify(request))
							.find((asked) => asked.includes('# ZZ · statutory_contribution_catalog:'));
						assert.ok(draft !== undefined);
						assert.ok(
							draft.includes('The employee rate becomes 12% from 1 March 2027.'),
							'the line its quote names'
						);
						assert.ok(
							!draft.includes('An unrelated paragraph of the act.'),
							'not all of a long page'
						);
						assert.ok(
							draft.includes('https://www.hasil.gov.my/gone') && draft.includes('Not read'),
							'a page that does not open'
						);
						assert.ok(!draft.includes('A news story'), 'an unofficial page is not read');
						assert.equal((yield* ledger(t)).changes.length, 1);
					}),
				'ZZ',
				{
					[OFFICIAL]: `${filler}The employee rate becomes 12% from 1 March 2027.\n${filler}`,
					'https://example.com/news': 'A news story'
				}
			);
		}
	);

	it.live('a finding and a source name the research run whose agent found them', () =>
		scenario([...round(found(finding())), answer({ changes: [rate()] })], (t) =>
			Effect.gen(function* () {
				yield* research(t);
				const { findings, sources } = yield* ledger(t);
				const ran = (id: unknown) =>
					t.db
						.read([
							{
								text: `SELECT automation, input->>'family' AS family, input->>'finding' AS finding FROM sys_run WHERE id = $1`,
								params: [String(id)]
							}
						])
						.pipe(Effect.map(([got]) => got?.rows[0]));
				const agent = yield* ran(first(findings).research_run_id);
				assert.equal(agent?.['automation'], 'statutory_research');
				assert.equal(typeof agent?.['family'], 'string');
				assert.equal(agent?.['finding'], null, 'the agent that searched, not one that drafted');
				const reference = sources.find((row) => row.origin === 'REFERENCE');
				assert.ok(reference !== undefined);
				assert.equal((yield* ran(reference.research_run_id))?.['automation'], 'statutory_research');
			})
		)
	);

	it.live('asks again for a citation past its bound, and keys the finding by its instrument', () =>
		scenario(
			[
				found(
					finding({ instrument: `Act A2001 ${'as amended and read with its schedule '.repeat(4)}` })
				),
				...round(found(finding({ instrument: 'Act A2001, s. 43(1)' }))),
				answer({ changes: [rate()] })
			],
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					const { findings } = yield* ledger(t);
					assert.equal(findings.length, 1);
					assert.equal(first(findings).instrument_key, 'act-a2001');
				})
		)
	);

	it('recognises official statutory hosts across all 9 jurisdictions and rejects archives/unofficial hosts', () => {
		for (const url of [
			'https://www.hasil.gov.my',
			'https://vanban.chinhphu.vn/default.aspx',
			'https://vbpl.vn/TW/Pages/home.aspx',
			'https://quochoi.vn/',
			'https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/',
			'https://www.sec.or.th/',
			'https://www.pdpc.or.th/',
			'https://www.bot.or.th/',
			'https://www.tal.sg/',
			'https://www.shzfgjj.cn/',
			'https://naro.law.upd.edu.ph/',
			'https://bola.gov.taipei/',
			'https://www.mkri.id/'
		])
			assert.equal(officialSource(url), true, `expected official: ${url}`);
		for (const url of [
			'http://www.hasil.gov.my',
			'https://web.archive.org/web/2025/https://sso.agc.gov.sg/',
			'https://lawphil.net/statutes/repacts/ra2019/ra_11210_2019.html',
			'https://www.hukumonline.com/',
			'https://example.com/news'
		])
			assert.equal(officialSource(url), false, `expected unofficial: ${url}`);
	});
});
