// Run the research automation against a synthetic rule set, scripted model replies and a local web reader.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import {
	Ai,
	JobResult,
	TestWorkspace,
	WebRead,
	type Kit,
	type TestPorts
} from '@norbital-ai/fuselage-cli/test';
import { Unavailable } from '@norbital-ai/fuselage/errors';
import { Clock, Effect, Layer, Schedule, Schema, Stream } from 'effect';
import { lawOn } from '../../src/data/model/jurisdiction/service/law.ts';
import { isJsonObject, jsonObject } from '../../src/lib/foundation.ts';
import {
	FAMILIES,
	FAMILY_NOTES,
	WHOLE_ROW,
	instrumentKey,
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
	workspace,
	dueFailing
} from '../kit.ts';

const NOW = '2026-11-05T02:00:00.000Z';
const WALL = Effect.runSync(Clock.clockWith(Effect.succeed));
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
/** The nine laws a workspace is seeded with, each with an official host of its own government. */
const OFFICIAL_HOSTS = {
	CN: 'https://www.mohrss.gov.cn/rules',
	ID: 'https://jdih.kemnaker.go.id/rules',
	JP: 'https://www.mhlw.go.jp/rules',
	MY: 'https://www.hasil.gov.my/rules',
	PH: 'https://www.sss.gov.ph/rules',
	SG: 'https://www.mom.gov.sg/rules',
	TH: 'https://www.sso.go.th/rules',
	TW: 'https://law.moj.gov.tw/rules',
	VN: 'https://vanban.chinhphu.vn/rules'
};
const JURISDICTIONS = Object.keys(OFFICIAL_HOSTS);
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
	hosted(
		{ ports: web(pages), fakes: { ai: { cassette: { strong: [...turns] } } } },
		body,
		law(code)
	);
/** Runs `body` on a workspace whose agents answer through `answers`. */
const hosted = <P extends TestPorts>(
	answers: Pick<NonNullable<Parameters<typeof workspace<P>>[0]>, 'ports' | 'fakes'>,
	body: (t: Kit) => Effect.Effect<void, unknown>,
	seed: ReturnType<typeof law> = law('ZZ')
) =>
	Effect.gen(function* () {
		yield* body(yield* TestWorkspace);
	}).pipe(
		Effect.provide(
			workspace({
				...answers,
				seed,
				now: NOW,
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
/** The one agent each run asks, by its heading: `ZZ/<family>` looks, `ZZ · <family>` drafts. */
const HEADING = /# (\w+)(\/| · )(\w+):/;
/**
 * Agents that answer by what they are asked, as long as it takes. `filed` waits until `statutory_filing` has filed the
 * answer a sibling gave: what an agent hands on after it lands on rows that changed while it was thinking.
 */
const thinking = (
	reply: (
		asked: string,
		filed: (family: string, drafted: boolean) => Effect.Effect<unknown, unknown>,
		prompt: string
	) => Effect.Effect<Turn, unknown>,
	body: (t: Kit, asked: readonly string[]) => Effect.Effect<void, unknown>,
	seed?: ReturnType<typeof law>
) => {
	const running = Promise.withResolvers<Kit>();
	const asked: string[] = [];
	const filed = (family: string, drafted: boolean) =>
		Effect.promise(() => running.promise).pipe(
			Effect.flatMap((t) =>
				t.db.rows(Schema.Struct({ id: Schema.String }), {
					text: `SELECT id::text AS id FROM sys_run WHERE automation = 'statutory_filing' AND state = 'succeeded'
						AND input->>'family' = $1 AND (input->>'finding' IS NOT NULL) = $2`,
					params: [family, drafted]
				})
			),
			Effect.filterOrFail((rows) => rows.length > 0),
			Effect.retry(Schedule.spaced('5 millis')),
			// the engine's clock stands still in a test: this wait is on the wall's
			Effect.provideService(Clock.Clock, WALL)
		);
	return hosted(
		{
			ports: Layer.merge(
				web({}),
				Layer.succeed(Ai, {
					ask: Ai.noSystem1,
					maxChoices: undefined,
					deciders: Effect.succeed({ models: [], default: 'default' }),
					models: ['strong'],
					catalog: Effect.succeed({ models: [], default: 'default' }),
					embed: () => Effect.succeed([]),
					infer: (request) => {
						const prompt = JSON.stringify(request.messages);
						const [, code = '', does = '', family = ''] = HEADING.exec(prompt) ?? [];
						asked.push(`${code}${does}${family}`);
						return Stream.fromEffect(
							reply(`${code}${does}${family}`, filed, prompt).pipe(
								Effect.map((response) => ({ _tag: 'Response' as const, response })),
								Effect.orDie
							)
						);
					}
				})
			)
		},
		(t) => Effect.suspend(() => (running.resolve(t), body(t, asked))),
		seed
	);
};
/** Every run of an automation as it ended: what it was asked, its attempts, and each error an attempt met. */
const runsOf = (t: Kit, automation: string) =>
	t.db.rows(
		Schema.Struct({
			code: Schema.NullOr(Schema.String),
			family: Schema.NullOr(Schema.String),
			finding: Schema.NullOr(Schema.String),
			state: Schema.String,
			results: Schema.Array(Schema.Struct({ error: Schema.optionalKey(Schema.Json) }))
		}),
		{
			text: `SELECT input->>'code' AS code, input->>'family' AS family, input->>'finding' AS finding, state, results
				FROM sys_run WHERE automation = $1 ORDER BY id`,
			params: [automation]
		}
	);
/** The errors the attempts of the research met, by family: none, when every answer was handed on. */
const lost = (t: Kit) =>
	runsOf(t, 'statutory_research').pipe(
		Effect.map((runs) =>
			runs.flatMap((run) =>
				run.results.flatMap(({ error }) => (error === undefined ? [] : [[run.family, error]]))
			)
		)
	);
const first = <A>(rows: readonly A[]): A => {
	const row = rows[0];
	if (row === undefined) throw new Error('no row');
	return row;
};
/** What a person knows of a law that cannot be drafted yet. */
const MEMO = idOf('statutory_finding', uuid(771));
const PLACE = 'https://www.mohr.gov.my/news';
const memo = (over: object = {}) => ({
	id: MEMO,
	jurisdiction_code: 'ZZ',
	instrument_key: 'employee-rate-of-12-announced',
	title: 'Employee rate of 12%, announced',
	fit: 'VALUE',
	families: ['statutory_contribution_catalog'],
	summary: 'Announced in the budget speech.',
	missing: 'The date the new rate starts.',
	check_by: '2026-12-31',
	source_urls: [PLACE],
	...over
});
const withMemo = (over?: object) => ({ ...law('ZZ'), statutory_finding: [memo(over)] });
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
				yield* (yield* t.as(t.admin)).run('statutory_research', { code: 'ZZ' }, JobResult);
				// the weeks between start the other laws' own research, which no answer here is scripted for
				yield* dueFailing(t, 'statutory_research');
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

	it.live(
		'an agent hands its answer on though a sibling’s was filed while it was thinking: the same instrument, one finding with both sources, each family asked once',
		() => {
			const other = 'https://www.perkeso.gov.my/rates';
			return thinking(
				(asked, filed) => {
					if (asked === 'ZZ/statutory_contribution_catalog')
						return Effect.succeed(found(finding()));
					if (asked === 'ZZ/leave_catalog')
						return Effect.as(
							filed('statutory_contribution_catalog', false),
							found(finding({ source_urls: [other] }))
						);
					return Effect.succeed(asked.includes(' · ') ? answer({ changes: [rate()] }) : quiet);
				},
				(t, asked) =>
					Effect.gen(function* () {
						yield* research(t);
						assert.deepEqual(yield* lost(t), []);
						const { findings, changes } = yield* ledger(t);
						assert.equal(findings.length, 1);
						assert.deepEqual(first(findings).source_urls, [OFFICIAL, other]);
						assert.equal(changes.length, 1);
						assert.equal(asked.length, AGENTS + 1);
					})
			);
		}
	);

	it.live(
		'a drafting agent hands its answer on though a sibling’s was filed on the same finding while it was thinking',
		() =>
			thinking(
				(asked, filed) => {
					if (asked === 'ZZ/statutory_contribution_catalog')
						return Effect.succeed(
							found(finding({ families: ['statutory_contribution_catalog', 'leave_catalog'] }))
						);
					if (asked === 'ZZ · leave_catalog')
						return Effect.succeed(answer({ changes: [], notes: 'No leave changes.' }));
					if (asked === 'ZZ · statutory_contribution_catalog')
						return Effect.as(filed('leave_catalog', true), answer({ changes: [rate()] }));
					return Effect.succeed(quiet);
				},
				(t, asked) =>
					Effect.gen(function* () {
						yield* research(t);
						assert.deepEqual(yield* lost(t), []);
						const { findings, changes } = yield* ledger(t);
						assert.match(
							String(first(findings).notes),
							/No change, ZZ\/leave_catalog: No leave changes\./
						);
						assert.equal(changes.length, 1);
						assert.equal(asked.length, AGENTS + 2);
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
				yield* t.run_due();
				assert.deepEqual(yield* ledger(t), approved);
				assert.equal(yield* rateOn(t, '2027-04-01'), 0.12);
			})
		)
	);

	it.live(
		'a finding whose date or figure is not published becomes a memo that says so; a sibling’s dated draft proposes it again',
		() =>
			thinking(
				(asked, filed) => {
					if (asked === 'ZZ/statutory_contribution_catalog')
						return Effect.succeed(
							found(
								finding(),
								finding({
									instrument: 'Act A2005',
									families: ['leave_catalog', 'claim_catalog', 'loan_catalog']
								})
							)
						);
					if (asked === 'ZZ · statutory_contribution_catalog')
						return Effect.succeed(answer({ changes: [rate({ effective_from: null })] }));
					if (asked === 'ZZ · leave_catalog')
						return Effect.succeed(answer({ changes: [], missing: 'The days of leave.' }));
					if (asked === 'ZZ · claim_catalog')
						return Effect.as(
							filed('leave_catalog', true),
							answer({ changes: [], missing: 'The claim limit.' })
						);
					if (asked === 'ZZ · loan_catalog')
						return Effect.as(
							filed('claim_catalog', true),
							answer({
								changes: [
									{
										row_code: null,
										field_path: 'lookup.fund_rates.band',
										new_value: 0.09,
										effective_from: '2027-03-01'
									}
								]
							})
						);
					return Effect.succeed(quiet);
				},
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						assert.deepEqual(yield* lost(t), []);
						const { findings, changes } = yield* ledger(t);
						const undated = first(findings.filter((row) => row.instrument_key === 'act-a2001'));
						assert.equal(undated.status, 'PROPOSED');
						assert.match(String(undated.missing), /The date of effect of .*lookup\.rate: 0\.12/);
						const partly = first(findings.filter((row) => row.instrument_key === 'act-a2005'));
						assert.equal(partly.status, 'PROPOSED');
						assert.equal(partly.missing, null);
						assert.match(
							String(partly.notes),
							/Still missing: The days of leave\.\nThe claim limit\./
						);
						assert.deepEqual(
							changes.map((row) => row.finding_id),
							[partly.id]
						);
					})
			)
	);

	it.live('a memo is asked of its own families; nothing new leaves it as it stands', () => {
		const prompts = new Map<string, string>();
		return thinking(
			(asked, _filed, prompt) =>
				Effect.sync(() => {
					prompts.set(asked, prompt);
					return quiet;
				}),
			(t) =>
				Effect.gen(function* () {
					const before = first((yield* ledger(t)).findings);
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.deepEqual(findings, [before]);
					assert.deepEqual(changes, []);
					assert.deepEqual(
						[...prompts].flatMap(([asked, prompt]) =>
							prompt.includes(memo().missing) || prompt.includes(memo().title) ? [asked] : []
						),
						['ZZ/statutory_contribution_catalog']
					);
					const prompt = String(prompts.get('ZZ/statutory_contribution_catalog'));
					assert.ok(prompt.includes(MEMO) && prompt.includes(PLACE));
					assert.ok(
						!prompt.includes('Already on file'),
						'it is not among what is not to be reported'
					);
				}),
			withMemo()
		);
	});

	it.live(
		'what a memo lacked is found: two families’ agents answer it at once, and it is one proposed finding with its changes, in force once a person confirms',
		() =>
			thinking(
				(asked, filed) => {
					if (asked === 'ZZ/statutory_contribution_catalog')
						return Effect.succeed(found(finding({ memo: MEMO })));
					// the other cites it another way, after the first is filed
					if (asked === 'ZZ/leave_catalog')
						return Effect.as(
							filed('statutory_contribution_catalog', false),
							found(
								finding({
									memo: MEMO,
									instrument: 'Fund (Amendment) Act 2026',
									source_urls: ['https://www.perkeso.gov.my/rates']
								})
							)
						);
					if (asked === 'ZZ · statutory_contribution_catalog')
						return Effect.succeed(answer({ changes: [rate()] }));
					return Effect.succeed(
						asked.includes(' · ') ? answer({ changes: [], notes: 'No leave changes.' }) : quiet
					);
				},
				(t) =>
					Effect.gen(function* () {
						yield* research(t);
						assert.deepEqual(yield* lost(t), []);
						const { findings, changes } = yield* ledger(t);
						assert.equal(findings.length, 1);
						const { id, status, missing, check_by, instrument_key, source_urls, summary } =
							first(findings);
						assert.deepEqual(
							{ id, status, missing, check_by, instrument_key, summary },
							{
								id: MEMO,
								status: 'PROPOSED',
								missing: null,
								check_by: null,
								instrument_key: 'act-a2001',
								summary: memo().summary
							}
						);
						assert.deepEqual(source_urls, [OFFICIAL, PLACE, 'https://www.perkeso.gov.my/rates']);
						assert.deepEqual(
							changes.map((row) => [row.finding_id, row.effective_from]),
							[[MEMO, '2027-03-01']]
						);
						assert.equal(yield* rateOn(t, '2027-03-01'), HELD, 'found is not yet in force');
						// what still lacks something is not confirmed
						const hr = yield* t.as(t.admin);
						const missing_again = first((yield* ledger(t)).findings);
						yield* hr.act({
							'statutory_finding.update': [
								{ target: missing_again, set: { missing: 'The gazetted text.' } }
							]
						});
						assert.equal((yield* refusal(confirm(t, id))).key, 'errors.statutory_finding_missing');
						yield* hr.act({
							'statutory_finding.update': [
								{ target: first((yield* ledger(t)).findings), set: { missing: null } }
							]
						});
						yield* confirm(t, id);
						assert.equal(yield* rateOn(t, '2027-03-01'), 0.12);
					}),
				withMemo({ families: ['statutory_contribution_catalog', 'leave_catalog'] })
			)
	);

	it.live('a memo whose published figure is the one the law holds closes, saying so', () =>
		thinking(
			(asked) =>
				Effect.succeed(
					asked === 'ZZ/statutory_contribution_catalog'
						? found(finding({ memo: MEMO }))
						: asked.includes(' · ')
							? answer({ changes: [rate({ new_value: HELD })] })
							: quiet
				),
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.deepEqual(changes, []);
					assert.equal(first(findings).status, 'REJECTED');
					assert.match(String(first(findings).notes), /the law already holds/);
				}),
			withMemo()
		)
	);

	it.live(
		'who may confirm may write a memo, say what a finding lacks and close one with a reason; who only reads may not',
		() =>
			scenario([], (t) =>
				Effect.gen(function* () {
					const hr = yield* t.as(t.member(['employee', 'hr_controller']));
					const written = {
						jurisdiction_code: 'ZZ',
						title: 'Fund levy, announced',
						fit: 'VALUE' as const,
						families: ['statutory_contribution_catalog'],
						source_urls: [PLACE],
						missing: 'Its rate.'
					};
					for (const policy of ['entity_hr_controller', 'manager'])
						yield* refusal(
							(yield* t.as(t.member(['employee', policy]))).act({
								'statutory_finding.create': [written]
							})
						);
					yield* hr.act({ 'statutory_finding.create': [written] });
					const held = () => ledger(t).pipe(Effect.map(({ findings }) => first(findings)));
					const update = (set: object) =>
						held().pipe(
							Effect.flatMap((target) =>
								hr.act({ 'statutory_finding.update': [{ target, set: jsonObject(set) }] })
							)
						);
					const row = yield* held();
					assert.equal(row.instrument_key, 'fund-levy-announced');
					yield* update({ missing: null });
					yield* update({ missing: 'Its date.' });
					assert.equal(
						(yield* refusal(update({ status: 'REJECTED' }))).key,
						'errors.statutory_finding_close_reason'
					);
					yield* update({ status: 'REJECTED', notes: 'The bill was withdrawn.' });
					assert.equal((yield* held()).status, 'REJECTED');
					// a closed one is locked like any decided finding
					yield* refusal(update({ missing: 'Its rate.' }));
				})
			)
	);

	it.live(
		'a filing whose host dies after its write asks for the drafts of what it filed when it runs again',
		() =>
			thinking(
				(asked) => Effect.succeed(asked.includes(' · ') ? answer({ changes: [rate()] }) : quiet),
				(t, asked) =>
					Effect.gen(function* () {
						// an earlier week's active sources are on file: this filing writes them too
						yield* research(t);
						const filing = '01a28a99-6243-7000-9ab1-d9eb0b8c4164';
						yield* t.db.write({
							text: `INSERT INTO sys_run (id, automation, input, due_at, cause, depth, trigger, state, attempts)
								VALUES ($1, 'statutory_filing', $2::jsonb, $3::timestamptz, 'schedule', 1, $4::jsonb, 'queued', 0)`,
							params: [
								filing,
								JSON.stringify({
									code: 'ZZ',
									family: 'statutory_contribution_catalog',
									answer: { findings: [finding({ memo: MEMO })], new_sources: [] }
								}),
								NOW,
								JSON.stringify({
									kind: 'system',
									cause: 'schedule',
									key: null,
									at: NOW,
									by: { automation: 'statutory_research', run: 'the-research-run' }
								})
							]
						});
						yield* t.crash(filing);
						assert.equal(asked.length, AGENTS);
						t.clock.set('2026-11-05T03:00:00.000Z');
						yield* t.run_due();
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(
							findings.map((row) => [row.id, row.missing]),
							[[MEMO, null]]
						);
						assert.equal(changes.length, 1);
						assert.equal(asked.length, AGENTS + 1);
					}),
				withMemo()
			)
	);

	it('ships its open points as memos: each names a family that is asked, and an official place to look', () => {
		const rows = Schema.decodeUnknownSync(
			Schema.Array(
				Schema.Struct({
					jurisdiction_code: Schema.String,
					instrument_key: Schema.String,
					title: Schema.String,
					status: Schema.Literal('PROPOSED'),
					families: Schema.NonEmptyArray(Schema.String),
					missing: Schema.NonEmptyString,
					source_urls: Schema.NonEmptyArray(Schema.String)
				})
			)
		)(JSON.parse(readFileSync('seed/public/statutory_finding.json', 'utf8')));
		for (const row of rows) {
			assert.ok(JURISDICTIONS.includes(row.jurisdiction_code), row.title);
			assert.equal(row.instrument_key, instrumentKey(row.title));
			for (const family of row.families) assert.ok(Object.hasOwn(FAMILY_NOTES, family), family);
			for (const url of row.source_urls) assert.ok(officialSource(url, row.jurisdiction_code), url);
		}
	});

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

	it.live('refuses to confirm without an official source, or with no change drafted', () =>
		scenario(
			[
				...round(found(finding({ source_urls: ['https://example.com/news'] }))),
				refuses('The source gives no figure.')
			],
			(t) =>
				Effect.gen(function* () {
					yield* research(t);
					const { findings, changes } = yield* ledger(t);
					assert.deepEqual(changes, []);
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
		'the Saturday cron researches every jurisdiction the workspace holds, one no company uses included: its finding is filed, and a person puts it in force',
		() => {
			// one company, in MY: the eight other laws are held and used by nobody
			const seed = {
				...law('MY'),
				...Object.fromEntries(
					(['jurisdiction', 'jurisdiction_change'] as const).map((name) => [
						name,
						JURISDICTIONS.flatMap((code, at) =>
							researchRules(code)[name].map((row, index) => ({
								...row,
								id: uuid(70_000 + at * 100 + index)
							}))
						)
					])
				)
			};
			return thinking(
				(asked) =>
					Effect.succeed(
						asked === 'JP/statutory_contribution_catalog'
							? found(finding({ source_urls: ['https://www.mhlw.go.jp/act'] }))
							: asked === 'JP · statutory_contribution_catalog'
								? answer({ changes: [rate()] })
								: quiet
					),
				(t, asked) =>
					Effect.gen(function* () {
						t.clock.set('2026-11-07T03:00:00.000Z');
						yield* t.run_due();
						// each is asked once at that instant: none is dropped, held back or asked twice
						assert.deepEqual(
							asked.filter((one) => one.includes('/')).toSorted(),
							JURISDICTIONS.flatMap((code) =>
								['jurisdiction', ...FAMILIES].map((family) => `${code}/${family}`)
							).toSorted()
						);
						assert.deepEqual(yield* lost(t), []);
						const { findings, changes } = yield* ledger(t);
						assert.deepEqual(
							findings.map((row) => row.jurisdiction_code),
							['JP']
						);
						assert.equal(changes.length, 1);
						yield* confirm(t, first(findings).id);
						assert.equal(first((yield* ledger(t)).findings).status, 'CONFIRMED');
					}),
				seed
			);
		}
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
						yield* research(t);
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
		// a government is official for its own law and for no other
		for (const [code, url] of Object.entries(OFFICIAL_HOSTS))
			assert.deepEqual(
				JURISDICTIONS.filter((other) => officialSource(url, other)),
				[code]
			);
	});
});
