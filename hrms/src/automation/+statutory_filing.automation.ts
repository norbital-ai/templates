import { automation } from '@norbital-ai/fuselage';
import { Effect, Hash, Schema } from 'effect';
import type { JsonObject } from '../lib/contracts.js';
import { lawRead, lawsOf, standing } from '../data/model/jurisdiction/service/law.js';
import { idsOf, objectValue, queryRows, valueText } from '../lib/reads.js';
import { isJsonObject, jsonObject, Refusal, stableJson, type Json } from '../lib/foundation.js';
import {
	FAMILIES,
	planChanges,
	referenceSources,
	sortFindings
} from '../data/model/statutory_finding/service/research.js';

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));
/** What a research agent answers, as `statutory_research` hands it on. */
const Answer = Schema.Struct({
	findings: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				instrument: Schema.String,
				title: Schema.String,
				fit: Schema.Literals(['VALUE', 'ROW', 'STRUCTURAL']),
				families: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
				summary: Text,
				announced_on: Text,
				source_urls: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
				source_quote: Text,
				notes: Text
			})
		)
	),
	new_sources: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				url: Schema.String,
				title: Schema.String,
				family: Text,
				replaces_url: Text
			})
		)
	),
	changes: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				row_code: Text,
				field_path: Schema.String,
				new_value: Schema.optionalKey(Schema.NullOr(Schema.Json)),
				effective_from: Text,
				notes: Text
			})
		)
	),
	/** A drafting agent's word on why the instrument changes nothing of its family. */
	notes: Text,
	/** Why a drafting agent gave no answer: it refused, or ended without a valid one. */
	refused: Text
});
const text = (value: Json | undefined): string | null =>
	typeof value === 'string' && value !== '' ? value : null;
/** The finding a change was filed under, read plain or with its status. */
const findingOf = (row: JsonObject): string | null =>
	isJsonObject(row.finding_id) ? String(row.finding_id.id) : text(row.finding_id);

/**
 * Files one research agent's answer: its findings and sources, or the changes it drafted for one finding. One answer at
 * a time across every jurisdiction, so no two filings refuse each other's writes; a filing is a few reads and writes,
 * never an agent. A new finding asks `statutory_research` for one drafting agent per family it touches. A draft that
 * changes nothing says why on its finding, and closes a finding of that family alone: it was no drift.
 */
export default automation({
	description:
		'Files what one research agent found: proposed findings and their sources, or the dated changes it drafted for a finding. One at a time; a change is not in force until a person confirms its finding.',
	input: {
		code: { kind: 'text' },
		family: { kind: 'text' },
		finding: { kind: 'text', optional: true },
		answer: { kind: 'json' }
	},
	policies: ['configuration_execution'],
	concurrency: { max: 1 },
	// a write that lost a race to a person's edit, or a moment's failure, files the answer again
	retry: { attempts: 5, backoff: '10s' },
	run: function* (input, ctx) {
		const { code, family } = input;
		const { trigger } = ctx;
		// the research run whose agent gave this answer: its transcript is that run's
		const by = trigger.kind === 'system' ? trigger.by : undefined;
		const agentRun = by !== undefined && 'run' in by ? by.run : null;
		const researchRun = agentRun === null ? {} : { research_run_id: agentRun };
		const answer = yield* Schema.decodeUnknownEffect(Answer)(input.answer).pipe(
			Effect.mapError(
				() => new Refusal({ message: `${code}/${family}: not an answer a research agent gives.` })
			)
		);
		const lawQuery = lawRead([code]);
		const held = yield* queryRows(ctx.query, {
			...lawQuery,
			jurisdiction_change: {
				...lawQuery.jurisdiction_change,
				fields: [...lawQuery.jurisdiction_change.fields, 'revision']
			},
			statutory_finding: { where: { jurisdiction_code: { eq: code } }, limit: 10000 },
			statutory_source: { where: { jurisdiction_code: { eq: code } }, limit: 10000 }
		});
		const law = lawsOf(held)(code, ctx.today);
		if (law === undefined)
			return yield* Effect.fail(new Refusal({ message: `${code}: unknown jurisdiction.` }));
		const changes = held.jurisdiction_change ?? [];
		const findings = held.statutory_finding ?? [];
		const sources = held.statutory_source ?? [];

		const targetOf = (row: JsonObject) => ({ id: row.id ?? null, revision: row.revision ?? null });
		const targetsById = (rows: readonly JsonObject[]) =>
			new Map(rows.map((row) => [valueText(row, 'id'), targetOf(row)]));
		const write = Effect.fnUntraced(function* (acts: JsonObject) {
			if (Object.keys(acts).length === 0) return [];
			// a retried run answers an act it already committed from that commit, and makes one it did not
			const written = yield* ctx.act(acts, {
				key: `${ctx.trigger.id}:${Hash.string(stableJson(acts))}`
			});
			if (written.kind !== 'committed')
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${family}: the write was held for approval.` })
				);
			return written.records;
		});

		const finding = text(input.finding);
		if (finding !== null) {
			const instrument = findings.find((row) => row.id === finding);
			if (instrument === undefined)
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${finding}: statutory finding not found.` })
				);
			const patchOf = (row: JsonObject) => ({
				effective_from: valueText(row, 'effective_from'),
				law: objectValue(row.law)
			});
			const mine = changes.filter((row) => findingOf(row) === finding);
			const { planned, skipped, undated } = planChanges({
				family,
				chain: changes.filter(standing).map((row) => ({
					id: valueText(row, 'id'),
					effective_from: valueText(row, 'effective_from'),
					patch: objectValue(row.law)
				})),
				drafted: mine.map(patchOf),
				known: changes
					.filter((row) => findingOf(row) !== null && findingOf(row) !== finding)
					.map(patchOf),
				reported: answer.changes ?? []
			});
			// one change per date under a finding: a later family's patch joins the row its date already has
			const drafted = new Map(mine.map((row) => [valueText(row, 'effective_from'), row]));
			const fresh = planned.filter((patch) => !drafted.has(patch.effective_from));
			const grown = planned.flatMap((patch) => {
				const row = drafted.get(patch.effective_from);
				return row === undefined ? [] : [{ target: targetOf(row), law: patch.law }];
			});
			const refused = text(answer.refused ?? null);
			const unchanged = refused === null && planned.length === 0 && undated.length === 0;
			const noted = [
				// what the source does not date is left for a person: a change of law always has its date
				...(undated.length === 0 ? [] : [`Undated, ${code}/${family}:`, ...undated]),
				...(refused === null ? [] : [`Not drafted, ${code}/${family}: ${refused}`]),
				...(unchanged
					? [
							`No change, ${code}/${family}: ${
								text(answer.notes ?? null) ??
								(skipped.length === 0
									? 'the instrument sets no value of this family.'
									: `the law already holds, or does not take, ${skipped.join(', ')}.`)
							}`
						]
					: [])
			];
			// a finding of this family alone that drafts no change is no drift: it closes, saying why
			const families = Array.isArray(instrument.families) ? instrument.families : [];
			const closes =
				unchanged &&
				mine.length === 0 &&
				instrument.status === 'PROPOSED' &&
				families.every((name) => name === family);
			yield* write({
				...(fresh.length === 0
					? {}
					: {
							'jurisdiction_change.create': fresh.map((patch) => ({
								...patch,
								finding_id: finding,
								jurisdiction_code: code
							}))
						}),
				...(grown.length === 0
					? {}
					: {
							'jurisdiction_change.update': grown.map(({ target, law }) => ({
								target,
								set: { law }
							}))
						}),
				...(noted.length === 0 || instrument.status === 'REJECTED'
					? {}
					: {
							'statutory_finding.update': [
								{
									target: targetOf(instrument),
									set: {
										notes: [text(instrument.notes), ...noted]
											.filter((line) => line !== null)
											.join('\n'),
										...(closes ? { status: 'REJECTED' } : {})
									}
								}
							]
						})
			});
			return;
		}

		// what an earlier attempt of this run filed is filed again from the same reads: those acts answer from their commits
		const others = (row: JsonObject) => agentRun === null || row.research_run_id !== agentRun;
		const known = findings.filter(others);
		const kept = sources.filter(others);
		const live = kept.filter((row) => row.status === 'ACTIVE');
		// an activated replacement takes over from the page it replaces
		const moved = new Set(live.map((row) => row.replaces_url));
		const active = live.filter((row) => !moved.has(row.url));
		const bootstrapped = referenceSources(
			FAMILIES.flatMap((name) => law.rows[name]),
			kept.map((row) => valueText(row, 'url'))
		);
		const { fresh, merged } = sortFindings(
			answer.findings ?? [],
			known.flatMap((row) => {
				const status = valueText(row, 'status');
				return status === 'PROPOSED' || status === 'CONFIRMED' || status === 'REJECTED'
					? [
							{
								id: valueText(row, 'id'),
								instrument_key: valueText(row, 'instrument_key'),
								status,
								source_urls: (Array.isArray(row.source_urls) ? row.source_urls : []).map(String)
							}
						]
					: [];
			})
		);
		if (live.length > active.length)
			yield* write({
				'statutory_source.update': live
					.filter((row) => moved.has(row.url))
					.map((row) => ({ target: row, set: { status: 'RETIRED' } }))
			});
		const created = yield* write(
			fresh.length === 0
				? {}
				: {
						'statutory_finding.create': fresh.map((row) =>
							jsonObject({ ...row, jurisdiction_code: code, ...researchRun })
						)
					}
		);
		if (merged.length > 0) {
			const findingTargets = targetsById(known);
			yield* write({
				'statutory_finding.update': merged.map(([target, source_urls]) => ({
					target: findingTargets.get(target) ?? null,
					set: { source_urls }
				}))
			});
		}
		const recorded = new Set([
			...kept.map((row) => row.url),
			...bootstrapped.map((row) => row.url)
		]);
		const proposedSources = new Map(
			(answer.new_sources ?? [])
				.filter((row) => !recorded.has(row.url) && URL.canParse(row.url))
				.map((row) => [row.url, row])
		);
		const opened = yield* write(
			bootstrapped.length + proposedSources.size === 0
				? {}
				: {
						'statutory_source.create': [
							...bootstrapped.map(({ title, url }) =>
								jsonObject({
									title,
									url,
									jurisdiction_code: code,
									origin: 'REFERENCE',
									...researchRun
								})
							),
							...[...proposedSources.values()].map((row) =>
								jsonObject({
									...row,
									jurisdiction_code: code,
									origin: 'AGENT',
									...researchRun
								})
							)
						]
					}
		);
		// an official citation the law already carries needs no second review; every active source records this check
		const newlyOpened: string[] = [];
		for (const [index, row] of bootstrapped.entries()) {
			if (row.status !== 'ACTIVE') continue;
			const id = opened[index]?.id;
			if (typeof id !== 'string' || id === '')
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${family}: created source record missing id.` })
				);
			newlyOpened.push(id);
		}
		const checked = [...active.map((row) => valueText(row, 'id')), ...newlyOpened];
		if (checked.length > 0) {
			const sourceTargets = targetsById(active);
			if (newlyOpened.length > 0) {
				const createdSources = (yield* queryRows(ctx.query, {
					statutory_source: {
						where: { id: { in: idsOf('statutory_source', newlyOpened) } },
						fields: ['revision'],
						limit: 10000
					}
				})).statutory_source;
				for (const row of createdSources) sourceTargets.set(valueText(row, 'id'), targetOf(row));
			}
			yield* write({
				'statutory_source.update': checked.map((target) => ({
					target: sourceTargets.get(target) ?? null,
					set: { status: 'ACTIVE', last_checked_on: ctx.today }
				}))
			});
		}
		// each new finding's changes: one drafting agent per family it touches, all at once
		const ids = created.filter((row) => row.model === 'statutory_finding');
		for (const [index, row] of fresh.entries()) {
			const id = ids[index]?.id;
			if (id === undefined || row.fit === 'STRUCTURAL') continue;
			for (const touched of row.families ?? [])
				yield* ctx.schedule('statutory_research', { code, family: touched, finding: id });
		}
	}
});
