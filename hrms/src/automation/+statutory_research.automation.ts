import { automation } from '@norbital-ai/fuselage';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import { Effect } from 'effect';
import type { JsonObject } from '../lib/contracts.js';
import { LAW_ROWS, lawRead, lawsOf, standing } from '../data/model/jurisdiction/service/law.js';
import { queryRows, valueText, type Reader } from '../lib/reads.js';
import { isJsonObject, jsonObject, Refusal, type Json } from '../lib/foundation.js';
import {
	asksAbout,
	FAMILIES,
	FAMILY_NOTES,
	hostOf,
	officialSource,
	referenceSources,
	SETTINGS_BLOCKS,
	SETTINGS_FAMILY,
	WHOLE_ROW
} from '../data/model/statutory_finding/service/research.js';

const byCode = (rows: readonly JsonObject[]): readonly JsonObject[] =>
	[...rows].toSorted((left, right) =>
		String(left.code ?? '').localeCompare(String(right.code ?? ''))
	);

const SAFE_YAML_KEY = /^[A-Za-z0-9_.-]+$/;
const SAFE_YAML_STR = /^[A-Za-z0-9_.,/:%$()+ -]+$/;
const YAML_RESERVED = /^(true|false|null|~|[+-]?\d)/i;
/** Compact YAML emitter: uses `|` block scalars for multi-line JS formulas (no `\n`/`\t`/`\"` escapes). */
const toYaml = (value: unknown, indent = 0): string => {
	const pad = ' '.repeat(indent);
	if (value === null || value === undefined) return 'null';
	if (typeof value === 'boolean' || typeof value === 'number') return String(value);
	if (typeof value === 'string') {
		if (value.includes('\n')) {
			const lines = value
				.split('\n')
				.map((line) => (line === '' ? '' : `${pad}  ${line}`))
				.join('\n');
			return `|\n${lines}`;
		}
		if (
			value.length > 0 &&
			SAFE_YAML_STR.test(value) &&
			!YAML_RESERVED.test(value) &&
			!value.startsWith(' ') &&
			!value.endsWith(' ')
		)
			return value;
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		if (value.length === 0) return '[]';
		if (
			value.every(
				(item) =>
					item === null ||
					typeof item === 'number' ||
					typeof item === 'boolean' ||
					(typeof item === 'string' && !item.includes('\n') && item.length < 40)
			)
		)
			return `[${value.map((item) => toYaml(item, 0)).join(', ')}]`;
		return `\n${value
			.map((item) => {
				const rendered = toYaml(item, indent + 2);
				return rendered.startsWith('\n')
					? `${pad}- ${rendered.slice(indent + 3)}`
					: `${pad}- ${rendered}`;
			})
			.join('\n')}`;
	}
	if (typeof value !== 'object') return JSON.stringify(String(value));
	const entries = Object.entries(value).filter(([, item]) => item !== undefined);
	if (entries.length === 0) return '{}';
	return `\n${entries
		.map(([key, item]) => {
			const k = SAFE_YAML_KEY.test(key) ? key : JSON.stringify(key);
			const rendered = toYaml(item, indent + 2);
			return rendered.startsWith('\n') ? `${pad}${k}:${rendered}` : `${pad}${k}: ${rendered}`;
		})
		.join('\n')}`;
};
const yamlBlock = (value: unknown): string => `\`\`\`yaml\n${toYaml(value).trimStart()}\n\`\`\``;
/** Shrinks `references` objects to `"effective_from | title | quote"` while keeping every formula and lookup value intact. */
const compactReferences = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(compactReferences);
	if (!isJsonObject(value)) return value;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (key === 'references' && Array.isArray(item)) {
			out[key] = item.map((ref) => {
				if (!isJsonObject(ref)) return ref;
				const parts = [ref.effective_from, ref.title, ref.quote].filter(
					(part): part is string => typeof part === 'string' && part.length > 0
				);
				return parts.length > 0 ? parts.join(' | ') : ref;
			});
		} else {
			out[key] = compactReferences(item);
		}
	}
	return out;
};

/** One research agent per family: the jurisdiction's settings, each catalogue, its registered rules and effects. */
const SCOPES = [SETTINGS_FAMILY, ...FAMILIES] as const;
/** The longest citation a finding names: an instrument's own, never a section, title or description. */
const CITATION_CHARS = 80;
/** The cited official pages a drafting agent reads, and how much of each. */
const PAGES = 3;
const PAGE_CHARS = 24_000;
const SEARCH =
	'`tools.web_search` is the one tool in `run_js` (no HTTP fetch or download): it answers titles, URLs and excerpts. Batch related queries with `Promise.all` in one `run_js` call, keep every `query` <= 128 characters, and project compact fields (`title`, `url`, `date`, `excerpt`) so script output stays under 20 KB. Call `submit` with `{ value }` as soon as the answer is settled; do not re-verify settled items.';
const FAMILY_SYSTEM = [
	"You look for statutory drift in one family of one jurisdiction's payroll configuration: an official legal instrument (an act, regulation, order, gazette notice, or a government, tax or social-security authority's rate announcement) that sets, changes or schedules a value this family stores, where the value stored for the instrument's date of effect differs from it. The values below are the law in force today; a scheduled change already filed counts from its date. Never write a model: the automation records your answer as proposals for human review.",
	'Report that drift and nothing else. None of these is a finding: a value equal to the instrument on its date, scheduled changes included; a figure the statute leaves to the employer (a company policy, a claim limit, a loan or benefit no statute sets); wording, a reference quote or a description that disagrees with a stored value while no instrument sets a different one; a value you could not check. If nothing differs, return no findings.',
	`Each finding names the instrument that makes the change in \`instrument\`: its short official citation (for example \`P.U.(A) 376/2024\`, \`Act A1651\`, \`PP 35/2021\`), the amending instrument rather than the act it amends, at most ${CITATION_CHARS} characters, with no section, title or description; the same instrument keeps the same citation on every run, and one already on file keeps its own. \`source_urls\` are the official pages that state the value (a drafting agent reads them), \`source_quote\` the exact sentence or table.`,
	`\`fit\` is \`VALUE\` when a value in an existing row changes, \`ROW\` when a new or removed row of an existing family carries it, and \`STRUCTURAL\` when no family below can hold it (a new kind of scheme or calculation, a new subtotal, rule or filing). \`families\` names every family whose owned fields change (top-level \`lookup\` tables belong to \`${SETTINGS_FAMILY}\`, not a catalogue row); a new scheme is classified by what it does, not by what it is called.`,
	'List an official place you find that is missing from `Official places to check` in `new_sources`, with `replaces_url` when it replaces one that moved. Use only government, tax-authority or social-security sources.',
	SEARCH,
	'## Families',
	yamlBlock(Object.fromEntries(SCOPES.map((name) => [name, FAMILY_NOTES[name]])))
].join('\n\n');
const CHANGES_SYSTEM = [
	'You draft what one legal instrument changes in one family of a jurisdiction payroll configuration. The official pages the finding cites are given below as they read today: take the values from them, and search only for what they do not show. Report only the fields whose official value differs from the configuration given, each as one change. Never write a model: the automation records your answer as proposals for human review.',
	`Each change names one field: \`row_code\` the catalogue row's code (empty for \`${SETTINGS_FAMILY}\`), \`field_path\` its dot path (for example \`lookup.monthly_salary_ceiling\`), \`new_value\` the official value. A new or removed catalogue row uses \`field_path\` \`${WHOLE_ROW}\`, with \`new_value\` the whole row shaped like its neighbours or empty; it names subtotals by code. A law that steps through several dates gives one change per date.`,
	`Only emit fields owned by the target family: top-level \`lookup.*\` belongs to \`${SETTINGS_FAMILY}\` with empty \`row_code\`, never under a catalogue row's \`lookup\`. If a scheduled change already sets the official value on that date, do not emit it.`,
	"Give the law's own `effective_from` (YYYY-MM-DD) only where the source states it: never invent a date. Note doubts about a change in its `notes`. Use only government, tax-authority or social-security sources.",
	'When the instrument does change this family but a date of effect or a value of it is not published yet, name what is still needed in the top-level `missing`. Give a change whose value is known without its date; never give one whose value is not known.',
	'When the instrument sets no value of this family that differs (the configuration or a scheduled change already holds it, or the figure is no statute of this family), answer no changes and say why in the top-level `notes`. Never refuse: no change is an answer.',
	SEARCH
].join('\n\n');
const text = (value: Json | undefined): string | null =>
	typeof value === 'string' && value !== '' ? value : null;
/** Every word in the text of a family's rows: the shared `lookup` keys their formulas read are among them. */
const wordsOf = (value: Json | undefined, into = new Set<string>()): Set<string> => {
	if (typeof value === 'string')
		for (const word of value.match(/[A-Za-z_$][\w$]*/g) ?? []) into.add(word);
	else if (Array.isArray(value)) for (const item of value) wordsOf(item, into);
	else if (isJsonObject(value)) for (const item of Object.values(value)) wordsOf(item, into);
	return into;
};
/** What of a law's `lookup`, or of a change to it, rows read: the keys, and `constants` keys, among their words. */
const sharedPart = (lookup: Json | undefined, words: ReadonlySet<string>): JsonObject => {
	if (!isJsonObject(lookup)) return {};
	const constants = isJsonObject(lookup.constants)
		? Object.entries(lookup.constants).filter(([key]) => words.has(key))
		: [];
	return Object.fromEntries([
		...Object.entries(lookup).filter(([key]) => key !== 'constants' && words.has(key)),
		...(constants.length === 0 ? [] : [['constants', Object.fromEntries(constants)] as const])
	]);
};
/**
 * What of a cited page a drafting agent reads: all of it when short, else the lines that share the most words with the
 * finding's quote and summary, in page order, up to the bound.
 */
const excerpt = (page: string, quoted: string): string => {
	if (page.length <= PAGE_CHARS) return page;
	const terms = [...new Set(quoted.toLowerCase().split(/[\s,;:()"'“”]+/u))].filter(
		(term) => term.length >= 4 || (term.length >= 2 && /\d/.test(term))
	);
	const lines = page.split('\n');
	const ranked = lines
		.map((line, at) => {
			const lower = line.toLowerCase();
			return { at, line, hits: terms.filter((term) => lower.includes(term)).length };
		})
		.filter(({ hits }) => hits > 0)
		.toSorted((left, right) => right.hits - left.hits || left.at - right.at);
	const kept: { at: number; line: string }[] = [];
	let size = 0;
	for (const hit of ranked) {
		if (size + hit.line.length > PAGE_CHARS) break;
		kept.push(hit);
		size += hit.line.length + 1;
	}
	return kept.length === 0
		? page.slice(0, PAGE_CHARS)
		: `(the lines of a longer page that share words with the quote)\n${kept
				.toSorted((left, right) => left.at - right.at)
				.map(({ line }) => line)
				.join('\n')}`;
};

/** What a run asks its agent, or why it asks none. */
type Question =
	| { readonly kind: 'unknown' }
	| { readonly kind: 'decided' }
	| { readonly kind: 'look'; readonly prompt: string }
	| {
			readonly kind: 'draft';
			readonly prompt: string;
			/** The official pages the finding cites, and the words of it that pick a long page's lines. */
			readonly cited: readonly string[];
			readonly quoted: string;
	  };
/** The question of one family, or with a finding of what its instrument changes in the family, from what is on file. */
const questionOf = Effect.fnUntraced(function* (
	ctx: { readonly query: Reader; readonly today: string },
	code: string,
	family: string,
	finding: string | null
): Effect.fn.Return<Question, ReadFailed | Refusal> {
	const held = yield* queryRows(ctx.query, {
		...lawRead([code]),
		statutory_finding: { where: { jurisdiction_code: { eq: code } }, limit: 10000 },
		statutory_source: { where: { jurisdiction_code: { eq: code } }, limit: 10000 }
	});
	const law = lawsOf(held)(code, ctx.today);
	if (law === undefined) return { kind: 'unknown' };
	const rows = byCode(LAW_ROWS.flatMap((name) => (name === family ? law.rows[name] : [])));
	// a catalogue's rows read the law's own `lookup` too: what they read, and its scheduled changes, are theirs to see
	const words = wordsOf(rows);
	const shared = family === SETTINGS_FAMILY ? {} : sharedPart(law.settings.lookup, words);
	const sharedBlock =
		Object.keys(shared).length === 0
			? []
			: [
					`## The shared \`lookup\` these rows read, in force on ${ctx.today} (owned by \`${SETTINGS_FAMILY}\`)`,
					yamlBlock(shared)
				];
	/** The changes in force that have yet to start, and their patches scoped to this family. */
	const upcoming = (held.jurisdiction_change ?? [])
		.filter((row) => standing(row) && valueText(row, 'effective_from') > ctx.today)
		.toSorted((left, right) =>
			valueText(left, 'effective_from').localeCompare(valueText(right, 'effective_from'))
		);
	const ahead = upcoming.map((row) => valueText(row, 'effective_from'));
	const scheduled = upcoming.flatMap((row) => {
		const { law: change } = row;
		if (!isJsonObject(change)) return [];
		const read = family === SETTINGS_FAMILY ? {} : sharedPart(change.lookup, words);
		const patch =
			family === SETTINGS_FAMILY
				? Object.fromEntries(
						SETTINGS_BLOCKS.flatMap((block) =>
							Object.hasOwn(change, block) ? [[block, change[block]] as const] : []
						)
					)
				: {
						...(Object.hasOwn(change, family) ? { [family]: change[family] } : {}),
						...(Object.keys(read).length === 0 ? {} : { lookup: read })
					};
		return Object.keys(patch).length === 0
			? []
			: [{ effective_from: valueText(row, 'effective_from'), law: patch }];
	});
	const scheduledBlock = (heading: string) =>
		scheduled.length === 0
			? []
			: [
					`## Scheduled changes already filed for ${family} (effective after ${ctx.today})${heading}`,
					yamlBlock(compactReferences(scheduled))
				];
	const findings = held.statutory_finding ?? [];
	const sources = held.statutory_source ?? [];
	const live = sources.filter((row) => row.status === 'ACTIVE');

	if (finding !== null) {
		const instrument = findings.find((row) => row.id === finding);
		if (instrument === undefined)
			return yield* Effect.fail(
				new Refusal({ message: `${code}/${finding}: statutory finding not found.` })
			);
		// HR may have decided this finding while another family was being researched.
		if (instrument.status !== 'PROPOSED') return { kind: 'decided' };
		const topLookupKeys = isJsonObject(law.settings.lookup)
			? Object.keys(law.settings.lookup).toSorted()
			: [];
		const needsSubtotals = instrument.fit !== 'VALUE';
		// the pages it cites on a host a person may confirm from, read for the agent: it drafts from the law's own words
		const hosts = new Set(live.map((row) => hostOf(valueText(row, 'url'))));
		const cited = (Array.isArray(instrument.source_urls) ? instrument.source_urls : [])
			.filter((url): url is string => typeof url === 'string')
			.filter((url) => officialSource(url, code, hosts))
			.slice(0, PAGES);
		const quoted = [text(instrument.source_quote), text(instrument.summary)]
			.filter((part) => part !== null)
			.join(' ');
		return {
			kind: 'draft',
			cited,
			quoted,
			prompt: [
				`# ${code} · ${family}: ${valueText(instrument, 'title')}`,
				text(instrument.summary) ?? '',
				`Sources: ${JSON.stringify(instrument.source_urls)}`,
				`Quoted: ${text(instrument.source_quote) ?? 'nothing yet'}`,
				`Law in force on ${ctx.today}. Future filed dates: ${JSON.stringify(ahead)}.`,
				...(needsSubtotals
					? [
							'## Subtotals',
							yamlBlock(law.rows.subtotal.map((row) => ({ code: row.code, name: row.name })))
						]
					: []),
				...(family === SETTINGS_FAMILY
					? ['## Jurisdiction configuration', yamlBlock(compactReferences(law.settings))]
					: [
							`Top-level \`lookup\` keys (owned by \`${SETTINGS_FAMILY}\`, empty \`row_code\`): ${JSON.stringify(topLookupKeys)}`,
							'## Current catalogue rows',
							yamlBlock(compactReferences(rows)),
							...sharedBlock
						]),
				...scheduledBlock('')
			]
				.filter((part) => part.length > 0)
				.join('\n\n')
		};
	}

	const isMemo = (row: JsonObject) => row.status === 'PROPOSED' && text(row.missing) !== null;
	const memos = findings.filter(
		(row) =>
			isMemo(row) && asksAbout(family, Array.isArray(row.families) ? row.families.map(String) : [])
	);
	const filed = findings.filter((row) => !isMemo(row));
	// an activated replacement takes over from the page it replaces
	const moved = new Set(live.map((row) => row.replaces_url));
	const places = [
		...live.filter((row) => !moved.has(row.url)).map((row) => valueText(row, 'url')),
		...referenceSources(
			FAMILIES.flatMap((name) => law.rows[name]),
			sources.map((row) => valueText(row, 'url')),
			code
		)
			.filter((row) => row.status === 'ACTIVE')
			.map((row) => row.url)
	];
	return {
		kind: 'look',
		prompt: [
			`# ${code}/${family}: what changed in the law`,
			`As of ${ctx.today}. Subtotals: ${JSON.stringify(law.rows.subtotal.map((row) => row.code))}. Future filed dates: ${JSON.stringify(ahead)}.`,
			`## The values of ${family} in force on ${ctx.today}`,
			yamlBlock(compactReferences(family === SETTINGS_FAMILY ? law.settings : rows)),
			...sharedBlock,
			...scheduledBlock('; do not report a law already reflected here'),
			`## Official places to check\n${JSON.stringify(places)}`,
			...(memos.length > 0
				? [
						'## Known but incomplete: look for these first',
						'Each is on file and lacks what `missing` names. Check its `places`, and search, for whether that has been published since. Only when an official source now states it, report the finding with `memo` set to the `id` given here, even where the value it states is the one stored. Otherwise leave it out: nothing new is no finding.',
						yamlBlock(
							memos.map((row) => ({
								id: row.id,
								title: row.title,
								summary: row.summary,
								missing: row.missing,
								places: row.source_urls
							}))
						)
					]
				: []),
			...(filed.length > 0
				? [
						'## Already on file; do not report these again, and keep their citations',
						yamlBlock(
							filed.map((row) => ({
								instrument_key: row.instrument_key,
								title: row.title,
								status: row.status
							}))
						)
					]
				: [])
		].join('\n\n')
	};
});

/**
 * The research agents. Without a family it fans out: one run per family of the jurisdiction asked for, or of every one
 * the workspace holds, whether or not a company uses it, all at once, up to the automation's concurrency. A family run
 * reads its law, the shared `lookup` its rows read and the changes already filed, and asks one agent which official
 * instrument sets a value the law does not hold, and whether what its memos lack is out; with a finding, one agent drafts that instrument's changes to the
 * family from the official pages the finding cites, which the run reads for it. An agent writes nothing: it hands its
 * answer to `statutory_filing`, which files one answer at a time over what is on file by then, a sibling's included.
 */
export default automation({
	description: 'automations.statutory_research.description',
	on: [{ cron: '0 3 * * 6' }],
	input: {
		code: { kind: 'text', optional: true },
		family: { kind: 'text', optional: true },
		finding: { kind: 'text', optional: true }
	},
	policies: ['configuration_execution'],
	concurrency: { max: 16 },
	// a search, a model or a page that fails for a moment loses no family: the run starts again
	retry: { attempts: 3, backoff: '1min' },
	run: function* (input, ctx) {
		const code = text(input.code);
		const family = text(input.family);
		if (code === null || family === null) {
			const codes =
				code !== null
					? [code]
					: (yield* queryRows(ctx.query, {
							jurisdiction: { fields: ['code'], limit: 1000 }
						})).jurisdiction.map((row) => valueText(row, 'code'));
			for (const each of codes)
				for (const scope of SCOPES)
					yield* ctx.schedule(
						'statutory_research',
						{ code: each, family: scope },
						{ key: `statutory_research:${each}:${scope}` }
					);
			return;
		}
		const finding = text(input.finding);
		// `ctx.schedule` is refused when a row the run read has changed, and a sibling's filing changes these while the agent
		// thinks. So the question is a scan's page: its end keeps the question with the run, for a retry too, and lets its
		// reads go. Nothing rests on them: `statutory_filing` reads what is on file again.
		const initial: Question = { kind: 'unknown' };
		const question = yield* ctx.query(
			{ jurisdiction: { where: { code: { eq: code } }, fields: ['code'], limit: 1 } },
			function* () {
				return yield* questionOf(ctx, code, family, finding);
			},
			{ initial }
		);
		if (question.kind === 'unknown')
			return yield* Effect.fail(new Refusal({ message: `${code}: unknown jurisdiction.` }));
		if (question.kind === 'decided') return;
		if (question.kind === 'draft') {
			const pages = yield* Effect.forEach(
				question.cited,
				(url) =>
					ctx.web.read(url).pipe(
						Effect.map(
							(page) => `## ${page.title ?? url}\n${url}\n\n${excerpt(page.text, question.quoted)}`
						),
						// a page that does not open is said so: the agent searches for the instrument instead
						Effect.catch((failure) => Effect.succeed(`## ${url}\nNot read: ${failure.message}`))
					),
				{ concurrency: 'unbounded' }
			);
			const drafted = yield* ctx.ai.sys_2
				.infer({
					mode: 'multi',
					model: 'strong',
					tools: ['web_search'],
					// drafting reads the pages it is given: a few searches fill what they do not show
					steps: 3,
					label: `${code}/${family}`,
					system: CHANGES_SYSTEM,
					prompt: [
						question.prompt,
						...(pages.length === 0
							? ['No official page is cited: find the instrument with `web_search`.']
							: ['# The official pages the finding cites, as they read today', ...pages])
					].join('\n\n'),
					output: {
						kind: 'object',
						fields: {
							changes: {
								kind: 'object',
								many: true,
								fields: {
									row_code: { kind: 'text', optional: true },
									field_path: { kind: 'text' },
									new_value: { kind: 'json', optional: true },
									effective_from: { kind: 'text', optional: true },
									notes: { kind: 'text', optional: true }
								}
							},
							missing: { kind: 'text', optional: true },
							notes: { kind: 'text', optional: true }
						}
					}
				})
				.pipe(
					Effect.map((answer) =>
						jsonObject({
							changes: answer.changes ?? [],
							missing: answer.missing ?? null,
							notes: answer.notes ?? null
						})
					),
					// an agent that refuses, or ends without a valid answer, drafted nothing: the finding says why
					Effect.catchTag('FacilityFailure', (failure) =>
						failure.kind === 'invalid'
							? Effect.succeed(jsonObject({ changes: [], refused: failure.message }))
							: Effect.fail(failure)
					)
				);
			yield* ctx.schedule(
				'statutory_filing',
				{ code, family, finding, answer: drafted },
				{ key: `statutory_filing:${finding}:${family}` }
			);
			return;
		}

		const answer = yield* ctx.ai.sys_2.infer({
			mode: 'multi',
			model: 'strong',
			tools: ['web_search'],
			// past a few rounds of searches an agent finds nothing new: it answers from what it has
			steps: 6,
			label: `${code}/${family}`,
			system: FAMILY_SYSTEM,
			prompt: question.prompt,
			rules: [
				{
					expression: `findings.all(f, size(f.instrument) <= ${CITATION_CHARS})`,
					message: `each \`instrument\` is the instrument's short official citation, at most ${CITATION_CHARS} characters, with no section, title or description`
				}
			],
			output: {
				kind: 'object',
				fields: {
					findings: {
						kind: 'object',
						many: true,
						fields: {
							memo: { kind: 'text', optional: true },
							instrument: { kind: 'text' },
							title: { kind: 'text' },
							fit: { kind: 'enum', values: ['VALUE', 'ROW', 'STRUCTURAL'] },
							families: { kind: 'text', many: true },
							summary: { kind: 'text', optional: true },
							announced_on: { kind: 'text', optional: true },
							source_urls: { kind: 'text', many: true },
							source_quote: { kind: 'text', optional: true },
							notes: { kind: 'text', optional: true }
						}
					},
					new_sources: {
						kind: 'object',
						many: true,
						fields: {
							url: { kind: 'text' },
							title: { kind: 'text' },
							family: { kind: 'text', optional: true },
							replaces_url: { kind: 'text', optional: true }
						}
					}
				}
			}
		});
		yield* ctx.schedule(
			'statutory_filing',
			{
				code,
				family,
				answer: jsonObject({
					findings: answer.findings ?? [],
					new_sources: answer.new_sources ?? []
				})
			},
			{ key: `statutory_filing:${code}:${family}` }
		);
	}
});
