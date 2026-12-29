// Pure zero-runtime-dep document extraction schema constants and non-overwriting field fill helper.
import type { ValueOf } from '@norbital-ai/fuselage';

export const DEFAULT_PO_DOCUMENT_KIND = 'purchase_order' as const;

export const PRINTED = {
	kind: 'object',
	many: true,
	optional: true,
	fields: {
		field: { kind: 'text' },
		page: { kind: 'int', optional: true },
		text: { kind: 'text' }
	}
} as const;
export type Printed = NonNullable<ValueOf<typeof PRINTED>>[number];

export const CITE =
	'For every value you give, add an entry to `printed`: the name of its field, the page it is printed on, and the words there, copied.';

export const MAX_SINGLE_INFER_FILES = 16;

export const blank = <V>(current: V | null, value: V | null | undefined) =>
	(current === null || current === '') && value != null ? value : current;
