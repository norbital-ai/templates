import { compile, context, type Row } from '@norbital-ai/fuselage';

/** How a value is written on a document and typed by a person. */
export const FIELD_TYPES = ['text', 'number', 'date', 'choice', 'yes_no'] as const;

export type DocumentType = Pick<
	Row<'document_types'>,
	'sections' | 'named_by' | 'rules' | 'lookups' | 'semantic_checks'
>;
export type Section = NonNullable<DocumentType['sections']>[number];
export type Field = Section['fields'][number];
export type Lookup = NonNullable<DocumentType['lookups']>[number];

const KEY = /^[a-z][a-z0-9_]*$/;

const unused = (wanted: string, taken: ReadonlySet<string>) => {
	let key = wanted;
	for (let n = 2; taken.has(key); n++) key = `${wanted}_${n}`;
	return key;
};

/** Each entry's key: the one it has, else its title in lower case; unique among its siblings. */
function keyed<T extends { readonly key?: string | null; readonly title: string }>(
	entries: readonly T[],
	fallback: string
) {
	const taken = new Set(entries.flatMap((entry) => (entry.key ? [entry.key] : [])));
	return entries.map((entry, index) => {
		if (entry.key) return { ...entry, key: entry.key };
		const slug = entry.title
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^[^a-z]+|_+$/g, '');
		const key = unused(slug || `${fallback}_${index + 1}`, taken);
		taken.add(key);
		return { ...entry, key };
	});
}

/** The sections with every key filled in, so a rule can name any value. */
export const withKeys = (sections: DocumentType['sections'] | undefined) =>
	keyed(sections ?? [], 'section').map((section) => ({
		...section,
		fields: keyed(section.fields, 'value')
	}));

/** Every value a rule, a lookup or a name can point at: `invoice.total`, or `lines[].price` on each line. */
export const valuePaths = (sections: DocumentType['sections']) =>
	withKeys(sections).flatMap((section) =>
		section.fields.map((field) => ({
			path: `${section.key}${section.repeats ? '[]' : ''}.${field.key}`,
			section,
			field
		}))
	);

/** A rule's formula reads each section by its key; a list section is a list of lines. */
export const formula = (sections: DocumentType['sections'], expression: string) =>
	compile(
		context(
			Object.fromEntries(
				withKeys(sections).map((section) => [
					section.key,
					{ kind: 'json', optional: true } as const
				])
			),
			{ numbers: 'float' }
		),
		expression,
		'bool'
	);

type Problem = {
	readonly field: 'sections' | 'named_by' | 'rules' | 'lookups';
	readonly key:
		| 'errors.type_empty'
		| 'errors.type_key'
		| 'errors.type_choices'
		| 'errors.type_path'
		| 'errors.type_rule'
		| 'errors.type_table'
		| 'errors.type_attribute'
		| 'errors.type_percent';
	readonly values: Readonly<Record<'name' | 'path' | 'reason' | 'table', string>>;
};

const said = (values: Partial<Problem['values']>): Problem['values'] => ({
	name: '',
	path: '',
	reason: '',
	table: '',
	...values
});

/** What stops a document type being published: the first thing in it that could never read or check a document. */
export function problemOf(
	type: {
		readonly sections?: DocumentType['sections'];
		readonly named_by?: DocumentType['named_by'];
		readonly rules?: DocumentType['rules'];
		readonly lookups?: DocumentType['lookups'];
	},
	tables: ReadonlySet<string>
): Problem | null {
	const sections = withKeys(type.sections);
	const empty = sections.find((section) => section.fields.length === 0);
	if (sections.length === 0 || empty !== undefined)
		return {
			field: 'sections',
			key: 'errors.type_empty',
			values: said({ name: empty?.title ?? '' })
		};
	for (const group of [sections, ...sections.map((section) => section.fields)]) {
		const seen = new Set<string>();
		for (const { key } of group) {
			if (!KEY.test(key) || seen.has(key))
				return { field: 'sections', key: 'errors.type_key', values: said({ name: key }) };
			seen.add(key);
		}
	}
	for (const field of sections.flatMap((section) => section.fields))
		if (field.type === 'choice' && !field.choices?.length)
			return { field: 'sections', key: 'errors.type_choices', values: said({ name: field.title }) };

	const paths = new Set(valuePaths(sections).map(({ path }) => path));
	const unknown = (type.named_by ?? []).find((path) => !paths.has(path) || path.includes('[]'));
	if (unknown !== undefined)
		return {
			field: 'named_by',
			key: 'errors.type_path',
			values: said({ name: unknown, path: unknown })
		};
	for (const rule of type.rules ?? []) {
		const program = formula(sections, rule.formula);
		if ('error' in program)
			return {
				field: 'rules',
				key: 'errors.type_rule',
				values: said({ name: rule.name, reason: program.error })
			};
	}
	for (const lookup of type.lookups ?? []) {
		const refused = (key: Problem['key'], extra: Partial<Problem['values']> = {}): Problem => ({
			field: 'lookups',
			key,
			values: said({ name: lookup.name, ...extra })
		});
		const missing = [lookup.value, lookup.code].find((path) => !paths.has(path));
		if (missing !== undefined) return refused('errors.type_path', { path: missing });
		// a list's lines look themselves up, or all look up one value of a single section
		const [list] = lookup.code.split('[]');
		if (lookup.code.includes('[]') && !lookup.value.startsWith(`${list}[]`))
			return refused('errors.type_path', { path: lookup.code });
		if (!tables.has(lookup.table)) return refused('errors.type_table', { table: lookup.table });
		if (lookup.compare !== 'listed' && !lookup.attribute) return refused('errors.type_attribute');
		if (lookup.compare === 'within_percent' && !(lookup.percent != null && lookup.percent >= 0))
			return refused('errors.type_percent');
	}
	return null;
}
