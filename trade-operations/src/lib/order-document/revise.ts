import type { Row } from '@norbital-ai/fuselage';
import { open_record } from '@norbital-ai/ui';

type Template = Row<'document_templates'>;

/** A revision starts from what orders print now; publishing it makes it current for orders not yet confirmed. */
export const reviseTemplate = (
	kind: Template['kind'],
	locale: Template['locale'],
	from: Template | undefined
) =>
	open_record('document_templates', 'new', {
		values: {
			kind,
			locale,
			...(from
				? {
						title: from.title,
						body: from.body,
						layout: from.layout,
						print_fields: from.print_fields,
						...(from.print_layout ? { print_layout: from.print_layout } : {}),
						...(from.letterhead ? { letterhead: from.letterhead } : {}),
						...(from.contract_stamp ? { contract_stamp: from.contract_stamp } : {})
					}
				: {})
		}
	});
