/**
 * How a list shows a stored money total: to the smallest unit its currency has (two decimals for most, none for
 * yen or rupiah). A payslip keeps every decimal its lines made; a list does not show them.
 */
export const moneyKind = (currency: string | null | undefined) => {
	if (currency == null) return { kind: 'decimal', scale: 2 } as const;
	// fuselage-check:allow intl-per-call -- once per list: its places follow its currency
	const written = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions();
	return { kind: 'decimal', scale: written.maximumFractionDigits ?? 2 } as const;
};
