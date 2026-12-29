import type { JsonObject } from '../../../../service/foundation/+service.js';
import {
	children,
	digits,
	grossOf,
	identityCard,
	isCitizen,
	lhdnDay,
	marital,
	passport,
	registration,
	spouse,
	takenOf
} from './lhdn.js';
import { at, text, type TaxPerson } from './tax_schema.js';
import { boxTotal, cents } from './tax_return.js';

/** 1 single; 2 married to someone who does not work; 3 married to someone who does, or on one's own with children or before. */
const categoryOf = (person: TaxPerson, childCount: number): string => {
	const status = marital(person);
	if (status === 'MARRIED') return spouse(person)?.has_income === false ? '2' : '3';
	if (status === 'DIVORCED' || status === 'WIDOWED' || status === 'SEPARATED') return '3';
	return childCount > 0 ? '3' : '1';
};

/** 1 management; 2 permanent; 3 contract; 4 part-time; 5 intern; 6 other. */
const statusOf = (person: TaxPerson): string => {
	const { employment } = person;
	const engagement = employment.engagement;
	if (
		engagement === 'INTERN' ||
		at(employment, 'statutory_parameters', 'industrial_training_student') === true
	)
		return '5';
	if (/\bdirector\b/i.test(text(at(employment, 'terms', 'job_title')))) return '1';
	if (engagement === 'PART_TIME') return '4';
	if (engagement === 'CONTRACTOR' || text(at(employment, 'signed_contract_period', 'to')) !== '')
		return '3';
	return engagement === 'EMPLOYEE' ? '2' : '6';
};

/** The day the job ends: the last day of a leaver, a contract's end, a foreigner's permit, or the retirement age. */
export const endsOn = (person: TaxPerson, retirementAge: number): string => {
	const contract = text(at(person.employment, 'signed_contract_period', 'to'));
	const permit = isCitizen(person)
		? ''
		: text(at(person.employment, 'terms', 'work_authorisation_expires_on'));
	const born = text(person.profile.date_of_birth);
	return (
		person.left ||
		contract ||
		permit ||
		(born === '' ? '' : `${Number(born.slice(0, 4)) + retirementAge}${born.slice(4, 10)}`)
	);
};

/** One person's line of LHDN's C.P.8D upload: 22 fields, ringgit cut to the whole where LHDN asks for whole. */
export const cp8dLine = (
	person: TaxPerson,
	law: { readonly retirement_age: number; readonly child_reliefs: JsonObject }
): string => {
	const child = children(person, law.child_reliefs);
	const whole = (value: number) =>
		Math.trunc(cents(value)) === 0 ? '' : `${Math.trunc(cents(value))}`;
	const exact = (value: number) => (cents(value) === 0 ? '' : cents(value).toFixed(2));
	return [
		person.name.slice(0, 60),
		digits(registration(person, 'PCB')).slice(0, 11),
		(identityCard(person) || passport(person).replaceAll(/[^A-Z0-9]/g, '') || '000000000000').slice(
			0,
			12
		),
		categoryOf(person, child.count),
		statusOf(person),
		lhdnDay(endsOn(person, law.retirement_age)),
		at(person.employment, 'terms', 'employer_bears_income_tax') === true ? '1' : '2',
		whole(child.count),
		whole(child.relief),
		whole(
			grossOf(person) -
				boxTotal(person.items, 'B3') -
				boxTotal(person.items, 'B4') -
				boxTotal(person.items, 'B1e')
		),
		whole(boxTotal(person.items, 'B3')),
		whole(boxTotal(person.items, 'B4')),
		whole(boxTotal(person.items, 'B1e')),
		whole(boxTotal(person.items, 'F')),
		whole(boxTotal(person.items, 'D5a')),
		exact(boxTotal(person.items, 'D5b')),
		whole(takenOf(person, 'E1')),
		exact(takenOf(person, 'D3')),
		exact(takenOf(person, 'D1')),
		exact(takenOf(person, 'D2')),
		whole(boxTotal(person.items, 'medical_insurance')),
		whole(takenOf(person, 'E2'))
	]
		.map((field) => field.replaceAll(/[|\r\n]/g, ' '))
		.join('|');
};

/** The file's name, from the employer's number. */
export const cp8dName = (employer: string, year: string): string =>
	`P${digits(employer)}_${year}.txt`;
