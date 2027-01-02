# Print layouts

Orders print three documents: a sales order prints its **quotation** or its **sales contract**, as the person chooses; a
purchase order prints its **purchase contract**. Each has one layout per language,
and the order's trade chooses between them: a domestic order prints in Chinese and a foreign one in English, whatever its
currency.

In **Config → Documents**, choose **Revise** (or **Add**) beside a document and language. The
revision opens as a draft with the current layout's title, body, fields and artwork; upload a UTF-8 HTML
document in **Print layout HTML**, then set the status to **Published** and save. Its version number is the
next for that document and language. Publishing it changes the layout that every order of that document and
language prints, synced or not; the signed copy filed on the order is the record of what was signed. Fresh
workspaces start with all three documents in English and Chinese.

Use inline print CSS and embed fonts and fixed decorative images as data URIs. Use
`{{letterhead}}` and `{{stamp}}` inside quoted image sources for the tenant's separately
uploaded PNG files. The stamp is the seller's: a sales order's quotation and contract may carry it, a purchase
contract never does. Hide missing artwork with CSS, for example `img[src=""] { display: none; }`. The HTML limit is 3 MiB and
the limit per PNG is 512 KiB. The renderer loads neither remote URLs nor local files.

Regular text and commercial table layouts use the standard renderer. The Orders table's actions menu
has **Generate contracts**, and on sales orders **Generate quotations**, for one selected order or several: one opens as a
preview, several as a list with **Preview** for each and **Download ZIP** for all.
Order preview and download share one PDF generated from the saved order. The browser holds the PDF for the
life of the dialog. Fuselage creates no file record, and the converter creates no queued job or retained
result. Uploaded layouts, artwork and signed returns remain separately managed records.
Sales documents whose layout has a stamp are stamped, in the preview and in the zip; turn off **Include company stamp**
for a clean copy.

Orders carry no personal signature image. Use the company stamp for the seller's artwork, and file
customer-signed or chopped copies on the confirmed order. The `{{signature}}` placeholder renders
empty in older layouts.

Document branding, company stamps, signing requirements and legal terms come from the
organization's configured layout and approval process. The renderer uses the selected saved values;
it does not supply a tenant's artwork or impose a separate signing workflow.

## Fields

| Where                      | Fields                                                                                                                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document header            | `title`, `reference`, `order_title`, `party`, `party_code`, `party_address`, `party_phone`, `ordered_on`, `currency`, `currency_symbol`, `valid_until`, `owner`, `logistics_handler`                                                                                       |
| Document amounts and terms | `payment_terms`, `payment_timing`, `payment_method`, `payment_time`, `customer_po_no`, `delivery_address`, `delivery_date`, `shipping_terms`, `packaging`, `contract_remarks`, `buyer_contact`, `buyer_mobile`, `buyer_email`, `terms`, `agreement`, `net`, `tax`, `total` |
| Images                     | `letterhead`, `stamp`, `signature`                                                                                                                                                                                                                                         |
| Inside the line block      | `line_number`, `product`, `product_code`, `product_spec`, `brand`, `brand_en`, `producing_area`, `unit`, `quantity`, `unit_price`, `discount`, `tax_rate`, `net`, `tax`, `total`                                                                                           |

`valid_until` is the order date plus the months set in **Config → Reminders**
(**Quotations and contracts stay valid for**, 3 to start with): calendar months, never past the end of the month reached, so
30 November plus 3 months is 28 February. No order stores or asks for it.

`payment_terms` prints the settlement method's name. `payment_timing` prints `before_delivery` when that name asks for all
the money before the goods (款到发货, a deposit with 余款发货前付清, T/T before shipment), and `after_delivery` for
everything else, names it does not recognize included (`paymentTiming` in `src/service/period/+service.ts`, used by `src/service/order_document/+service.ts`). It is for switching clauses, not for
reading. `payment_method` prints how the order is paid, such as wire transfer, and `payment_time` its payment date; each is
empty where the order has none. `shipping_terms` prints the Incoterm code (CIF). `customer_po_no` is the other side's own number for the order:
the buyer's (需方合同号) on a sale, the supplier's (供方订单号) on a purchase. `product_code` is the SKU's own code.
`buyer_contact`, `buyer_mobile` and `buyer_email` are the name, phone and email of the order's contact, who is the
supplier's on a purchase. `delivery_date` prints the order's delivery date; an order that ships in several batches prints
each date with its quantity, such as `2026-12-04 (1,990 MT), 2026-12-11 (5 MT)`. A clause that one deal needs is written in
the order's **Contract remarks**; one that every deal needs is written in the layout.

Write fields with double braces. Use one `{{#lines}}` … `{{/lines}}` block for line items. Lines print in the order they were entered.
Values are escaped as text. Write CSS and markup in the layout itself. The `terms` field holds
the additional wording from the published body. The `agreement` field holds the complete
saved agreement text, including lines and totals. Use `terms` when the layout already
prints the order lines and amounts.

A layout can switch whole clauses on a value with an attribute selector, for example
`<div data-terms="{{payment_timing}}">` with `[data-terms="after_delivery"] .advance { display: none; }`. Use
`white-space: pre-line` in the layout to print the saved line breaks. A layout that names a field not listed here is
refused when it prints.

Templates may use `quantity_tonnes`, `total_cny_words`, `total_grouped`, `net_grouped` and
`tax_grouped` on the header. In the line block, use `quantity_tonnes`, `gross_unit_price`,
`gross_unit_price_per_tonne` and the grouped amounts. The tonnage total adds the displayed
line quantities, and stays blank if any item uses an unsupported unit. Gross unit price is
before discount. Use the retained totals for the net, tax and gross amounts. Fields from
the header, such as `reference`, are also available inside the line block.

Quotations can print a kilogram line in tonnes: `quantity_display` (the quantity in tonnes,
without trailing zeros), `unit_display` (吨, or MT in English) and `unit_price_display` (the
price per tonne to two places); other units print as saved. `tax_rate_display` has two
decimals (13.00). Put `currency_symbol` before an amount for ¥ or $.

Export layouts can print `quantity_grouped`, `unit_export` and `unit_price_grouped` inside
the line block. The unit label follows the export sheet’s KGS and MT conventions. Unit prices
preserve the saved precision up to four places and print at least two. Header `quantity_grouped`
stays blank when the line units differ. `total_grouped` uses the retained amount in both scopes.

Values print verbatim, so an empty value leaves its element empty. Hide a row whose value is
empty with `[data-v=""] { display: none; }` on an element carrying `data-v="{{field}}"`.

The PDF renderer is Chromium with scripts and network blocked. It has Noto Sans CJK SC
(regular and bold); name it after any web font the layout expects. For a layout check, render the same saved commercial values with the configured typefaces,
artwork and print CSS. Compare page count, extracted text and raster output at 144 DPI.

Next: [Inner mechanisms diagrams](0009-inner-mechanisms-diagrams.md)
