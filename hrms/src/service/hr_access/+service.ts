import type { PageContext } from '@norbital-ai/fuselage/page';

type Viewer = Pick<PageContext, 'actor' | 'policies'>;
const OPERATORS = ['hr_controller', 'entity_hr_controller', 'hr_manager'] as const;

/** Show custom HR write controls only to operators. Grants enforce each write. */
export const canManageHr = (ctx: Viewer): boolean =>
	(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
	OPERATORS.some((policy) => ctx.policies.includes(policy));

/** L1 reads the same boards without the import and edit actions. */
export const isHr = (ctx: Viewer): boolean => canManageHr(ctx) || ctx.policies.includes('manager');

/** Whether the viewer's policies let them do this to a model's rows, directly or through an approval. */
export const mayWrite = (
	ctx: Pick<PageContext, 'ui'>,
	model: string,
	verb: 'create' | 'update' | 'delete'
): boolean => {
	const grant = ctx.ui.kinds.catalog?.[model]?.grants?.[verb];
	return grant === 'allow' || grant === 'conditional';
};
