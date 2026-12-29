import { numberOf, type Json, type JsonObject } from '../../../../service/foundation/+service.js';
import { at, text, type TaxPerson } from './tax_schema.js';
import { boxTotal } from './tax_return.js';

const EMPLOYMENT_BOXES = ['B1a', 'B1b', 'B1c', 'B1d', 'B1e', 'B3', 'B4', 'B2', 'B6'] as const;

/** What a person was paid that their tax counts: every box of section B. */
export const grossOf = (person: TaxPerson): number =>
	EMPLOYMENT_BOXES.reduce((all, box) => all + boxTotal(person.items, box), 0);
/** What was taken from pay in a box of sections D and E. */
export const takenOf = (person: TaxPerson, box: string): number => 0 - boxTotal(person.items, box);

export const digits = (value: unknown): string => text(value).replaceAll(/\D/g, '');
const scheme = (person: TaxPerson, code: string): Json | undefined =>
	at(person.employment, 'statutory_parameters', 'statutory', code);
export const registration = (person: TaxPerson, code: string): string =>
	text(at(scheme(person, code), 'registration_number'));
export const marital = (person: TaxPerson) => at(person.employment, 'payroll', 'marital_status');
export const isCitizen = (person: TaxPerson) =>
	at(person.employment, 'terms', 'residency_status') === 'CITIZEN';
/** A Malaysian's identity card, digits only: a twelve-digit number. */
export const identityCard = (person: TaxPerson): string => {
	const card = digits(person.profile.identity_number);
	return card.length === 12 ? card : '';
};
export const passport = (person: TaxPerson): string =>
	(
		text(at(person.employment, 'payroll', 'passport_number')) ||
		(identityCard(person) === '' ? text(person.profile.identity_number) : '')
	).toUpperCase();

/** The children a person claims, and the relief on them, as their tax deductions count them. */
export const children = (person: TaxPerson, reliefs: JsonObject) => {
	const claims = Object.entries(reliefs).map(([kind, relief]) => ({
		count: numberOf(at(scheme(person, 'PCB'), `children_${kind}`)) ?? 0,
		relief: numberOf(relief) ?? 0
	}));
	return {
		count: claims.reduce((all, claim) => all + claim.count, 0),
		relief: claims.reduce((all, claim) => all + claim.count * claim.relief, 0)
	};
};

export const spouse = (person: TaxPerson): JsonObject | undefined =>
	person.dependants.find((member) => member.relation === 'SPOUSE');

/** A day as LHDN writes one, `dd-mm-yyyy`. */
export const lhdnDay = (day: string | null): string =>
	day === null || day === '' ? '' : day.slice(0, 10).split('-').toReversed().join('-');
