import type { PageContext } from '@norbital-ai/fuselage/page';

const HR_POLICIES = [
	'hr_controller',
	'entity_hr_controller',
	'hr_manager',
	'manager',
	'senior_management'
] as const;

/** Whether the viewer reads companies' HR records, not only their own: an administrator, HR or management. */
export const isHr = (ctx: Pick<PageContext, 'actor' | 'policies'>): boolean =>
	(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
	HR_POLICIES.some((policy) => ctx.policies.includes(policy));
