// Direct-import formal verification of Document Type schema keying, path derivation, and publish validation.
import { problemOf, valuePaths, withKeys, type DocumentType } from './+service.ts';

type Probe =
	| 'valid'
	| 'empty_sections'
	| 'duplicate_key'
	| 'empty_choice'
	| 'list_named_by'
	| 'bad_rule'
	| 'missing_table'
	| 'bad_percent'
	| 'empty_question';

let probe: Probe = 'valid';

export function setProbe(next: Probe) {
	probe = next;
}

const baseSections: NonNullable<DocumentType['sections']> = [
	{
		title: 'Header',
		repeats: false,
		fields: [
			{ title: 'Vendor', type: 'text', required: true },
			{ title: 'Vendor', type: 'choice', choices: ['A', 'B'] }
		]
	},
	{
		key: 'items',
		title: 'Items',
		repeats: true,
		fields: [
			{ key: 'sku', title: 'SKU', type: 'text' },
			{ key: 'price', title: 'Price', type: 'number' }
		]
	}
];

/** Key derivation avoids collisions, valuePaths formats scalar & repeating paths, and problemOf rejects invalid specs. */
export function documentTypeValidationSound() {
	const keyed = withKeys(baseSections);
	const headerFields = keyed[0]?.fields ?? [];
	if (headerFields[0]?.key !== 'vendor' || headerFields[1]?.key !== 'vendor_2') return false;
	const paths = valuePaths(baseSections).map((p) => p.path);
	if (!paths.includes('header.vendor') || !paths.includes('items[].price')) return false;

	const tables = new Set(['prices']);
	if (probe === 'empty_sections') {
		return problemOf({ sections: [] }, tables)?.key === 'errors.type_empty';
	}
	if (probe === 'duplicate_key') {
		return (
			problemOf(
				{
					sections: [
						{
							key: 'dup',
							title: 'A',
							fields: [{ key: 'x', title: 'X', type: 'text' }]
						},
						{
							key: 'dup',
							title: 'B',
							fields: [{ key: 'y', title: 'Y', type: 'text' }]
						}
					]
				},
				tables
			)?.key === 'errors.type_key'
		);
	}
	if (probe === 'empty_choice') {
		return (
			problemOf(
				{
					sections: [
						{
							key: 's',
							title: 'S',
							fields: [{ key: 'c', title: 'Choice', type: 'choice', choices: ['  '] }]
						}
					]
				},
				tables
			)?.key === 'errors.type_choices'
		);
	}
	if (probe === 'list_named_by') {
		return (
			problemOf({ sections: baseSections, named_by: ['items[].sku'] }, tables)?.key ===
			'errors.type_path'
		);
	}
	if (probe === 'bad_rule') {
		return (
			problemOf(
				{
					sections: baseSections,
					rules: [{ name: 'R1', formula: 'broken', severity: 'error' }]
				},
				tables,
				() => 'syntax error'
			)?.key === 'errors.type_rule'
		);
	}
	if (probe === 'missing_table') {
		return (
			problemOf(
				{
					sections: baseSections,
					lookups: [
						{
							name: 'L1',
							value: 'items[].price',
							code: 'items[].sku',
							table: 'unknown',
							compare: 'listed',
							severity: 'error'
						}
					]
				},
				tables
			)?.key === 'errors.type_table'
		);
	}
	if (probe === 'bad_percent') {
		return (
			problemOf(
				{
					sections: baseSections,
					lookups: [
						{
							name: 'L1',
							value: 'items[].price',
							code: 'items[].sku',
							table: 'prices',
							compare: 'within_percent',
							attribute: 'max_price',
							percent: -5,
							severity: 'error'
						}
					]
				},
				tables
			)?.key === 'errors.type_percent'
		);
	}
	if (probe === 'empty_question') {
		return (
			problemOf(
				{
					sections: baseSections,
					semantic_checks: [{ name: 'Q1', question: '   ', severity: 'warning' }]
				},
				tables
			)?.key === 'errors.type_question'
		);
	}
	return (
		problemOf(
			{
				sections: baseSections,
				named_by: ['header.vendor'],
				rules: [{ name: 'R1', formula: 'true', severity: 'error' }],
				lookups: [
					{
						name: 'L1',
						value: 'items[].price',
						code: 'items[].sku',
						table: 'prices',
						compare: 'within_percent',
						attribute: 'max_price',
						percent: 5,
						severity: 'error'
					}
				],
				semantic_checks: [{ name: 'Q1', question: 'Signed?', severity: 'warning' }]
			},
			tables,
			() => null
		) === null
	);
}
