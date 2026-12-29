// Direct-import formal verification of Treasury product catalogue invariants (`./+service.ts`).
import { CONVERTIBLE, PRODUCT_CODES, PRODUCTS, type Product } from './+service.ts';

type SampleProd = 'lc' | 'if' | 'fx' | 'cash' | 'bg';

let selected: SampleProd = 'lc';

export function pickProduct(next: SampleProd) {
	selected = next;
}

/** Product metadata is total, FX/cash never consume facility limits, and conversions target trade loans. */
export function productCatalogueSound() {
	if (!PRODUCT_CODES.includes(selected)) return false;
	const meta = PRODUCTS[selected];
	if ((selected === 'fx' || selected === 'cash') && meta.uses_limit) return false;
	if (selected !== 'fx' && selected !== 'cash' && !meta.uses_limit) return false;
	const targets: readonly Product[] = CONVERTIBLE[selected] ?? [];
	return targets.every((t) => PRODUCTS[t].trade && PRODUCTS[t].uses_limit);
}
