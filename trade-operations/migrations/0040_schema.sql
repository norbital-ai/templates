-- 0040_schema.sql: 36 step(s), from 7715a62f1b0a4c46a5df0b4fd9d856ceaf97e70334be529581cbe24e17bae6ef to 6dde8e91bfa79a17b724dcbd9f6bbe27bfd97997961c131d179495163b1cc0cd.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:commercial_settings.commercial_settings__ck__b83d984f (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop constraint if exists "commercial_settings__ck__b83d984f";

-- step drop:constraint:orders.orders__ck__b83d984f (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__b83d984f";

-- step drop:constraint:orders.orders__ck__ac6fc48c (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__ac6fc48c";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__b0edcbda (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__b0edcbda";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__a3ba8559 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__a3ba8559";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__69a9ac0e (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__69a9ac0e";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__70355ee8 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__70355ee8";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__a902a197 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__a902a197";

-- step drop:constraint:stock_snapshots.stock_snapshots__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" drop constraint if exists "stock_snapshots__ck__7414a4a0";

-- step drop:constraint:stock_snapshots.stock_snapshots__ck__a902a197 (additive)
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" drop constraint if exists "stock_snapshots__ck__a902a197";

-- step drop:constraint:transactions.transactions__ck__07db8ae1 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__07db8ae1";

-- step drop:notNull:commercial_settings.freight_treatment (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "freight_treatment" drop not null;

-- step drop:notNull:orders.freight_treatment (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "freight_treatment" drop not null;

-- step drop:default:commercial_settings.freight_treatment (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "freight_treatment" drop default;

-- step drop:default:orders.freight_treatment (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "freight_treatment" drop default;

-- step drop:column:commercial_settings.freight_treatment (destructive)
-- accept: drop:column:commercial_settings.freight_treatment
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop column if exists "freight_treatment" cascade;

-- step drop:column:credit_controls.formula_mask (destructive)
-- accept: drop:column:credit_controls.formula_mask
-- operational risk: access-exclusive-lock
alter table "credit_controls" drop column if exists "formula_mask" cascade;

-- step drop:column:orders.freight_treatment (destructive)
-- accept: drop:column:orders.freight_treatment
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "freight_treatment" cascade;

-- step drop:column:parties.region (destructive)
-- accept: drop:column:parties.region
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "region" cascade;

-- step drop:column:source_purchase_lines.due_on (destructive)
-- accept: drop:column:source_purchase_lines.due_on
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "due_on" cascade;

-- step drop:column:source_sales_lines.freight (destructive)
-- accept: drop:column:source_sales_lines.freight
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "freight" cascade;

-- step drop:column:source_sales_lines.unit_cost (destructive)
-- accept: drop:column:source_sales_lines.unit_cost
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "unit_cost" cascade;

-- step drop:column:stock_snapshots.currency (destructive)
-- accept: drop:column:stock_snapshots.currency
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" drop column if exists "currency" cascade;

-- step drop:column:stock_snapshots.unit_cost (destructive)
-- accept: drop:column:stock_snapshots.unit_cost
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" drop column if exists "unit_cost" cascade;

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:credit_controls (additive)
select fus_history_register('credit_controls','{"audit":true,"fields":{"control_scope":{"default":"none","kind":"enum","values":["none","amount","term","both"]},"customer_targeted":{"default":false,"kind":"bool"},"enforcement":{"default":"disabled","kind":"enum","values":["disabled","off","warn","password","block"]},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"ai_remarks":{"kind":"text","optional":true},"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","max":100,"optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"employee_name":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_sales_lines (additive)
select fus_history_register('source_sales_lines','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"booked_cost":{"kind":"decimal","optional":true,"scale":10},"booked_cost_currency":{"kind":"currency","optional":true},"business_on":{"kind":"date"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["shipment","return","invoice_only","invoice"]},"lot_number":{"kind":"text","optional":true},"net_amount":{"currency":"currency","kind":"money","optional":true},"order":{"inverse":"source_sales_lines","kind":"ref","optional":true,"to":"orders"},"order_line":{"hidden":true,"kind":"text","optional":true},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_dimensions":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}},"source_updated_at":{"kind":"instant"},"tax_amount":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"}},"indexes":[{"on":["active","kind","business_on"]},{"on":["order"]},{"on":["lot_number"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"currency":{"kind":"currency"},"documents":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"sha256":{"kind":"text"},"url":{"kind":"text"}},"kind":"object","many":true}},"due_on":{"kind":"date","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant","optional":true},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:parties (additive)
select fus_history_register('parties','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"bank_account":{"kind":"text","optional":true},"bank_name":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["customer","supplier","both"]},"name":{"kind":"text"},"phone":{"format":"phone","kind":"text","optional":true},"profile_notes":{"kind":"text","optional":true},"related_party":{"default":false,"kind":"bool"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"tax_id":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name","external_code","source_number","tax_id"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:stock_snapshots (additive)
select fus_history_register('stock_snapshots','{"audit":true,"fields":{"arrived_on":{"kind":"date","optional":true},"as_of":{"kind":"instant"},"external_code":{"kind":"text"},"lot_number":{"kind":"text","optional":true},"on_hand":{"kind":"decimal","scale":3},"product":{"kind":"ref","to":"products"},"received_on":{"kind":"date","optional":true},"shipped_on":{"kind":"date","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"ref","to":"warehouses"}},"indexes":[{"on":["product","warehouse"]}],"record_label":"record.product.name + '' · '' + record.warehouse.name + (record.lot_number != null ? '' · '' + record.lot_number : '''')","search":{"text":["product","warehouse","lot_number","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_purchase_lines (additive)
select fus_history_register('source_purchase_lines','{"audit":true,"check":{"invoice_no_order_reference":{"or":[{"kind":{"eq":"receipt"}},{"order_reference":{"is_null":true}}]},"receipt_no_payable":{"or":[{"kind":{"eq":"invoice"}},{"billed_amount":{"is_null":true},"open_amount":{"is_null":true},"paid_on":{"is_null":true}}]}},"fields":{"active":{"default":true,"kind":"bool"},"billed_amount":{"currency":"currency","kind":"money","optional":true},"business_on":{"kind":"date"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["receipt","invoice"]},"lot_number":{"kind":"text","optional":true},"net_amount":{"currency":"currency","kind":"money","optional":true},"open_amount":{"currency":"currency","kind":"money","optional":true},"order_reference":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"product_code":{"kind":"text"},"product_name":{"kind":"text","optional":true},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"supplier_code":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_amount":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"},"upstream":{"kind":"text","optional":true},"warehouse_code":{"kind":"text","optional":true}},"indexes":[{"on":["lot_number","active","kind"]},{"on":["source","product_code","lot_number"]},{"on":["source","kind","reference"]}],"record_label":"record.reference","search":{"text":["reference","supplier_name","product_name","lot_number","order_reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step data:orders.kingdee (data)
-- hazard: the shape of orders.kingdee changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over orders); the check below counts the rows the new shape still refuses.
-- step check:orders.kingdee (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "orders" where "kingdee" is not null and store_json_valid("kingdee", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"employee_name":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of orders.kingdee refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_sales_lines.source_dimensions (data)
-- hazard: the shape of source_sales_lines.source_dimensions changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_sales_lines); the check below counts the rows the new shape still refuses.
-- step check:source_sales_lines.source_dimensions (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_sales_lines" where "source_dimensions" is not null and store_json_valid("source_dimensions", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_sales_lines.source_dimensions refuses % existing row(s)', n; end if;
end $store$;

-- step data:transactions.items (data)
-- hazard: the shape of transactions.items changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over transactions); the check below counts the rows the new shape still refuses.
-- step check:transactions.items (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "transactions" where "items" is not null and store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of transactions.items refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:orders.orders__ck__6ef8b25f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("kingdee" is null or store_json_valid("kingdee", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"employee_name":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__6ef8b25f refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__6ef8b25f" check (("kingdee" is null or store_json_valid("kingdee", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"employee_name":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:source_sales_lines.source_sales_lines__ck__7c880442 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_sales_lines" where (("source_dimensions" is null or store_json_valid("source_dimensions", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_sales_lines__ck__7c880442 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_sales_lines" add constraint "source_sales_lines__ck__7c880442" check (("source_dimensions" is null or store_json_valid("source_dimensions", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:transactions.transactions__ck__1a7b4670 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "transactions" where (("items" is null or store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'transactions__ck__1a7b4670 refuses % existing row(s)', n; end if;
end $store$;
alter table "transactions" add constraint "transactions__ck__1a7b4670" check (("items" is null or store_json_valid("items", '{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_purchase_lines.source_purchase_lines__ck__05bc5bca (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_purchase_lines" where ((coalesce("kind" = ''invoice''::text, false) or ("billed_amount" is null and "open_amount" is null and "paid_on" is null))) is false' into n;
	if n > 0 then raise exception 'source_purchase_lines__ck__05bc5bca refuses % existing row(s)', n; end if;
end $store$;
alter table "source_purchase_lines" add constraint "source_purchase_lines__ck__05bc5bca" check ((coalesce("kind" = 'invoice'::text, false) or ("billed_amount" is null and "open_amount" is null and "paid_on" is null)));
