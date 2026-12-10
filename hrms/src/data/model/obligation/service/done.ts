import { confirm_action } from '@norbital-ai/ui';
import type { PlainDate, Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';

/** Whether the person means it: a done task is locked for good. */
export const confirmDone = (ctx: Pick<PageContext, 't'>) =>
	confirm_action({
		title: ctx.t('obligation.done_confirm'),
		body: ctx.t('obligation.done_final'),
		confirm_label: ctx.t('obligation.done')
	});

/** Marks these tasks as done today. */
export const doneAct = (
	ctx: Pick<PageContext, 'act'>,
	tasks: readonly Pick<Row<'obligation'>, 'id' | 'revision'>[],
	today: PlainDate
) =>
	ctx.act({
		'obligation.update': tasks.map(({ id, revision }) => ({
			target: { id, revision },
			set: { state: 'FULFILLED', fulfilled_on: today }
		}))
	});
