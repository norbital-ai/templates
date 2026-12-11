import { kingdeePurchaseAccount } from './configuration.js';

export type Direction = 'sales' | 'purchasing';
/**
 * The KIS tables one direction lives in: an SO (81) ships through deliveries (`ICStockBill` 21), billed by sales
 * invoices (`ICSale`) and settled by receipts against AR (`t_RP_Contact` FRP=1); a PO (71) arrives through receipts
 * (`ICStockBill` 1), billed by purchase invoices (`ICPurchase`) and settled by payments against AP (FRP=0).
 */
export const bills = {
	sales: {
		direction: 'sales',
		name: 'sales',
		label: 'SO',
		order: 'SEOrder',
		// the column that says which order of ours this is
		correlation: 'FUUID',
		type: 81,
		party: 'FCustID',
		parties: 't_Organization',
		price: { exclusive: 'FAuxPrice', inclusive: 'FTaxPrice', rate: 'FCESS', tax: 'FTaxAmt' },
		// the account set's custom columns: a line's 包装规格备注 and 采购订单号 (the PO that supplies it), the order's 客户订单号
		notes: {
			packaging: 'FEntrySelfS0172',
			purchaseOrder: 'FEntrySelfS0173',
			customerOrder: 'FHeadSelfS0192'
		},
		movement: 21,
		invoice: 'ICSale',
		// the VAT invoice (专用发票) and the ordinary one (普通发票), whose lines carry no amount with tax: theirs is the total
		invoiceTypes: ['80', '86'],
		ordinaryInvoice: 86,
		invoiceGross: 'line.FAllAmount',
		dueOn: 'CONVERT(varchar(10),head.FSettleDate,23)',
		// the order's settlement method, copied onto its invoices: their terms run from delivery
		invoiceTerms: true,
		settlement: { rp: 1, type: 3, source: 5 },
		ids: { delivery: 'delivery', invoice: 'invoice', settlement: 'receipt' }
	},
	purchasing: {
		direction: 'purchasing',
		name: 'purchase',
		label: 'PO',
		order: 'POOrder',
		correlation: 'FTplOrderID',
		type: 71,
		party: 'FSupplyID',
		parties: 't_Supplier',
		// FTaxRate is a PO line's discount; its VAT rate is FCess
		price: { exclusive: 'FPrice', inclusive: 'FAuxTaxPrice', rate: 'FCess', tax: 'FTaxAmount' },
		notes: { packaging: 'FEntrySelfP0263', purchaseOrder: null, customerOrder: null },
		movement: 1,
		invoice: 'ICPurchase',
		invoiceTypes: ['75', '76'],
		ordinaryInvoice: 76,
		// KIS leaves a purchase invoice's FAllAmount at 0
		invoiceGross: 'line.FAmount+line.FTaxAmount',
		// a purchase invoice is due when its payable is
		dueOn:
			'(SELECT CONVERT(varchar(10),MAX(due.FRPDate),23) FROM dbo.t_RP_Contact due WHERE due.FRP=0 AND due.FType=4 AND due.FInvoiceID=head.FInterID)',
		invoiceTerms: false,
		settlement: { rp: 0, type: 4, source: 6 },
		ids: { delivery: 'receipt', invoice: 'purchase_invoice', settlement: 'payment' }
	}
} as const;
export type Bill = (typeof bills)[Direction];
/** The directions a ledger syncs: its POs too once its purchase documents are verified. */
export const directionsOf = (configuration: unknown): readonly Direction[] =>
	kingdeePurchaseAccount(configuration) === null ? ['sales'] : ['sales', 'purchasing'];
