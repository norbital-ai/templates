import type { PageContext } from '@norbital-ai/fuselage/page';
import { lawsOf, type Law } from '../../service/law_fold/+service.js';
import { jsonObject } from '../../service/foundation/+service.js';

/**
 * The laws of these jurisdictions, live: `on(code, day)` is the law in force on a day. A law is megabytes: a screen
 * names the ones it shows. Call during component initialisation.
 */
type LawPageCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function pageLaws(ctx: Pick<LawPageCtx, 'query'>, codes: () => readonly string[]) {
	const jurisdiction = $derived(
		ctx.query.jurisdiction({ name: 'default', where: { code: { in: [...codes()] } }, limit: 1000 })
	);
	const changes = $derived(
		ctx.query.jurisdiction_change({
			name: 'default',
			where: { jurisdiction_code: { in: [...codes()] } },
			limit: 10000
		})
	);
	const laws = $derived(
		lawsOf({
			jurisdiction: (jurisdiction.current?.rows ?? []).map(jsonObject),
			jurisdiction_change: (changes.current?.rows ?? []).map(jsonObject)
		})
	);
	return {
		get loading() {
			return jurisdiction.loading || changes.loading;
		},
		/** The codes of the jurisdictions read. */
		get codes(): readonly string[] {
			return (jurisdiction.current?.rows ?? []).map((row) => row.code);
		},
		on: (code: unknown, day: string): Law | undefined => laws(code, day)
	};
}
