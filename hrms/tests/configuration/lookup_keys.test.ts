// A key in a catalog's lookup is law or policy. A key nothing reads looks enforced and is not.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { LAW_ROWS } from '../../src/data/model/jurisdiction/service/law.ts';
import { isObject } from '../kit.ts';
import { RULE_CASES } from './rule_cases.ts';

/** Every row of each synthetic rule set on each of its change dates, and the settings beside them: each may hold a lookup. */
const ROWS: readonly Record<string, unknown>[] = RULE_CASES.flatMap(({ standing }) =>
	standing.flatMap((law) => [law.settings, ...LAW_ROWS.flatMap((family) => law.rows[family])])
);
const sources = (dir: string): readonly string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? sources(path) : /\.(ts|svelte)$/.test(name) ? [path] : [];
	});
/** Read by building the key, one per wage band. */
const TABLES = new Set(['cpf_rates']);
/** A row's named keys, and those of the objects directly under them. Deeper levels are tables, not settings. */
const keysOf = (lookup: unknown): readonly string[] =>
	(isObject(lookup) ? Object.entries(lookup) : [])
		.flatMap(([key, item]) => [
			key,
			...(isObject(item) && !TABLES.has(key) ? Object.keys(item) : [])
		])
		.filter((key) => /^[a-z][a-z0-9_]*$/.test(key));

describe('the events a law names', () => {
	it('hold every kind its leave rows open on: one left out could not be chosen on a contract', () => {
		const unnamed = RULE_CASES.flatMap(({ code, standing }) =>
			standing.flatMap((law) => {
				const named = isObject(law.settings.lookup) ? law.settings.lookup.event_kinds : undefined;
				return law.rows.leave_catalog.flatMap((row) =>
					Object.keys(
						isObject(row.lookup) && isObject(row.lookup.opened_by) ? row.lookup.opened_by : {}
					)
						.filter((kind) => !(Array.isArray(named) && named.includes(kind)))
						.map((kind) => `${code} ${String(row.code)}: ${kind}`)
				);
			})
		);
		assert.deepEqual([...new Set(unnamed)], []);
	});
});

describe('catalog lookups', () => {
	it('declare nothing new that nothing reads', () => {
		const code = sources('src')
			.map((path) => readFileSync(path, 'utf8'))
			.join('\n');
		const expressions = ROWS.flatMap((row) => [
			...Object.entries(row).flatMap(([key, value]) =>
				key === 'lookup' || key === 'references' || typeof value !== 'string' ? [] : [value]
			),
			...(isObject(row.lookup) && typeof row.lookup.entitlement === 'string'
				? [row.lookup.entitlement]
				: [])
		]).join('\n');
		const read = new Set(`${code}\n${expressions}`.match(/[A-Za-z_][A-Za-z0-9_]*/g));
		const declared = new Set(ROWS.flatMap((row) => keysOf(row.lookup)));
		assert.deepEqual(
			[...declared].filter((key) => !read.has(key)).toSorted(),
			[],
			'a lookup key nothing reads: read it, or remove it'
		);
	});
});
