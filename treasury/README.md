# Treasury

![Treasury application](docs/screenshots/application.webp)

Treasury runs trade financing and currency hedging for businesses that pay suppliers through several banks. Purchasing, Finance and Treasury work from one book:

- **Purchasing** raises purchase orders and prepares financing requests.
- **Finance** plans payments and records supplier invoices.
- **Treasury** puts each payment on a bank facility, checks the bank's advices, watches the hedges and closes the month.

The workspace reads bank advices, purchase orders and hedge documents, checks their arithmetic, and lists every morning what needs someone.

## Expected Business Impact

- **Less typing and matching:** Documents are read into records and shown beside the original. Purchase orders also import from CSV or XLSX.
- **Cheaper borrowing:** Every facility is ranked by its full yearly cost: interest, fees, sub-limits, supplier acceptance and tenor. Choose one and the payment is planned there.
- **No missed due dates or wrong debits:** Maturities, expiring letters of credit, high usage, invoice differences and unread documents appear in one Attention list.
- **Closed months stay closed:** Locking a month freezes every open position, its interest and its exchange rate.
- **Each team sees its part:** Buyers never see bank terms or other buyers' orders, and a bank advice changes a line only after Treasury approves it.

## Roles & Access

| Role           | Can do                                                                                                                                             | Cannot do                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Treasury**   | Manage banks, facilities, financing lines, bank advices, exchange rates and hedges; lock and unlock months; maintain purchase orders and invoices. | Skip approval of a bank advice, or type over a closed month's figures.                                                                                   |
| **Finance**    | See every page; plan and cancel earmarks; maintain business partners, purchase orders and invoices.                                                | Choose the bank, change a line once Treasury has allocated it, change limits or fees, manage hedges, or lock a month.                                    |
| **Purchasing** | Raise and import their own purchase orders, attach documents, and prepare financing requests.                                                      | See other buyers' orders or financing requests, see the Treasury, Hedging and Configuration apps, or change an order once its first invoice is recorded. |
| **View**       | See every page and download a financing request's PDF pack.                                                                                        | Change anything.                                                                                                                                         |

## Apps & Functionality

### Treasury

| Page          | What you do there                                                                                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**  | See limits, used, available and earmarked amounts in USD on any day, usage by bank, what falls due, and the cost of funds over time. The **Attention** tab lists every record that needs someone, with a button to read a document again or earmark an order. |
| **Financing** | Follow each financing line from earmark to settlement. A line shows its interest, charges, warnings and room, and its **Allocate** sheet ranks the facilities. **Bank advices** shows each PDF beside the figures read from it.                               |
| **Costs**     | Price an invoice across every facility, compare banks, and see rates by month. Choosing a bank allocates an earmark or creates one.                                                                                                                           |
| **Month-end** | See every line owed at a month-end at that day's exchange rate, lock or unlock the month, and export it to Excel or CSV.                                                                                                                                      |

### Hedging

| Page           | What you do there                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**   | See what the hedges are worth today, which fixings need a rate, what is due in the next 14 days, and which deals to watch.                                                          |
| **Hedge book** | Keep deals in 11 structures, with their documents and fixings. Compare a banker's proposals side by side. Each deal shows **Today**, **Results**, **Scenarios** and **How likely**. |

### Purchasing

| Page                   | What you do there                                                                                                                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Purchase orders**    | Start an order from its PDF, by hand or by import. Payments go out on Fridays, or on Tuesdays when urgent. Each order shows its invoices with any difference in total, currency, price, quantity or financing. |
| **Financing requests** | Ask for a T/T or an LC. The workspace fills the form from the attached documents, marks it **To check** when they disagree, and builds a PDF pack to sign.                                                     |

### Configuration

| Page                  | What you do there                                                                 |
| --------------------- | --------------------------------------------------------------------------------- |
| **Banks**             | Keep contacts, cut-off times, products, watch points and letters of offer.        |
| **Facilities**        | Set limits, pricing, interest rules, tenors, sub-limits and fee rules.            |
| **Business partners** | Keep suppliers and customers with their other names, and which banks accept them. |
| **Exchange rates**    | See the official daily rates, read them now, or enter one.                        |

## Automations & Connections

- **Reading documents:** Bank advices, purchase orders, financing attachments, hedge documents and banker proposals are read when uploaded. For orders and requests, reading fills only empty fields. Bank account numbers are never kept.
- **Bank advices:** An advice that matches one open line is submitted with its charges for Treasury's approval. Any other waits for a person.
- **Morning notice:** At 08:00 Treasury is told how many records need attention.
- **Official exchange rates:** With a Monetary Authority of Singapore API key, rates arrive every eight hours and fill any weekday missing from the last 16 days. Connect it in **Settings → Connections → Integrations**.
- **Import and export:** Purchase orders move in and out as CSV or XLSX; month-ends export in both.

## Scope & Boundaries

The workspace does not:

- **Instruct a bank.** It tracks requests, approvals and advices. It sends no payments and opens no letters of credit.
- **Replace your accounting system.** Month-ends export for posting. Journals, tax and payment runs stay there.
- **Quote or value.** Cost rankings, hedge values and odds are for planning. The bank's signed documents are the authority.

It comes set up for Singapore time, USD totals, and English and Simplified Chinese.

## Documentation

- [Technical documentation](docs/README.md): set up, run and test the template.
- [Architecture](docs/architecture.md): records, approvals, month-end, hedging, access and where the code is.
- [Domain reference](docs/reference.md): terms, products and the rules behind every figure.
