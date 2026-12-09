-- 0006_schema.sql: 73 step(s), from 3fa505a054bda8c6361abf964d472e11bb1888f324a612167c4da7c45d83ca5e to 022e68e910c5274ba2cf1cd5468748db3698a181fc5215372a480ab15b3467e2.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: rename: readers of the old name break; the data stays.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:approval_request.approval_request__ux__2e4b03bd (additive)
-- operational risk: access-exclusive-lock
drop index if exists "approval_request__ux__2e4b03bd";

-- step drop:trigger:requestor.store_row_rules (additive)
drop trigger if exists store_row_rules on "requestor";

-- step drop:index:requestor.requestor__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "requestor__gin__242392e1";

-- step drop:index:requestor.requestor__ix__084de4b0 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "requestor__ix__084de4b0";

-- step replace:trigger:bank_document.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "bank_document";

-- step replace:trigger:bank_document.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "bank_document";

-- step drop:fk:requestor.requestor__fk__5c80de5d (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop constraint if exists "requestor__fk__5c80de5d";

-- step drop:constraint:approval_request.approval_request__ck__74b8639f (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" drop constraint if exists "approval_request__ck__74b8639f";

-- step drop:constraint:drawdown.drawdown__ck__6ed3a672 (additive)
-- operational risk: access-exclusive-lock
alter table "drawdown" drop constraint if exists "drawdown__ck__6ed3a672";

-- step drop:constraint:fx_document.fx_document__ck__7aa933d1 (additive)
-- operational risk: access-exclusive-lock
alter table "fx_document" drop constraint if exists "fx_document__ck__7aa933d1";

-- step drop:constraint:invoice.invoice__ck__6ed3a672 (additive)
-- operational risk: access-exclusive-lock
alter table "invoice" drop constraint if exists "invoice__ck__6ed3a672";

-- step drop:constraint:sys_conversation.sys_conversation__ck__56b593d1 (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" drop constraint if exists "sys_conversation__ck__56b593d1";

-- step drop:notNull:requestor.user_id (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" alter column "user_id" drop not null;

-- step drop:notNull:sys_conversation.read (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" alter column "read" drop not null;

-- step drop:notNull:requestor.approval_request_id (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" alter column "approval_request_id" drop not null;

-- step drop:default:sys_conversation.read (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" alter column "read" drop default;

-- step replace:default:po_document.kind (additive)
-- operational risk: access-exclusive-lock
alter table "po_document" alter column "kind" drop default;

-- step drop:column:requestor.user_id (destructive)
-- accept: drop:column:requestor.user_id
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "user_id" cascade;

-- step drop:column:requestor.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "fus_record_label" cascade;

-- step drop:column:requestor.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists fus_search cascade;

-- step drop:column:sys_conversation.read (destructive)
-- accept: drop:column:sys_conversation.read
-- operational risk: access-exclusive-lock
alter table "sys_conversation" drop column if exists "read" cascade;

-- step drop:column:requestor.approval_request_id (destructive)
-- accept: drop:column:requestor.approval_request_id
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "approval_request_id" cascade;

-- step drop:table:requestor (destructive)
-- accept: drop:table:requestor
-- operational risk: access-exclusive-lock
drop table if exists "requestor" cascade;

-- step drop:function:fus_record_label_requestor_94fd6520 (additive)
drop function if exists "fus_record_label_requestor_94fd6520"(text) cascade;

-- step rename:approval_request.collection_name->model (rename)
-- operational risk: access-exclusive-lock
alter table "approval_request" rename column "collection_name" to "model";

-- step rename:approval_request.record_id->record (rename)
-- operational risk: access-exclusive-lock
alter table "approval_request" rename column "record_id" to "record";

-- step replace:history:schema:approval_request (additive)
select fus_history_register('approval_request','{"fields":{"action":{"kind":"enum","values":["create","update","delete"]},"approver_teams":{"kind":"json","shape":{"kind":"text","many":true}},"approver_users":{"kind":"json","shape":{"kind":"text","many":true}},"closed_at":{"kind":"instant","optional":true},"closed_by":{"kind":"text","optional":true},"created_at":{"kind":"instant"},"model":{"kind":"text","was":"collection_name"},"record":{"kind":"text","was":"record_id"},"requester":{"kind":"text"},"revision":{"default":1,"kind":"int"},"status":{"kind":"enum","values":["Pending","ChangesRequested","Approved","Rejected","Superseded","Withdrawn"]},"step":{"kind":"int"},"step_names":{"kind":"json","shape":{"kind":"text","many":true}},"steps":{"kind":"int"},"superseder_teams":{"kind":"json","shape":{"kind":"text","many":true}}},"key":"uuid","search":{"text":["model"]},"unique":[{"fields":["model","record"],"name":"one_pending_request","where":{"status":{"eq":"Pending"}}}]}'::jsonb);

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.title"}'::jsonb);

-- step replace:history:schema:drawdown (additive)
select fus_history_register('drawdown','{"audit":true,"check":{"amount_not_negative":{"amount":{"gte":0}},"due_after_start":{"or":[{"start_date":{"is_null":true}},{"due_date":{"is_null":true}},{"due_date":{"gt":{"field":"start_date"}}}]},"rate_metadata":{"or":[{"and":[{"interest_rate_pct":{"is_null":true}},{"rate_source":{"is_null":true}}]},{"and":[{"interest_rate_pct":{"is_null":false}},{"rate_source":{"is_null":false}}]}]},"settlement_fields":{"or":[{"and":[{"status":{"eq":"settled"}},{"settlement_date":{"is_null":false}},{"settled_by":{"is_null":false}}]},{"and":[{"status":{"ne":"settled"}},{"settlement_date":{"is_null":true}},{"settled_by":{"is_null":true}},{"settled_interest":{"is_null":true}}]}]}},"computed":{"amount_usd":{"expr":{"round":[{"times":[{"field":"amount"},{"field":"fx_rate_to_usd"}]},2]},"kind":"decimal","scale":2}},"fields":{"amount":{"currency":"currency","kind":"money","scale":2},"application_date":{"kind":"date","optional":true},"bank_reference":{"kind":"text","optional":true},"bill_number":{"kind":"text","optional":true},"charge_rate_pct":{"kind":"decimal","optional":true,"scale":6},"converted_from":{"inverse":"converted_into","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"currency":{"default":"USD","kind":"currency"},"day_count_basis":{"default":"actual_360","kind":"enum","values":["actual_360","actual_365"]},"discrepancy_note":{"kind":"text","optional":true},"due_date":{"kind":"date","optional":true},"earliest_invoice_date":{"kind":"date","optional":true},"expected_draw_date":{"kind":"date","optional":true},"facility":{"inverse":"drawdowns","kind":"ref","on_delete":"restrict","optional":true,"to":"facility"},"fx_rate_to_usd":{"default":1,"kind":"decimal","scale":12},"interest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"invoiced_amount":{"kind":"sum","of":"invoices.amount"},"is_archived":{"default":false,"kind":"bool"},"lc_expiry_date":{"kind":"date","optional":true},"lc_number":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"product":{"default":"if","kind":"enum","values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"purpose":{"kind":"text","optional":true},"rate_source":{"kind":"enum","optional":true,"values":["manual","bank_advice"]},"released_date":{"kind":"date","optional":true},"settled_by":{"kind":"enum","optional":true,"values":["repaid","cash","converted"]},"settled_interest":{"currency":"currency","kind":"money","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"start_date":{"kind":"date","optional":true},"status":{"default":"active","kind":"enum","values":["earmarked","applied","active","settled","cancelled","unclear"]},"supplier":{"inverse":"drawdowns","kind":"ref","on_delete":"restrict","optional":true,"to":"business_partner"},"terms_days":{"kind":"int","min":0,"optional":true}},"indexes":[{"on":["status","due_date"]}],"locks":{"sealed_line":{"except":["is_archived","discrepancy_note","notes"],"where":{"status":{"in":["settled","cancelled"]}}}},"record_label":"(record.bank_reference != null ? record.bank_reference : string(record.product)) + '' · '' + record.currency + '' '' + string(record.amount)","search":{"text":["bank_reference","lc_number","bill_number"]}}'::jsonb);

-- step replace:history:schema:bank_document (additive)
select fus_history_register('bank_document','{"audit":true,"check":{"applied_evidence":{"or":[{"read_status":{"ne":"applied"}},{"and":[{"drawdown":{"is_null":false}},{"extracted":{"is_null":false}},{"doc_type":{"ne":"other"}}]}]}},"fields":{"advice_date":{"kind":"date","optional":true},"advice_reference":{"kind":"text","optional":true},"bank":{"inverse":"documents","kind":"ref","on_delete":"set_null","optional":true,"to":"bank"},"doc_type":{"default":"other","kind":"enum","values":["drawdown_advice","settlement_advice","other"]},"drawdown":{"inverse":"documents","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"extracted":{"kind":"json","optional":true,"shape":{"fields":{"bank_reference":{"kind":"text","optional":true},"bill_number":{"kind":"text","optional":true},"charges":{"fields":{"amount_usd":{"kind":"decimal","scale":2},"charge_type":{"kind":"enum","values":["commission","cable","swift","cost_of_funds_transfer","processing","tr_extension","penalty","other"]},"description":{"kind":"text","optional":true}},"kind":"object","many":true,"optional":true},"currency":{"kind":"currency","optional":true},"due_date":{"kind":"date","optional":true},"interest_amount":{"kind":"decimal","optional":true,"scale":2},"interest_days":{"kind":"int","optional":true},"interest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"lc_number":{"kind":"text","optional":true},"principal":{"kind":"decimal","optional":true,"scale":2},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"start_date":{"kind":"date","optional":true},"supplier_name":{"kind":"text","optional":true},"total_debited":{"kind":"decimal","optional":true,"scale":2},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}},"file":{"accept":["application/pdf"],"kind":"file","max":"10MiB"},"printed":{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","applied","failed"]}},"locks":{"submitted_advice":{"where":{"read_status":{"eq":"applied"}}}},"record_label":"record.advice_reference != null ? record.advice_reference : ''Advice''"}'::jsonb);

-- step replace:history:schema:drawdown_charge (additive)
select fus_history_register('drawdown_charge','{"audit":true,"computed":{"amount_usd":{"expr":{"round":[{"times":[{"field":"amount"},{"field":"fx_rate_to_usd"}]},2]},"kind":"decimal","scale":2}},"fields":{"amount":{"currency":"currency","kind":"money","scale":2},"charge_type":{"default":"commission","kind":"enum","values":["commission","cable","swift","cost_of_funds_transfer","processing","tr_extension","penalty","other"]},"currency":{"default":"USD","kind":"currency"},"description":{"kind":"text","optional":true},"drawdown":{"inverse":"charges","kind":"ref","on_delete":"cascade","to":"drawdown"},"fx_rate_to_usd":{"default":1,"kind":"decimal","min":0,"scale":12},"stage":{"default":"drawdown","kind":"enum","values":["drawdown","settlement"]}},"record_label":"record.charge_type"}'::jsonb);

-- step replace:history:schema:facility (additive)
select fus_history_register('facility','{"audit":true,"fields":{"bank":{"inverse":"facilities","kind":"ref","to":"bank"},"currency":{"default":"USD","kind":"currency"},"day_count_basis":{"default":"actual_360","kind":"enum","values":["actual_360","actual_365"]},"early_settlement_penalty":{"kind":"text","optional":true},"expiry_date":{"kind":"date","optional":true},"interest_rounding":{"default":"nearest_cent","kind":"enum","values":["nearest_cent","down_to_cent"]},"limit":{"currency":"currency","default":0,"kind":"money","scale":2},"margin_pct":{"kind":"decimal","optional":true,"scale":6},"max_tenor_days":{"kind":"int","min":0,"optional":true},"name":{"kind":"text"},"pricing_basis":{"kind":"text","optional":true},"review_date":{"kind":"date","optional":true},"security":{"kind":"text","optional":true},"status":{"default":"active","kind":"enum","values":["active","expired"]},"tenor_start_rule":{"kind":"enum","optional":true,"values":["invoice_date","disbursement_date","bill_of_lading_date"]}},"record_label":"record.name","unique":[{"fields":["bank","name"],"name":"facility_name_per_bank"}]}'::jsonb);

-- step replace:history:schema:facility_fee (additive)
select fus_history_register('facility_fee','{"audit":true,"check":{"method_fields":{"or":[{"and":[{"method":{"eq":"percent"}},{"rate_pct":{"is_null":false}},{"amount":{"is_null":true}}]},{"and":[{"method":{"eq":"flat"}},{"amount":{"is_null":false}},{"rate_pct":{"is_null":true}},{"minimum_amount":{"is_null":true}}]}]}},"fields":{"amount":{"currency":"currency","kind":"money","optional":true,"scale":2},"currency":{"default":"USD","kind":"currency"},"facility":{"inverse":"fees","kind":"ref","on_delete":"cascade","to":"facility"},"fee_type":{"default":"commission","kind":"enum","values":["commission","cable","swift","cost_of_funds_transfer","processing","tr_extension","penalty","other"]},"include_in_estimates":{"default":true,"kind":"bool"},"method":{"default":"percent","kind":"enum","values":["percent","flat"]},"minimum_amount":{"currency":"minimum_currency","kind":"money","optional":true,"scale":2},"minimum_currency":{"default":"USD","kind":"currency"},"notes":{"kind":"text","optional":true},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"rate_pct":{"kind":"decimal","optional":true,"scale":6},"stage":{"default":"drawdown","kind":"enum","values":["drawdown","settlement"]}},"record_label":"record.fee_type"}'::jsonb);

-- step replace:history:schema:fx_document (additive)
select fus_history_register('fx_document','{"audit":true,"fields":{"bank":{"inverse":"fx_documents","kind":"ref","on_delete":"set_null","optional":true,"to":"bank"},"bank_reference":{"kind":"text","max":100,"optional":true},"deal":{"inverse":"documents","kind":"ref","on_delete":"set_null","optional":true,"to":"fx_deal"},"extracted":{"kind":"json","optional":true,"shape":{"fields":{"bank_code":{"kind":"text","optional":true},"bank_reference":{"kind":"text","optional":true},"dci_deposit_amount":{"kind":"decimal","optional":true,"scale":2},"dci_deposit_currency":{"kind":"currency","optional":true},"dci_yield_pct":{"kind":"decimal","optional":true,"scale":4},"fixings":{"fields":{"condition":{"kind":"text","optional":true},"condition_level":{"kind":"decimal","optional":true,"scale":8},"condition_side":{"kind":"enum","optional":true,"values":["above","below"]},"firm":{"kind":"bool","optional":true},"fixing_date":{"kind":"date"},"fixing_rate":{"kind":"decimal","optional":true,"scale":8},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"strike":{"kind":"decimal","optional":true,"scale":8}},"kind":"object","many":true,"optional":true},"forward_reference":{"kind":"decimal","optional":true,"scale":8},"forward_reference_date":{"kind":"date","optional":true},"kind":{"kind":"enum","optional":true,"values":["term_sheet","confirmation","notice","letter","other"]},"knock_in":{"kind":"decimal","optional":true,"scale":8},"knock_out":{"kind":"decimal","optional":true,"scale":8},"knock_out_type":{"kind":"enum","optional":true,"values":["at_expiry","continuous"]},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"notional_currency":{"kind":"currency","optional":true},"other_references":{"kind":"text","many":true,"optional":true},"pair":{"kind":"text","optional":true},"side":{"kind":"enum","optional":true,"values":["sell","buy"]},"signed":{"kind":"bool","optional":true},"spot_reference":{"kind":"decimal","optional":true,"scale":8},"strike":{"kind":"decimal","optional":true,"scale":8},"structure":{"kind":"enum","optional":true,"values":["fwd","trf","dci","exko","eko","eko_eki","enh","enh_spot","pivot","acc","other"]},"structure_as_written":{"kind":"text","optional":true},"target":{"kind":"decimal","optional":true,"scale":8},"target_rule":{"kind":"enum","optional":true,"values":["prorata","full","none"]},"termination_date":{"kind":"date","optional":true},"terms":{"kind":"text","optional":true},"trade_date":{"kind":"date","optional":true},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}},"file":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"10MiB"},"kind":{"default":"other","kind":"enum","values":["term_sheet","confirmation","notice","letter","other"]},"printed":{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","filed","failed"]},"signed":{"kind":"bool","optional":true},"trade_date":{"kind":"date","optional":true}},"record_label":"record.bank_reference != null ? record.bank_reference : string(record.kind)"}'::jsonb);

-- step replace:history:schema:fx_proposal (additive)
select fus_history_register('fx_proposal','{"audit":true,"fields":{"bank":{"inverse":"fx_proposals","kind":"ref","on_delete":"set_null","optional":true,"to":"bank"},"file":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"10MiB","optional":true},"printed":{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","failed"]},"text":{"kind":"text","optional":true},"title":{"kind":"text","optional":true}},"record_label":"record.title != null ? record.title : ''Proposal''"}'::jsonb);

-- step replace:history:schema:month_end (additive)
select fus_history_register('month_end','{"audit":true,"fields":{"accrued_interest":{"currency":"USD","kind":"money","optional":true,"scale":2},"available":{"currency":"USD","kind":"money","optional":true,"scale":2},"average_tenor_days":{"kind":"decimal","optional":true,"scale":2},"bank_borrowings":{"currency":"USD","kind":"money","optional":true,"scale":2},"banker_guarantee":{"currency":"USD","kind":"money","optional":true,"scale":2},"credit_line":{"currency":"USD","kind":"money","optional":true,"scale":2},"highest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"is_locked":{"default":false,"kind":"bool"},"letters_of_credit":{"currency":"USD","kind":"money","optional":true,"scale":2},"locked_at":{"kind":"instant","optional":true},"lowest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"month":{"kind":"date"},"notes":{"kind":"text","optional":true},"simple_average_rate_pct":{"kind":"decimal","optional":true,"scale":6},"source":{"default":"portal","kind":"enum","values":["portal","excel"]},"term_bills":{"currency":"USD","kind":"money","optional":true,"scale":2},"total_utilised":{"currency":"USD","kind":"money","optional":true,"scale":2},"weighted_average_rate_pct":{"kind":"decimal","optional":true,"scale":6}},"locks":{"imported_report":{"except":["notes"],"where":{"source":{"eq":"excel"}}},"locked_month":{"except":["is_locked","notes"],"where":{"is_locked":{"eq":true}}}},"record_label":"string(record.month)","unique":[{"fields":["month"],"name":"one_report_per_month"}]}'::jsonb);

-- step replace:history:schema:month_end_line (additive)
select fus_history_register('month_end_line','{"audit":true,"fields":{"accrued_days":{"kind":"int","optional":true},"accrued_interest":{"currency":"currency","kind":"money","optional":true,"scale":2},"amount":{"currency":"currency","kind":"money","scale":2},"amount_usd":{"currency":"USD","kind":"money","optional":true,"scale":2},"bank_code":{"kind":"text"},"charges":{"currency":"USD","kind":"money","optional":true,"scale":2},"currency":{"default":"USD","kind":"currency"},"day_count_basis":{"default":"actual_360","kind":"enum","values":["actual_360","actual_365"]},"drawdown":{"inverse":"month_end_lines","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"due_date":{"kind":"date","optional":true},"fx_rate_to_usd":{"default":1,"kind":"decimal","scale":12},"interest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"interest_to_maturity":{"currency":"currency","kind":"money","optional":true,"scale":2},"month_end":{"inverse":"lines","kind":"ref","on_delete":"cascade","to":"month_end"},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"reference":{"kind":"text","optional":true},"start_date":{"kind":"date","optional":true},"supplier":{"kind":"text","optional":true},"tenor_days":{"kind":"int","optional":true}},"record_label":"record.bank_code + '' · '' + (record.reference != null ? record.reference : ''—'')"}'::jsonb);

-- step replace:history:schema:facility_form (additive)
select fus_history_register('facility_form','{"audit":true,"fields":{"amount":{"currency":"currency","kind":"money","optional":true,"scale":2},"buyer":{"kind":"text","optional":true},"currency":{"kind":"currency","optional":true},"customer_po_number":{"kind":"text","optional":true},"documents_presentation_days":{"kind":"int","min":0,"optional":true},"expected_arrival":{"kind":"text","optional":true},"facility_required":{"kind":"enum","optional":true,"values":["tt","lc"]},"freight":{"kind":"text","optional":true},"intended_period_of_sales":{"kind":"text","optional":true},"latest_shipment_date":{"kind":"date","optional":true},"lc_expiry_date":{"kind":"date","optional":true},"partial_shipment":{"default":false,"kind":"bool"},"pay_by_date":{"kind":"date","optional":true},"payment_terms":{"kind":"text","optional":true},"po_date":{"kind":"date","optional":true},"po_number":{"kind":"text","max":60,"optional":true},"product_description":{"kind":"text","optional":true},"projected_sales":{"kind":"text","optional":true},"purchase_order":{"inverse":"facility_forms","kind":"ref","on_delete":"set_null","optional":true,"to":"purchase_order"},"purpose":{"kind":"text","optional":true},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","differs","failed"]},"remarks":{"kind":"text","optional":true},"requested_by":{"kind":"text","optional":true},"ship_date":{"kind":"date","optional":true},"shipment_from":{"kind":"text","optional":true},"shipment_to":{"kind":"text","optional":true},"shipping_terms":{"kind":"text","optional":true},"transhipment":{"default":false,"kind":"bool"},"vendor":{"kind":"text","optional":true}},"record_label":"record.po_number != null ? record.po_number : ''Facility form''","search":{"text":["po_number","vendor","customer_po_number"]}}'::jsonb);

-- step replace:history:schema:facility_attachment (additive)
select fus_history_register('facility_attachment','{"audit":true,"fields":{"file":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"10MiB"},"form":{"inverse":"attachments","kind":"ref","on_delete":"cascade","to":"facility_form"},"kind":{"default":"other","kind":"enum","values":["proforma","purchase_order","customer_po","planning_detail","other"]},"printed":{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true},"title":{"kind":"text","optional":true}},"record_label":"record.title != null ? record.title : string(record.kind)"}'::jsonb);

-- step replace:history:schema:invoice (additive)
select fus_history_register('invoice','{"audit":true,"check":{"amount_not_negative":{"amount":{"gte":0}}},"fields":{"amount":{"currency":"currency","kind":"money","scale":2},"bank_bill_number":{"kind":"text","optional":true},"currency":{"default":"USD","kind":"currency"},"drawdown":{"inverse":"invoices","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"invoice_date":{"kind":"date"},"invoice_number":{"kind":"text","max":60},"notes":{"kind":"text","optional":true},"po":{"inverse":"invoices","kind":"ref","on_delete":"cascade","to":"purchase_order"}},"record_label":"record.invoice_number","unique":[{"fields":["po","invoice_number"],"name":"invoice_per_po"}]}'::jsonb);

-- step replace:history:schema:po_document (additive)
select fus_history_register('po_document','{"audit":true,"fields":{"file":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"10MiB"},"kind":{"default":"purchase_order","kind":"enum","values":["purchase_order","supporting","issued_lc","commercial_invoice","other"]},"po":{"inverse":"documents","kind":"ref","on_delete":"cascade","to":"purchase_order"},"printed":{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","failed"]}},"record_label":"string(record.kind)"}'::jsonb);

-- step create:column:approval_request.requester (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" add column "requester" text;

-- step data:approval_request (data)
update "approval_request" r set "status" = a.state, "requester" = coalesce(a.requestor_user, a.requestor) from fus_approvals a where a.id = r.id;

-- step create:column:sys_notification.source (additive)
-- operational risk: access-exclusive-lock
alter table "sys_notification" add column "source" text default 'app'::text;

-- step create:column:bank_document.printed (additive)
-- operational risk: access-exclusive-lock
alter table "bank_document" add column "printed" jsonb;

-- step create:column:fx_document.printed (additive)
-- operational risk: access-exclusive-lock
alter table "fx_document" add column "printed" jsonb;

-- step create:column:fx_proposal.printed (additive)
-- operational risk: access-exclusive-lock
alter table "fx_proposal" add column "printed" jsonb;

-- step create:column:facility_form.read_status (additive)
-- operational risk: access-exclusive-lock
alter table "facility_form" add column "read_status" text default 'uploaded'::text;

-- step data:facility_form.read_status (data)
-- A request with a reading note was read, and its note has been on the form since; one without was never read.
update "facility_form" set "read_status" = 'checked' where "read_note" is not null;

-- step create:column:facility_attachment.printed (additive)
-- operational risk: access-exclusive-lock
alter table "facility_attachment" add column "printed" jsonb;

-- step create:column:po_document.read_status (additive)
-- operational risk: access-exclusive-lock
alter table "po_document" add column "read_status" text default 'uploaded'::text;

-- step data:po_document.read_status (data)
-- Every document already filed has been read; what it said is on its order.
update "po_document" set "read_status" = 'checked';

-- step create:column:po_document.read_note (additive)
-- operational risk: access-exclusive-lock
alter table "po_document" add column "read_note" text;

-- step create:column:po_document.printed (additive)
-- operational risk: access-exclusive-lock
alter table "po_document" add column "printed" jsonb;

-- step replace:default:po_document.kind (additive)
-- operational risk: access-exclusive-lock
alter table "po_document" alter column "kind" set default 'purchase_order'::text;

-- The new shape of fx_document.extracted only adds optional values, so every reading already stored stays as it is; the check
-- below proves it.
-- step check:fx_document.extracted (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "fx_document" where "extracted" is not null and store_json_valid("extracted", ''{"kind":"json","optional":true,"shape":{"fields":{"bank_code":{"kind":"text","optional":true},"bank_reference":{"kind":"text","optional":true},"dci_deposit_amount":{"kind":"decimal","optional":true,"scale":2},"dci_deposit_currency":{"kind":"currency","optional":true},"dci_yield_pct":{"kind":"decimal","optional":true,"scale":4},"fixings":{"fields":{"condition":{"kind":"text","optional":true},"condition_level":{"kind":"decimal","optional":true,"scale":8},"condition_side":{"kind":"enum","optional":true,"values":["above","below"]},"firm":{"kind":"bool","optional":true},"fixing_date":{"kind":"date"},"fixing_rate":{"kind":"decimal","optional":true,"scale":8},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"strike":{"kind":"decimal","optional":true,"scale":8}},"kind":"object","many":true,"optional":true},"forward_reference":{"kind":"decimal","optional":true,"scale":8},"forward_reference_date":{"kind":"date","optional":true},"kind":{"kind":"enum","optional":true,"values":["term_sheet","confirmation","notice","letter","other"]},"knock_in":{"kind":"decimal","optional":true,"scale":8},"knock_out":{"kind":"decimal","optional":true,"scale":8},"knock_out_type":{"kind":"enum","optional":true,"values":["at_expiry","continuous"]},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"notional_currency":{"kind":"currency","optional":true},"other_references":{"kind":"text","many":true,"optional":true},"pair":{"kind":"text","optional":true},"side":{"kind":"enum","optional":true,"values":["sell","buy"]},"signed":{"kind":"bool","optional":true},"spot_reference":{"kind":"decimal","optional":true,"scale":8},"strike":{"kind":"decimal","optional":true,"scale":8},"structure":{"kind":"enum","optional":true,"values":["fwd","trf","dci","exko","eko","eko_eki","enh","enh_spot","pivot","acc","other"]},"structure_as_written":{"kind":"text","optional":true},"target":{"kind":"decimal","optional":true,"scale":8},"target_rule":{"kind":"enum","optional":true,"values":["prorata","full","none"]},"termination_date":{"kind":"date","optional":true},"terms":{"kind":"text","optional":true},"trade_date":{"kind":"date","optional":true},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of fx_document.extracted refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:approval_request.requester (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "approval_request" where "requester" is null' into n;
	if n > 0 then raise exception 'notNull:approval_request.requester refuses % existing row(s)', n; end if;
end $store$;
alter table "approval_request" alter column "requester" set not null;

-- step create:notNull:sys_notification.source (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_notification" where "source" is null' into n;
	if n > 0 then raise exception 'notNull:sys_notification.source refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_notification" alter column "source" set not null;

-- step create:notNull:facility_form.read_status (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "facility_form" where "read_status" is null' into n;
	if n > 0 then raise exception 'notNull:facility_form.read_status refuses % existing row(s)', n; end if;
end $store$;
alter table "facility_form" alter column "read_status" set not null;

-- step create:notNull:po_document.read_status (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "po_document" where "read_status" is null' into n;
	if n > 0 then raise exception 'notNull:po_document.read_status refuses % existing row(s)', n; end if;
end $store$;
alter table "po_document" alter column "read_status" set not null;

-- step create:constraint:approval_request.approval_request__ck__6059f86d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "approval_request" where ("status" in (''Pending'', ''ChangesRequested'', ''Approved'', ''Rejected'', ''Superseded'', ''Withdrawn'')) is false' into n;
	if n > 0 then raise exception 'approval_request__ck__6059f86d refuses % existing row(s)', n; end if;
end $store$;
alter table "approval_request" add constraint "approval_request__ck__6059f86d" check ("status" in ('Pending', 'ChangesRequested', 'Approved', 'Rejected', 'Superseded', 'Withdrawn'));

-- step create:constraint:sys_notification.sys_notification__ck__8664bf27 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_notification" where ("source" in (''app'', ''workspace'')) is false' into n;
	if n > 0 then raise exception 'sys_notification__ck__8664bf27 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_notification" add constraint "sys_notification__ck__8664bf27" check ("source" in ('app', 'workspace'));

-- step create:constraint:drawdown.drawdown__ck__e5be4ef3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "drawdown" where ("amount" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("amount", 2) = "amount") is false' into n;
	if n > 0 then raise exception 'drawdown__ck__e5be4ef3 refuses % existing row(s)', n; end if;
end $store$;
alter table "drawdown" add constraint "drawdown__ck__e5be4ef3" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", 2) = "amount");

-- step create:constraint:drawdown.drawdown__ck__11657e90 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "drawdown" where ((coalesce("amount" >= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'drawdown__ck__11657e90 refuses % existing row(s)', n; end if;
end $store$;
alter table "drawdown" add constraint "drawdown__ck__11657e90" check ((coalesce("amount" >= '0'::numeric, false)));

-- step create:constraint:bank_document.bank_document__ck__1c7626c0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "bank_document" where (("printed" is null or store_json_valid("printed", ''{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'bank_document__ck__1c7626c0 refuses % existing row(s)', n; end if;
end $store$;
alter table "bank_document" add constraint "bank_document__ck__1c7626c0" check (("printed" is null or store_json_valid("printed", '{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:fx_document.fx_document__ck__2842680e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fx_document" where (("extracted" is null or store_json_valid("extracted", ''{"kind":"json","optional":true,"shape":{"fields":{"bank_code":{"kind":"text","optional":true},"bank_reference":{"kind":"text","optional":true},"dci_deposit_amount":{"kind":"decimal","optional":true,"scale":2},"dci_deposit_currency":{"kind":"currency","optional":true},"dci_yield_pct":{"kind":"decimal","optional":true,"scale":4},"fixings":{"fields":{"condition":{"kind":"text","optional":true},"condition_level":{"kind":"decimal","optional":true,"scale":8},"condition_side":{"kind":"enum","optional":true,"values":["above","below"]},"firm":{"kind":"bool","optional":true},"fixing_date":{"kind":"date"},"fixing_rate":{"kind":"decimal","optional":true,"scale":8},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"strike":{"kind":"decimal","optional":true,"scale":8}},"kind":"object","many":true,"optional":true},"forward_reference":{"kind":"decimal","optional":true,"scale":8},"forward_reference_date":{"kind":"date","optional":true},"kind":{"kind":"enum","optional":true,"values":["term_sheet","confirmation","notice","letter","other"]},"knock_in":{"kind":"decimal","optional":true,"scale":8},"knock_out":{"kind":"decimal","optional":true,"scale":8},"knock_out_type":{"kind":"enum","optional":true,"values":["at_expiry","continuous"]},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"notional_currency":{"kind":"currency","optional":true},"other_references":{"kind":"text","many":true,"optional":true},"pair":{"kind":"text","optional":true},"side":{"kind":"enum","optional":true,"values":["sell","buy"]},"signed":{"kind":"bool","optional":true},"spot_reference":{"kind":"decimal","optional":true,"scale":8},"strike":{"kind":"decimal","optional":true,"scale":8},"structure":{"kind":"enum","optional":true,"values":["fwd","trf","dci","exko","eko","eko_eki","enh","enh_spot","pivot","acc","other"]},"structure_as_written":{"kind":"text","optional":true},"target":{"kind":"decimal","optional":true,"scale":8},"target_rule":{"kind":"enum","optional":true,"values":["prorata","full","none"]},"termination_date":{"kind":"date","optional":true},"terms":{"kind":"text","optional":true},"trade_date":{"kind":"date","optional":true},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'fx_document__ck__2842680e refuses % existing row(s)', n; end if;
end $store$;
alter table "fx_document" add constraint "fx_document__ck__2842680e" check (("extracted" is null or store_json_valid("extracted", '{"kind":"json","optional":true,"shape":{"fields":{"bank_code":{"kind":"text","optional":true},"bank_reference":{"kind":"text","optional":true},"dci_deposit_amount":{"kind":"decimal","optional":true,"scale":2},"dci_deposit_currency":{"kind":"currency","optional":true},"dci_yield_pct":{"kind":"decimal","optional":true,"scale":4},"fixings":{"fields":{"condition":{"kind":"text","optional":true},"condition_level":{"kind":"decimal","optional":true,"scale":8},"condition_side":{"kind":"enum","optional":true,"values":["above","below"]},"firm":{"kind":"bool","optional":true},"fixing_date":{"kind":"date"},"fixing_rate":{"kind":"decimal","optional":true,"scale":8},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"strike":{"kind":"decimal","optional":true,"scale":8}},"kind":"object","many":true,"optional":true},"forward_reference":{"kind":"decimal","optional":true,"scale":8},"forward_reference_date":{"kind":"date","optional":true},"kind":{"kind":"enum","optional":true,"values":["term_sheet","confirmation","notice","letter","other"]},"knock_in":{"kind":"decimal","optional":true,"scale":8},"knock_out":{"kind":"decimal","optional":true,"scale":8},"knock_out_type":{"kind":"enum","optional":true,"values":["at_expiry","continuous"]},"leveraged_notional":{"kind":"decimal","optional":true,"scale":2},"notional":{"kind":"decimal","optional":true,"scale":2},"notional_currency":{"kind":"currency","optional":true},"other_references":{"kind":"text","many":true,"optional":true},"pair":{"kind":"text","optional":true},"side":{"kind":"enum","optional":true,"values":["sell","buy"]},"signed":{"kind":"bool","optional":true},"spot_reference":{"kind":"decimal","optional":true,"scale":8},"strike":{"kind":"decimal","optional":true,"scale":8},"structure":{"kind":"enum","optional":true,"values":["fwd","trf","dci","exko","eko","eko_eki","enh","enh_spot","pivot","acc","other"]},"structure_as_written":{"kind":"text","optional":true},"target":{"kind":"decimal","optional":true,"scale":8},"target_rule":{"kind":"enum","optional":true,"values":["prorata","full","none"]},"termination_date":{"kind":"date","optional":true},"terms":{"kind":"text","optional":true},"trade_date":{"kind":"date","optional":true},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:fx_document.fx_document__ck__1c7626c0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fx_document" where (("printed" is null or store_json_valid("printed", ''{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'fx_document__ck__1c7626c0 refuses % existing row(s)', n; end if;
end $store$;
alter table "fx_document" add constraint "fx_document__ck__1c7626c0" check (("printed" is null or store_json_valid("printed", '{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:fx_proposal.fx_proposal__ck__1c7626c0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fx_proposal" where (("printed" is null or store_json_valid("printed", ''{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'fx_proposal__ck__1c7626c0 refuses % existing row(s)', n; end if;
end $store$;
alter table "fx_proposal" add constraint "fx_proposal__ck__1c7626c0" check (("printed" is null or store_json_valid("printed", '{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:facility_form.facility_form__ck__5ca05593 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "facility_form" where ("read_status" in (''uploaded'', ''checked'', ''differs'', ''failed'')) is false' into n;
	if n > 0 then raise exception 'facility_form__ck__5ca05593 refuses % existing row(s)', n; end if;
end $store$;
alter table "facility_form" add constraint "facility_form__ck__5ca05593" check ("read_status" in ('uploaded', 'checked', 'differs', 'failed'));

-- step create:constraint:facility_attachment.facility_attachment__ck__1c7626c0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "facility_attachment" where (("printed" is null or store_json_valid("printed", ''{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'facility_attachment__ck__1c7626c0 refuses % existing row(s)', n; end if;
end $store$;
alter table "facility_attachment" add constraint "facility_attachment__ck__1c7626c0" check (("printed" is null or store_json_valid("printed", '{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:invoice.invoice__ck__e5be4ef3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "invoice" where ("amount" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("amount", 2) = "amount") is false' into n;
	if n > 0 then raise exception 'invoice__ck__e5be4ef3 refuses % existing row(s)', n; end if;
end $store$;
alter table "invoice" add constraint "invoice__ck__e5be4ef3" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", 2) = "amount");

-- step create:constraint:invoice.invoice__ck__11657e90 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "invoice" where ((coalesce("amount" >= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'invoice__ck__11657e90 refuses % existing row(s)', n; end if;
end $store$;
alter table "invoice" add constraint "invoice__ck__11657e90" check ((coalesce("amount" >= '0'::numeric, false)));

-- step create:constraint:po_document.po_document__ck__2fe8ce6e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "po_document" where ("read_status" in (''uploaded'', ''checked'', ''failed'')) is false' into n;
	if n > 0 then raise exception 'po_document__ck__2fe8ce6e refuses % existing row(s)', n; end if;
end $store$;
alter table "po_document" add constraint "po_document__ck__2fe8ce6e" check ("read_status" in ('uploaded', 'checked', 'failed'));

-- step create:constraint:po_document.po_document__ck__1c7626c0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "po_document" where (("printed" is null or store_json_valid("printed", ''{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'po_document__ck__1c7626c0 refuses % existing row(s)', n; end if;
end $store$;
alter table "po_document" add constraint "po_document__ck__1c7626c0" check (("printed" is null or store_json_valid("printed", '{"fields":{"field":{"kind":"text"},"page":{"kind":"int","optional":true},"text":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step replace:trigger:bank_document.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "bank_document" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"advice_date":["advice_date"],"advice_reference":["advice_reference"],"bank":["bank"],"doc_type":["doc_type"],"drawdown":["drawdown"],"extracted":["extracted"],"file":["file"],"printed":["printed"],"read_note":["read_note"],"read_status":["read_status"]},"key":["id"],"locks":[{"constraint":"bank_document__lock__ead0a4db","except":[],"name":"submitted_advice","sql":"(coalesce(t.\"read_status\" = ''applied''::text, false))"}],"parents":[],"states":{}}');

-- step replace:trigger:bank_document.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "bank_document" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"advice_date":["advice_date"],"advice_reference":["advice_reference"],"bank":["bank"],"doc_type":["doc_type"],"drawdown":["drawdown"],"extracted":["extracted"],"file":["file"],"printed":["printed"],"read_note":["read_note"],"read_status":["read_status"]},"key":["id"],"locks":[{"constraint":"bank_document__lock__ead0a4db","except":[],"name":"submitted_advice","sql":"(coalesce(t.\"read_status\" = ''applied''::text, false))"}],"parents":[],"states":{}}');

-- step create:index:approval_request.approval_request__ux__fad33ea9 (additive)
-- operational risk: writes-blocked, table-scan
create unique index "approval_request__ux__fad33ea9" on "approval_request" ("model", "record") where ("status" = 'Pending'::text);

-- step data:read_note (data)
-- Why a reading failed is its run's to keep; the record says it in the reader's own words.
update "bank_document" set "read_note" = null where "read_status" = 'failed';
update "fx_document" set "read_note" = null where "read_status" = 'failed';
update "fx_proposal" set "read_note" = null where "read_status" = 'failed';

-- step data:workspace_notices (data)
update "sys_notification" set "source" = 'workspace' where "id" like 'event:%' or "id" like 'alert:%';
delete from "sys_config" where "key" in ('alerts.cooldown', 'alerts.history');
