import type { PageContext } from '@norbital-ai/fuselage/page';
import { enum_text } from '@norbital-ai/ui';
import { Option, Schema } from 'effect';
import { isJsonObject } from '../../../service/foundation/+service.js';
import { pageLaws } from '../law.svelte.js';

/** Named factual kind codes live in their governing settings' own lookup. */
const ListedKinds = Schema.Array(
	Schema.Struct({
		code: Schema.String.check(Schema.isMinLength(1)),
		name: Schema.optionalKey(Schema.String)
	})
);
const kindsOf = (
	value: unknown
): readonly {
	readonly code: string;
	readonly name: string;
}[] => {
	const decoded = Schema.decodeUnknownOption(ListedKinds)(value);
	return Option.isNone(decoded)
		? []
		: decoded.value.map(({ code, name }) => ({ code, name: name ?? code }));
};

/**
 * A stored kind code as the name the law's typed catalogue lists it under (`case_kinds`), across these jurisdictions'
 * laws in force today, live; a code no law names reads as words. Call during component initialisation.
 */
type ListedKindCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function listedKindNames(
	ctx: Pick<ListedKindCtx, 'query' | 'clock'>,
	rule: 'case_kinds',
	codes: () => readonly string[]
) {
	const laws = pageLaws(ctx, codes);
	const clock = ctx.clock('day');
	const names = $derived(
		new Map(
			laws.codes.flatMap((code) => {
				const lookup = laws.on(code, clock.today)?.settings.lookup;
				return kindsOf(isJsonObject(lookup) ? lookup[rule] : undefined).map(
					(kind) => [kind.code, kind.name] as const
				);
			})
		)
	);
	return (code: string): string => names.get(code) ?? enum_text(code);
}
