import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import type { JsonObject } from '../lib/contracts.js';
import { LAW_ROWS, lawRead, lawsOf, standing } from '../data/model/jurisdiction/service/law.js';
import { queryRows, valueText } from '../lib/reads.js';
import { isJsonObject, jsonObject, Refusal, type Json } from '../lib/foundation.js';
import {
	FAMILIES,
	FAMILY_NOTES,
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
const RESEARCH_DISCIPLINE =
	'Only `tools.web_search` is available in `run_js` (no HTTP fetch or download). Batch related queries with `Promise.all` in one `run_js` call, keep every `query` <= 128 characters, and project compact fields (`title`, `url`, `date`, `excerpt`) so script output stays under 20 KB. Call `submit` with `{ value }` as soon as official values are verified — do not re-verify settled items.';
const FAMILY_SYSTEM = [
	"You research one family of one jurisdiction's payroll configuration. Report each legal instrument (an act, regulation, gazette notice or official rate announcement) that changed a value of the family or is announced to change it, and audit every rate, ceiling, amount, day count and deadline against the row's own `references` quotes and official law in force: a value that contradicts its own quoted law is a finding even when no search confirms it. Classify how each fits. Never write a model: the automation records your answer as proposals for human review.",
	'Each finding names one instrument by its official citation in `instrument` (for example `PP 46/2015`; the same law must keep the same citation), with `source_urls` and the exact sentence or table in `source_quote`.',
	`\`fit\` is \`VALUE\` when a value in an existing row changes, \`ROW\` when a new or removed row of an existing family carries it, and \`STRUCTURAL\` when no family below can hold it (a new kind of scheme or calculation, a new subtotal, rule or filing). \`families\` names every family whose owned fields change (top-level \`lookup\` tables belong to \`${SETTINGS_FAMILY}\`, not a catalogue row); a new scheme is classified by what it does, not by what it is called.`,
	'List an official place you find that is missing from `Official places to check` in `new_sources`, with `replaces_url` when it replaces one that moved. Use only government, tax-authority or social-security sources. If nothing differs (including after accounting for scheduled future changes), return no findings.',
	RESEARCH_DISCIPLINE,
	'## Families',
	yamlBlock(Object.fromEntries(SCOPES.map((name) => [name, FAMILY_NOTES[name]])))
].join('\n\n');
const CHANGES_SYSTEM = [
	'You check one jurisdiction payroll configuration against one legal instrument. Report only the fields whose official value differs from the configuration given, each as one change. Never invent an effective date: leave `effective_from` empty unless the source states it. Never write a model: the automation records your answer as proposals for human review.',
	`Each change names one field: \`row_code\` the catalogue row's code (empty for \`${SETTINGS_FAMILY}\`), \`field_path\` its dot path (for example \`lookup.monthly_salary_ceiling\`), \`new_value\` the official value. A new or removed catalogue row uses \`field_path\` \`${WHOLE_ROW}\`, with \`new_value\` the whole row shaped like its neighbours or empty; it names subtotals by code. A law that steps through several dates gives one change per date.`,
	`Only emit fields owned by the target family: top-level \`lookup.*\` belongs to \`${SETTINGS_FAMILY}\` with empty \`row_code\`, never under a catalogue row's \`lookup\`. If a scheduled change already sets the official value on that date, do not emit it.`,
	"Give the law's own `effective_from` (YYYY-MM-DD) only where the source states it. Note doubts in `notes`. If nothing differs, return no changes. Use only government, tax-authority or social-security sources.",
	RESEARCH_DISCIPLINE
].join('\n\n');
const text = (value: Json | undefined): string | null =>
	typeof value === 'string' && value !== '' ? value : null;

/**
 * The research agents. Without a family it fans out: one run per family of each jurisdiction asked for (or in use), all
 * at once, up to the automation's concurrency. A family run reads its law and asks one agent what changed and whether
 * each value still stands; with a finding, one agent drafts that instrument's changes to the family. An agent writes
 * nothing: it hands its answer to `statutory_filing`, which files one answer at a time, so agents never refuse each
 * other's writes and each run stays inside its CPU budget.
 */
export default automation({
	description:
		'Every Saturday, one research agent per family (the settings, each catalogue, the registered rules and effects) of each jurisdiction in use, all at once, reads official sources and audits its values; one agent per family a finding touches drafts its dated changes. Their answers are filed as proposed findings, not in force until a person confirms one.',
	on: [{ cron: '0 3 * * 6' }],
	input: {
		code: { kind: 'text', optional: true },
		family: { kind: 'text', optional: true },
		finding: { kind: 'text', optional: true }
	},
	policies: ['configuration_execution'],
	concurrency: { max: 16 },
	run: function* (input, ctx) {
		const code = text(input.code);
		const family = text(input.family);
		if (code === null || family === null) {
			const codes =
				code !== null
					? [code]
					: [
							...new Set(
								(yield* queryRows(ctx.query, {
									entity: { fields: ['settings_code'], limit: 10000 }
								})).entity.map((row) => valueText(row, 'settings_code'))
							)
						];
			for (const each of codes)
				for (const scope of SCOPES)
					yield* ctx.schedule('statutory_research', { code: each, family: scope });
			return;
		}
		const held = yield* queryRows(ctx.query, {
			...lawRead([code]),
			statutory_finding: { where: { jurisdiction_code: { eq: code } }, limit: 10000 },
			statutory_source: { where: { jurisdiction_code: { eq: code } }, limit: 10000 }
		});
		const law = lawsOf(held)(code, ctx.today);
		if (law === undefined)
			return yield* Effect.fail(new Refusal({ message: `${code}: unknown jurisdiction.` }));
		/** The changes in force that have yet to start, and their patches scoped to this family. */
		const upcoming = (held.jurisdiction_change ?? [])
			.filter((row) => standing(row) && valueText(row, 'effective_from') > ctx.today)
			.toSorted((left, right) =>
				valueText(left, 'effective_from').localeCompare(valueText(right, 'effective_from'))
			);
		const ahead = upcoming.map((row) => valueText(row, 'effective_from'));
		const scheduled = upcoming.flatMap((row) => {
			if (!isJsonObject(row.law)) return [];
			const patch =
				family === SETTINGS_FAMILY
					? Object.fromEntries(
							SETTINGS_BLOCKS.flatMap((block) =>
								Object.hasOwn(row.law, block) ? [[block, row.law[block]]] : []
							)
						)
					: Object.hasOwn(row.law, family)
						? { [family]: row.law[family] }
						: {};
			return Object.keys(patch).length === 0
				? []
				: [{ effective_from: valueText(row, 'effective_from'), law: patch }];
		});
		const findings = held.statutory_finding ?? [];
		const finding = text(input.finding);

		if (finding !== null) {
			const instrument = findings.find((row) => row.id === finding);
			if (instrument === undefined)
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${finding}: statutory finding not found.` })
				);
			const rows = byCode(LAW_ROWS.flatMap((name) => (name === family ? law.rows[name] : [])));
			const topLookupKeys = isJsonObject(law.settings.lookup)
				? Object.keys(law.settings.lookup).toSorted()
				: [];
			const needsSubtotals = instrument.fit !== 'VALUE';
			const answer = yield* ctx.ai.sys_2.infer({
				mode: 'multi',
				model: 'strong',
				tools: ['web_search'],
				label: `${code}/${family}`,
				system: CHANGES_SYSTEM,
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
								yamlBlock(compactReferences(rows))
							]),
					...(scheduled.length > 0
						? [
								`## Scheduled changes already filed for ${family} (effective after ${ctx.today})`,
								yamlBlock(compactReferences(scheduled))
							]
						: [])
				]
					.filter((part) => part.length > 0)
					.join('\n\n'),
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
						}
					}
				}
			});
			yield* ctx.schedule('statutory_filing', {
				code,
				family,
				finding,
				answer: jsonObject({ changes: answer.changes ?? [] })
			});
			return;
		}

		const sources = held.statutory_source ?? [];
		const live = sources.filter((row) => row.status === 'ACTIVE');
		// an activated replacement takes over from the page it replaces
		const moved = new Set(live.map((row) => row.replaces_url));
		const places = [
			...live.filter((row) => !moved.has(row.url)).map((row) => valueText(row, 'url')),
			...referenceSources(
				FAMILIES.flatMap((name) => law.rows[name]),
				sources.map((row) => valueText(row, 'url'))
			)
				.filter((row) => row.status === 'ACTIVE')
				.map((row) => row.url)
		];
		const answer = yield* ctx.ai.sys_2.infer({
			mode: 'multi',
			model: 'strong',
			tools: ['web_search'],
			label: `${code}/${family}`,
			system: FAMILY_SYSTEM,
			prompt: [
				`# ${code}/${family}: what changed in the law`,
				`As of ${ctx.today}. Subtotals: ${JSON.stringify(law.rows.subtotal.map((row) => row.code))}. Future filed dates: ${JSON.stringify(ahead)}.`,
				`## Audit these values of ${family}: every value, against its \`references\` and official law`,
				yamlBlock(
					compactReferences(
						family === SETTINGS_FAMILY
							? law.settings
							: byCode(LAW_ROWS.flatMap((name) => (name === family ? law.rows[name] : [])))
					)
				),
				...(scheduled.length > 0
					? [
							`## Scheduled changes already filed for ${family} (effective after ${ctx.today}); do not report a law already reflected here`,
							yamlBlock(compactReferences(scheduled))
						]
					: []),
				`## Official places to check\n${JSON.stringify(places)}`,
				...(findings.length > 0
					? [
							`## Already on file; do not report these again\n${JSON.stringify(findings.map((row) => row.title))}`
						]
					: [])
			].join('\n\n'),
			output: {
				kind: 'object',
				fields: {
					findings: {
						kind: 'object',
						many: true,
						fields: {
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
		yield* ctx.schedule('statutory_filing', {
			code,
			family,
			answer: jsonObject({
				findings: answer.findings ?? [],
				new_sources: answer.new_sources ?? []
			})
		});
	}
});
