import { Effect } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import { confirm_action } from '@norbital-ai/ui';

/** Something done to the records `M`: to one from its row, or to the selected ones from the view's actions menu. */
export type RowAct<M extends string> = {
	readonly icon: string;
	readonly name: string;
	readonly description: string;
	/** Asked first; declining does nothing. */
	readonly confirm?: string;
	readonly run: (ids: readonly Id<M>[]) => Effect.Effect<unknown, Error>;
};

/** `acts` for a `Table`'s rows. */
export const onRow = <M extends string>(acts: readonly RowAct<M>[]) =>
	acts.map(({ name, confirm, run }) => ({
		label: name,
		...(confirm === undefined ? {} : { confirm }),
		run: (row: { readonly id: Id<M> }) => run([row.id])
	}));

/** `acts` for the actions menu of a view, over its selection. */
export const onSelection = <M extends string>(acts: readonly RowAct<M>[]) =>
	acts.map(({ icon, name, description, confirm, run }) => ({
		icon,
		name,
		description,
		requires_selection: true as const,
		run: (ids: readonly Id<M>[]) =>
			confirm === undefined
				? run(ids)
				: confirm_action({ title: confirm, confirm_label: name, destructive: true }).pipe(
						Effect.flatMap((yes) => (yes ? run(ids) : Effect.void))
					)
	}));
