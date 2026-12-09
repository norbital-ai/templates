import type { PageContext } from '@norbital-ai/fuselage/page';

/** Whether the viewer's policies let them do this to a model's rows, directly or through an approval. */
export const mayWrite = (
	ctx: Pick<PageContext, 'ui'>,
	model: string,
	verb: 'create' | 'update' | 'delete'
): boolean => {
	const grant = ctx.ui.kinds.catalog?.[model]?.grants?.[verb];
	return grant === 'allow' || grant === 'conditional';
};
