import type { Row } from '@norbital-ai/fuselage';
import type { PageContextFor } from '@norbital-ai/fuselage/page';

type Template = Row<'document_templates'>;

/** A revision starts from what orders print now; publishing it makes it current for orders not yet confirmed. */
export const reviseTemplate = (
	ctx: PageContextFor<{ query: { document_templates: 'default' }; create: ['document_templates'] }>,
	kind: Template['kind'],
	locale: Template['locale'],
	from: Template | undefined
) =>
	ctx.open('document_templates', 'new', {
		values: {
			kind,
			locale,
			...(from
				? {
						title: from.title,
						body: from.body,
						...(from.print_layout ? { print_layout: from.print_layout } : {}),
						...(from.letterhead ? { letterhead: from.letterhead } : {}),
						...(from.contract_stamp ? { contract_stamp: from.contract_stamp } : {})
					}
				: {})
		}
	});
