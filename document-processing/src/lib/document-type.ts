import { compile, context, type Row } from '@norbital-ai/fuselage';

export const FIELD_TYPES = ['text', 'number', 'date', 'choice', 'yes_no'] as const;

export type DocumentType = Pick<
	Row<'document_types'>,
	'sections' | 'named_by' | 'rules' | 'lookups' | 'semantic_checks'
>;
export type Section = NonNullable<DocumentType['sections']>[number];
export type Field = Section['fields'][number];
export type Lookup = NonNullable<DocumentType['lookups']>[number];

export const KEY = /^[a-z][a-z0-9_]*$/;

const unused = (wanted: string, taken: ReadonlySet<string>) => {
	let key = wanted;
	for (let n = 2; taken.has(key); n++) key = `${wanted}_${n}`;
	return key;
};

function keyed<T extends { readonly key?: string | null; readonly title: string }>(
	entries: readonly T[],
	fallback: string
) {
	const taken = new Set(
		entries.flatMap((entry) => {
			const own = entry.key?.trim();
			return own ? [own] : [];
		})
	);
	return entries.map((entry, index) => {
		const own = entry.key?.trim();
		if (own) return { ...entry, key: own };
		const slug = entry.title
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^[^a-z]+|_+$/g, '');
		const key = unused(slug || `${fallback}_${index + 1}`, taken);
		taken.add(key);
		return { ...entry, key };
	});
}

export const withKeys = (sections: DocumentType['sections'] | undefined) =>
	keyed(sections ?? [], 'section').map((section) => ({
		...section,
		fields: keyed(section.fields, 'value')
	}));

export const valuePaths = (sections: DocumentType['sections']) =>
	withKeys(sections).flatMap((section) =>
		section.fields.map((field) => ({
			path: `${section.key}${section.repeats ? '[]' : ''}.${field.key}`,
			section,
			field
		}))
	);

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

type Problem =
	| {
			readonly field: 'sections';
			readonly key: 'errors.type_title';
	  }
	| {
			readonly field: 'rules' | 'lookups' | 'semantic_checks';
			readonly key: 'errors.type_check_name';
	  }
	| {
			readonly field: 'sections';
			readonly key: 'errors.type_empty' | 'errors.type_key' | 'errors.type_choices';
			readonly values: { readonly name: string };
	  }
	| {
			readonly field: 'named_by' | 'lookups';
			readonly key: 'errors.type_path';
			readonly values: { readonly name: string; readonly path: string };
	  }
	| {
			readonly field: 'rules';
			readonly key: 'errors.type_rule';
			readonly values: { readonly name: string; readonly reason: string };
	  }
	| {
			readonly field: 'lookups';
			readonly key: 'errors.type_table';
			readonly values: { readonly name: string; readonly table: string };
	  }
	| {
			readonly field: 'lookups';
			readonly key: 'errors.type_attribute' | 'errors.type_percent';
			readonly values: { readonly name: string };
	  }
	| {
			readonly field: 'rules' | 'lookups' | 'semantic_checks';
			readonly key: 'errors.type_duplicate_name';
			readonly values: { readonly name: string };
	  }
	| {
			readonly field: 'semantic_checks';
			readonly key: 'errors.type_question';
			readonly values: { readonly name: string };
	  };

function checkUniqueNames(
	field: 'rules' | 'lookups' | 'semantic_checks',
	items: readonly { readonly name: string }[]
): Problem | null {
	const seen = new Set<string>();
	for (const item of items) {
		const name = item.name.trim();
		if (name === '') return { field, key: 'errors.type_check_name' };
		if (seen.has(name)) return { field, key: 'errors.type_duplicate_name', values: { name } };
		seen.add(name);
	}
	return null;
}

export function problemOf(
	type: {
		readonly sections?: DocumentType['sections'];
		readonly named_by?: DocumentType['named_by'];
		readonly rules?: DocumentType['rules'];
		readonly lookups?: DocumentType['lookups'];
		readonly semantic_checks?: DocumentType['semantic_checks'];
	},
	tables: ReadonlySet<string>
): Problem | null {
	const sections = withKeys(type.sections);
	const empty = sections.find((section) => section.fields.length === 0);
	if (sections.length === 0 || empty !== undefined)
		return {
			field: 'sections',
			key: 'errors.type_empty',
			values: { name: empty?.title ?? '' }
		};
	for (const section of sections) {
		if (section.title.trim() === '' || section.fields.some((field) => field.title.trim() === ''))
			return { field: 'sections', key: 'errors.type_title' };
	}
	for (const group of [sections, ...sections.map((section) => section.fields)]) {
		const seen = new Set<string>();
		for (const { key } of group) {
			if (!KEY.test(key) || seen.has(key))
				return { field: 'sections', key: 'errors.type_key', values: { name: key } };
			seen.add(key);
		}
	}
	for (const field of sections.flatMap((section) => section.fields))
		if (field.type === 'choice' && !field.choices?.some((choice) => choice.trim() !== ''))
			return { field: 'sections', key: 'errors.type_choices', values: { name: field.title } };

	const paths = new Set(valuePaths(sections).map(({ path }) => path));
	const unknown = (type.named_by ?? []).find((path) => !paths.has(path) || path.includes('[]'));
	if (unknown !== undefined)
		return {
			field: 'named_by',
			key: 'errors.type_path',
			values: { name: unknown, path: unknown }
		};

	const rules = type.rules ?? [];
	const ruleNameProblem = checkUniqueNames('rules', rules);
	if (ruleNameProblem !== null) return ruleNameProblem;
	for (const rule of rules) {
		const program = formula(sections, rule.formula);
		if ('error' in program)
			return {
				field: 'rules',
				key: 'errors.type_rule',
				values: { name: rule.name.trim(), reason: program.error }
			};
	}

	const lookups = type.lookups ?? [];
	const lookupNameProblem = checkUniqueNames('lookups', lookups);
	if (lookupNameProblem !== null) return lookupNameProblem;
	for (const lookup of lookups) {
		const name = lookup.name.trim();
		const missing = [lookup.value, lookup.code].find((path) => !paths.has(path));
		if (missing !== undefined)
			return { field: 'lookups', key: 'errors.type_path', values: { name, path: missing } };
		const [list] = lookup.code.split('[]');
		if (lookup.code.includes('[]') && !lookup.value.startsWith(`${list}[]`))
			return { field: 'lookups', key: 'errors.type_path', values: { name, path: lookup.code } };
		if (!tables.has(lookup.table))
			return { field: 'lookups', key: 'errors.type_table', values: { name, table: lookup.table } };
		if (lookup.compare !== 'listed' && !lookup.attribute?.trim())
			return { field: 'lookups', key: 'errors.type_attribute', values: { name } };
		if (
			lookup.compare === 'within_percent' &&
			!(lookup.percent != null && Number.isFinite(lookup.percent) && lookup.percent >= 0)
		)
			return { field: 'lookups', key: 'errors.type_percent', values: { name } };
	}

	const semantic = type.semantic_checks ?? [];
	const semanticNameProblem = checkUniqueNames('semantic_checks', semantic);
	if (semanticNameProblem !== null) return semanticNameProblem;
	for (const check of semantic) {
		if (check.question.trim() === '')
			return {
				field: 'semantic_checks',
				key: 'errors.type_question',
				values: { name: check.name.trim() }
			};
	}
	return null;
}
