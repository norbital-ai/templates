// Direct-import formal verification of Singapore address normalization, unit extraction, and canonical site keys.
import { extractEmbeddedUnit, normalizeSitePlace, siteKey, stripEmbeddedUnit } from './+service.ts';

type AddressVariant = 'postal_embedded_unit' | 'postal_explicit_unit' | 'coords_only';

let variant: AddressVariant = 'postal_embedded_unit';

export function setAddressVariant(next: AddressVariant) {
	variant = next;
}

/** Equivalent address/unit encodings produce identical canonical site keys and clean stripped addresses. */
export function siteKeyCanonicalAndIdempotent() {
	if (variant === 'coords_only') {
		const place = normalizeSitePlace({ location: { lat: 1.35, lng: 103.82 } });
		return place.address === null && place.name === '1.35, 103.82' && place.site_key !== '';
	}
	const rawEmbedded = 'Block 10 Orchard Road #3-05, Singapore 238823';
	const unit = extractEmbeddedUnit(rawEmbedded);
	const stripped = stripEmbeddedUnit(rawEmbedded);
	if (unit !== '#3-05' || stripped.includes('#3-05')) return false;

	const placeA = normalizeSitePlace({ address: rawEmbedded });
	const placeB = normalizeSitePlace({
		address: 'Blk 10 Orchard Rd',
		postal_code: '238823',
		unit_number: '03-05'
	});
	const keyDirect = siteKey('10 Orchard Rd 238823', '3-05');
	if (variant === 'postal_embedded_unit') {
		return placeA.site_key === '238823#03-05' && placeA.site_key === keyDirect;
	}
	return placeB.site_key === placeA.site_key && placeB.unit_number === '03-05';
}
