-- 0053_schema.sql: 100 step(s), from 597775675afbefdd36ea7e672910e08cf9d8cc35ee7a0651eb798c1b698ed172 to 26b4140893be0736a994932290f004ff2eb1fb9fe48848179bee14b67ab6446a.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: rename: readers of the old name break; the data stays.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:orders.orders__ix__172b45b4 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "orders__ix__172b45b4";

-- step drop:index:products.products__ix__6f2f6ce2 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "products__ix__6f2f6ce2";

-- step replace:trigger:account_entries.store_row_rules (additive)
drop trigger if exists store_row_rules on "account_entries";

-- step replace:trigger:document_templates.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "document_templates";

-- step replace:trigger:document_templates.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "document_templates";

-- step replace:index:order_groups.order_groups__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_groups__gin__242392e1";

-- step replace:index:parties.parties__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "parties__gin__242392e1";

-- step replace:index:user_profiles.user_profiles__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "user_profiles__gin__242392e1";

-- step drop:fk:orders.orders__fk__7fd40c8a (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__fk__7fd40c8a";

-- step drop:fk:products.products__fk__20de0683 (additive)
-- operational risk: access-exclusive-lock
alter table "products" drop constraint if exists "products__fk__20de0683";

-- step drop:constraint:document_templates.document_templates__ck__650fc83b (additive)
-- operational risk: access-exclusive-lock
alter table "document_templates" drop constraint if exists "document_templates__ck__650fc83b";

-- step drop:constraint:document_templates.document_templates__ck__4f054d53 (additive)
-- operational risk: access-exclusive-lock
alter table "document_templates" drop constraint if exists "document_templates__ck__4f054d53";

-- step drop:constraint:document_templates.document_templates__ck__acf9419d (additive)
-- operational risk: access-exclusive-lock
alter table "document_templates" drop constraint if exists "document_templates__ck__acf9419d";

-- step drop:constraint:order_lines.order_lines__ck__8381a694 (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" drop constraint if exists "order_lines__ck__8381a694";

-- step drop:constraint:orders.orders__ck__c46e1744 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__c46e1744";

-- step drop:constraint:orders.orders__ck__0a70b894 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__0a70b894";

-- step drop:constraint:orders.orders__ck__8381a694 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__8381a694";

-- step drop:constraint:orders.orders__ck__999b8e6e (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__999b8e6e";

-- step drop:constraint:products.products__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "products" drop constraint if exists "products__ck__7414a4a0";

-- step drop:constraint:products.products__ck__b6b6665c (additive)
-- operational risk: access-exclusive-lock
alter table "products" drop constraint if exists "products__ck__b6b6665c";

-- step drop:constraint:products.products__ck__0c3c5e82 (additive)
-- operational risk: access-exclusive-lock
alter table "products" drop constraint if exists "products__ck__0c3c5e82";

-- step drop:constraint:user_profiles.user_profiles__ck__43907b08 (additive)
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop constraint if exists "user_profiles__ck__43907b08";

-- step drop:notNull:products.currency (additive)
-- operational risk: access-exclusive-lock
alter table "products" alter column "currency" drop not null;

-- step drop:notNull:user_profiles.name (additive)
-- operational risk: access-exclusive-lock
alter table "user_profiles" alter column "name" drop not null;

-- step drop:column:contacts.job_title (destructive)
-- accept: drop:column:contacts.job_title
-- operational risk: access-exclusive-lock
alter table "contacts" drop column if exists "job_title" cascade;

-- step drop:column:credit_releases.settlement_name (destructive)
-- accept: drop:column:credit_releases.settlement_name
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "settlement_name" cascade;

-- step drop:column:document_templates.layout (destructive)
-- accept: drop:column:document_templates.layout
-- operational risk: access-exclusive-lock
alter table "document_templates" drop column if exists "layout" cascade;

-- step drop:column:document_templates.print_fields (destructive)
-- accept: drop:column:document_templates.print_fields
-- operational risk: access-exclusive-lock
alter table "document_templates" drop column if exists "print_fields" cascade;

-- step drop:column:document_templates.published_at (destructive)
-- accept: drop:column:document_templates.published_at
-- operational risk: access-exclusive-lock
alter table "document_templates" drop column if exists "published_at" cascade;

-- step drop:column:order_groups.label (destructive)
-- accept: drop:column:order_groups.label
-- operational risk: access-exclusive-lock
alter table "order_groups" drop column if exists "label" cascade;

-- step drop:column:order_groups.notes (destructive)
-- accept: drop:column:order_groups.notes
-- operational risk: access-exclusive-lock
alter table "order_groups" drop column if exists "notes" cascade;

-- step drop:column:order_lines.print_values (destructive)
-- accept: drop:column:order_lines.print_values
-- operational risk: access-exclusive-lock
alter table "order_lines" drop column if exists "print_values" cascade;

-- step drop:column:orders.ai_remarks (destructive)
-- accept: drop:column:orders.ai_remarks
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "ai_remarks" cascade;

-- step drop:column:orders.payment_method (destructive)
-- accept: drop:column:orders.payment_method
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "payment_method" cascade;

-- step drop:column:orders.print_values (destructive)
-- accept: drop:column:orders.print_values
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "print_values" cascade;

-- step drop:column:parties.bank_account (destructive)
-- accept: drop:column:parties.bank_account
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "bank_account" cascade;

-- step drop:column:parties.bank_name (destructive)
-- accept: drop:column:parties.bank_name
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "bank_name" cascade;

-- step drop:column:parties.profile_notes (destructive)
-- accept: drop:column:parties.profile_notes
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "profile_notes" cascade;

-- step drop:column:parties.tax_id (destructive)
-- accept: drop:column:parties.tax_id
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "tax_id" cascade;

-- step drop:column:products.currency (destructive)
-- accept: drop:column:products.currency
-- operational risk: access-exclusive-lock
alter table "products" drop column if exists "currency" cascade;

-- step drop:column:products.unit_price (destructive)
-- accept: drop:column:products.unit_price
-- operational risk: access-exclusive-lock
alter table "products" drop column if exists "unit_price" cascade;

-- step drop:column:user_profiles.kingdee_customer_id (destructive)
-- accept: drop:column:user_profiles.kingdee_customer_id
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop column if exists "kingdee_customer_id" cascade;

-- step drop:column:user_profiles.name (destructive)
-- accept: drop:column:user_profiles.name
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop column if exists "name" cascade;

-- step drop:column:user_profiles.phone (destructive)
-- accept: drop:column:user_profiles.phone
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop column if exists "phone" cascade;

-- step drop:column:products.logistics_handler (destructive)
-- accept: drop:column:products.logistics_handler
-- operational risk: access-exclusive-lock
alter table "products" drop column if exists "logistics_handler" cascade;

-- step replace:column:order_groups.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "order_groups" drop column if exists "fus_record_label" cascade;

-- step replace:column:order_groups.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "order_groups" drop column if exists fus_search cascade;

-- step replace:column:parties.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists fus_search cascade;

-- step replace:column:user_profiles.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop column if exists "fus_record_label" cascade;

-- step replace:column:user_profiles.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "user_profiles" drop column if exists fus_search cascade;

-- step replace:column:account_entries.settlement (destructive)
-- accept: replace:column:account_entries.settlement
-- operational risk: access-exclusive-lock
-- the terms were held by name; the names stay until each entry links to its terms below
alter table "account_entries" rename column "settlement" to "settlement_was";

-- step drop:function:fus_record_label_order_groups_f4ec8872 (additive)
drop function if exists "fus_record_label_order_groups_f4ec8872"(date, text, int) cascade;

-- step drop:function:fus_record_label_user_profiles_9be4e5ac (additive)
drop function if exists "fus_record_label_user_profiles_9be4e5ac"(text) cascade;

-- step rename:orders.customer_po_no->party_order_no (rename)
-- operational risk: access-exclusive-lock
alter table "orders" rename column "customer_po_no" to "party_order_no";

-- step rename:orders.buyer_contact->contact (rename)
-- operational risk: access-exclusive-lock
alter table "orders" rename column "buyer_contact" to "contact";

-- step create:function:fus_record_label_order_groups_5ce41e17 (additive)
create or replace function "fus_record_label_order_groups_5ce41e17"(date, int) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb('B'::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['sequence']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb(' ('::text) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['estimated_delivery_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb(')'::text) AS right_value OFFSET 0) label_3) #>> '{}') AS value FROM (SELECT jsonb_build_object('sequence', to_jsonb("sequence"), 'estimated_delivery_date', to_jsonb("estimated_delivery_date"::text)) AS j FROM (SELECT $1 AS "estimated_delivery_date", $2 AS "sequence") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_user_profiles_e67bcb90 (additive)
create or replace function "fus_record_label_user_profiles_e67bcb90"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_user" x WHERE x."id" = label_inputs."user_id") AS r0 FROM (SELECT $1 AS "user_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:user_profiles.fus_record_label (additive)
create or replace function "fus_record_label_user_profiles_e67bcb90_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_user_profiles_e67bcb90"(new."user_id"); return new; end $store_label$;

-- step replace:column:order_groups.fus_record_label (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "order_groups" add column "fus_record_label" text generated always as ("fus_record_label_order_groups_5ce41e17"("estimated_delivery_date", "sequence")) stored;

-- step replace:column:order_groups.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "order_groups" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_groups_5ce41e17"("estimated_delivery_date", "sequence"), ''))) stored;

-- step replace:column:parties.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "parties" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_parties_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("external_code"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored;

-- step replace:column:user_profiles.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "user_profiles" add column "fus_record_label" text;

-- step replace:column:user_profiles.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "user_profiles" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("kingdee_employee_id"::text, ''))) stored;

-- step replace:column:account_entries.settlement (destructive)
-- accept: replace:column:account_entries.settlement
-- operational risk: access-exclusive-lock
alter table "account_entries" add column "settlement" uuid;

-- step data:account_entries.settlement (data)
-- the terms of that name in the same ledger: those in use first, then the lowest code
-- the same facts under new names: nobody changed anything, so the history gets no entry; the trigger is created again below
drop trigger if exists fus_audit on "account_entries";
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "account_entries" e set "settlement" = t.id from (select distinct on ("source", "name") id, "source", "name" from "settlements" order by "source", "name", "active" desc, "code") t where t."source" = e."source" and t."name" = e."settlement_was"; perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;
alter table "account_entries" drop column "settlement_was" cascade;

-- step replace:history:schema:account_entries (additive)
select fus_history_register('account_entries','{"audit":true,"fields":{"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"delivered_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"due_on":{"kind":"date","optional":true},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["invoice","expense","receipt","payment","accrual"]},"offsets":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"party":{"kind":"ref","optional":true,"to":"parties"},"reference":{"kind":"text"},"remaining":{"currency":"currency","kind":"money"},"reverses":{"hidden":true,"kind":"text","optional":true},"settled_on":{"kind":"date","optional":true},"settlement":{"kind":"ref","optional":true,"to":"settlements"},"settlements":{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"staff_name":{"kind":"text","optional":true},"standalone":{"default":false,"hidden":true,"kind":"bool"}},"indexes":[{"on":["direction","remaining"]},{"on":["direction","settled_on"]},{"on":["party"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:document_templates (additive)
select fus_history_register('document_templates','{"audit":true,"fields":{"body":{"default":"{agreement}","kind":"text"},"contract_stamp":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"kind":{"kind":"enum","values":["quotation","sales_contract","purchase_contract"]},"letterhead":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"locale":{"kind":"enum","values":["en","zh"]},"print_layout":{"accept":["text/html"],"kind":"file","max":"3MiB","optional":true},"status":{"initial":"draft","kind":"state","states":{"draft":{"to":["published"]},"published":{}}},"title":{"kind":"text"},"version":{"kind":"text"}},"locks":{"published":{"where":{"status":{"eq":"published"}}}},"record_label":"record.title","search":{"text":["title"]}}'::jsonb);

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"ageing_note":{"kind":"text","optional":true},"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_content_hash":{"hidden":true,"kind":"text","optional":true},"audit_asked_at":{"kind":"instant","optional":true},"bill_amount":{"currency":"currency","kind":"money","optional":true},"bill_number":{"kind":"text"},"bill_on":{"kind":"date","optional":true},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"content_hash":{"hidden":true,"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery":{"kind":"ref","optional":true,"to":"transactions"},"delivery_fid":{"kind":"text"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"order":{"kind":"ref","optional":true,"to":"orders"},"party":{"kind":"ref","to":"parties"},"raise_from":{"currency":"currency","kind":"money","optional":true},"raise_to":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"record_label":"record.bill_number","search":{"text":["bill_number","delivery_fid","released_by"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts","was":"buyer_contact"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true,"was":"customer_po_no"},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_amendments (additive)
select fus_history_register('order_amendments','{"audit":true,"fields":{"after_value":{"kind":"text","optional":true},"before_value":{"kind":"text","optional":true},"change_type":{"kind":"enum","values":["add","edit","delete"]},"changed_by":{"kind":"text","optional":true},"changed_on":{"kind":"date"},"commercial":{"default":false,"kind":"bool"},"external_code":{"hidden":true,"kind":"text"},"field_name":{"kind":"text"},"line_no":{"kind":"text","optional":true},"order":{"inverse":"amendments","kind":"ref","to":"orders"},"product":{"kind":"ref","optional":true,"to":"products"},"reason":{"kind":"text","optional":true},"scope":{"kind":"enum","values":["header","line"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"version":{"kind":"text"}},"indexes":[{"on":["order","changed_on"]}],"record_label":"record.field_name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_groups (additive)
select fus_history_register('order_groups','{"audit":true,"fields":{"estimated_delivery_date":{"kind":"date"},"order":{"inverse":"groups","kind":"ref","owned":true,"to":"orders"},"sequence":{"default":1,"kind":"int","min":1},"source_key":{"hidden":true,"kind":"text","optional":true}},"indexes":[{"on":["order","estimated_delivery_date"]},{"on":["estimated_delivery_date"]}],"record_label":"''B'' + string(record.sequence) + '' ('' + string(record.estimated_delivery_date) + '')''","unique":[{"fields":["order","estimated_delivery_date"],"import_key":true,"name":"one_batch_per_date"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserved":{"default":0,"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:parties (additive)
select fus_history_register('parties','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["customer","supplier","both"]},"name":{"kind":"text"},"phone":{"format":"phone","kind":"text","optional":true},"related_party":{"default":false,"kind":"bool"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:contacts (additive)
select fus_history_register('contacts','{"audit":true,"fields":{"email":{"format":"email","kind":"text","optional":true},"name":{"kind":"text"},"party":{"inverse":"contacts","kind":"ref","to":"parties"},"phone":{"format":"phone","kind":"text","optional":true},"primary":{"default":false,"kind":"bool"}},"record_label":"record.name","search":{"text":["name","email","phone"]}}'::jsonb);

-- step replace:history:schema:products (additive)
select fus_history_register('products','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"brand":{"kind":"text","optional":true},"brand_en":{"kind":"text","optional":true},"category":{"kind":"text","optional":true},"external_code":{"kind":"text"},"name":{"kind":"text"},"producing_area":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"spec":{"kind":"text","optional":true},"tax_rate":{"kind":"decimal","max":100,"min":0,"optional":true,"scale":2},"unit":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:user_profiles (additive)
select fus_history_register('user_profiles','{"audit":true,"fields":{"kingdee_biller_id":{"kind":"text","optional":true},"kingdee_department_id":{"kind":"text","optional":true},"kingdee_employee_id":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"user_id":{"kind":"ref","to":"sys_user"}},"record_label":"record.user_id.name","search":{"text":["kingdee_employee_id"]},"unique":[{"fields":["user_id"],"name":"user"}]}'::jsonb);

-- step create:column:order_amendments.product (additive)
-- operational risk: access-exclusive-lock
alter table "order_amendments" add column "product" uuid;

-- step data:order_amendments.product (data)
-- the same facts under new names: nobody changed anything, so the history gets no entry; the trigger is created again below
drop trigger if exists fus_audit on "order_amendments";
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "order_amendments" a set "product" = p.id from "products" p where p."source" = a."source" and p."source_number" = a."item_code"; perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step drop:column:order_amendments.item_code (destructive)
-- accept: drop:column:order_amendments.item_code
-- operational risk: access-exclusive-lock
alter table "order_amendments" drop column if exists "item_code" cascade;

-- step drop:column:order_amendments.item_name (destructive)
-- accept: drop:column:order_amendments.item_name
-- operational risk: access-exclusive-lock
alter table "order_amendments" drop column if exists "item_name" cascade;


-- step create:backfill:user_profiles.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "user_profiles" m set "fus_record_label" = "fus_record_label_user_profiles_e67bcb90"(m."user_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step data:orders.trade (data)
-- only the shipping terms stay in it: a place of delivery fills an empty delivery address, other terms and a shipping mark join the remarks
-- the same facts under new names: nobody changed anything, so the history gets no entry; the trigger is created again below
drop trigger if exists fus_audit on "orders";
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "orders" set "delivery_address" = coalesce("delivery_address", nullif("trade"->>'place_of_delivery', '')), "contract_remarks" = nullif(concat_ws(E'\n', "contract_remarks", nullif("trade"->>'other_terms', ''), 'Shipping mark: ' || nullif(nullif("trade"->>'shipping_mark', ''), 'N/A')), ''), "trade" = jsonb_strip_nulls(jsonb_build_object('kind', 'foreign', 'shipping_terms', "trade"->'shipping_terms')) where "trade"->>'kind' = 'foreign'; perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step check:orders.trade (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "orders" where "trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of orders.trade refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:orders.orders__ck__801aee41 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__801aee41 refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__801aee41" check (("trade" is null or store_json_valid("trade", '{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step create:constraint:orders.orders__ck__b691644f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (char_length("party_order_no") <= 100) is false' into n;
	if n > 0 then raise exception 'orders__ck__b691644f refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__b691644f" check (char_length("party_order_no") <= 100);

-- step create:fk:account_entries.account_entries__fk__49972749 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "account_entries" c where c."settlement" is not null and not exists (select 1 from "settlements" p where p."id" = c."settlement")' into n;
	if n > 0 then raise exception 'account_entries__fk__49972749 refuses % existing row(s)', n; end if;
end $store$;
alter table "account_entries" add constraint "account_entries__fk__49972749" foreign key ("settlement") references "settlements" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__cdc5887b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" c where c."contact" is not null and not exists (select 1 from "contacts" p where p."id" = c."contact")' into n;
	if n > 0 then raise exception 'orders__fk__cdc5887b refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__fk__cdc5887b" foreign key ("contact") references "contacts" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__add6e10f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_amendments" c where c."product" is not null and not exists (select 1 from "products" p where p."id" = c."product")' into n;
	if n > 0 then raise exception 'order_amendments__fk__add6e10f refuses % existing row(s)', n; end if;
end $store$;
alter table "order_amendments" add constraint "order_amendments__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step replace:trigger:account_entries.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "account_entries" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step replace:trigger:document_templates.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "document_templates" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"body":["body"],"contract_stamp":["contract_stamp"],"kind":["kind"],"letterhead":["letterhead"],"locale":["locale"],"print_layout":["print_layout"],"status":["status"],"title":["title"],"version":["version"]},"key":["id"],"locks":[{"constraint":"document_templates__lock__b04e5ea2","except":[],"name":"published","sql":"(coalesce(t.\"status\" = ''published''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"draft":{"to":["published"]},"published":{}}}}}');

-- step replace:trigger:document_templates.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "document_templates" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"body":["body"],"contract_stamp":["contract_stamp"],"kind":["kind"],"letterhead":["letterhead"],"locale":["locale"],"print_layout":["print_layout"],"status":["status"],"title":["title"],"version":["version"]},"key":["id"],"locks":[{"constraint":"document_templates__lock__b04e5ea2","except":[],"name":"published","sql":"(coalesce(t.\"status\" = ''published''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"draft":{"to":["published"]},"published":{}}}}}');

-- step replace:index:order_groups.order_groups__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "order_groups__gin__242392e1" on "order_groups" using gin (fus_search);

-- step replace:index:parties.parties__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "parties__gin__242392e1" on "parties" using gin (fus_search);

-- step replace:index:user_profiles.user_profiles__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "user_profiles__gin__242392e1" on "user_profiles" using gin (fus_search);

-- step replace:engine:audit:account_entries (additive)
drop trigger if exists fus_audit on "account_entries";
create trigger fus_audit after insert or update or delete on "account_entries" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["party","parties"],["settlement","settlements"],["source","sys_integration"]]');

-- step replace:engine:audit:orders (additive)
drop trigger if exists fus_audit on "orders";
create trigger fus_audit after insert or update or delete on "orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["contact","contacts"],["ledger","sys_integration"],["logistics_handler","sys_user"],["owner","sys_user"],["party","parties"],["payment_terms","settlements"],["warehouse","warehouses"]]');

-- step replace:engine:audit:order_amendments (additive)
drop trigger if exists fus_audit on "order_amendments";
create trigger fus_audit after insert or update or delete on "order_amendments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["product","products"],["source","sys_integration"]]');

-- step replace:engine:audit:products (additive)
drop trigger if exists fus_audit on "products";
create trigger fus_audit after insert or update or delete on "products" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:trigger:user_profiles.store_search (additive)
create trigger store_search before insert or update of "user_id" on "user_profiles" for each row execute function "fus_record_label_user_profiles_e67bcb90_row"();

-- step create:trigger:sys_user.fus_label_93927233_insert (additive)
create trigger fus_label_93927233_insert after insert on "sys_user" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"user_id","key":"id","set":"\"fus_record_label_user_profiles_e67bcb90\"(m.\"user_id\")","table":"user_profiles"}');

-- step create:trigger:sys_user.fus_label_93927233_update (additive)
create trigger fus_label_93927233_update after update of "name" on "sys_user" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"user_id","key":"id","set":"\"fus_record_label_user_profiles_e67bcb90\"(m.\"user_id\")","table":"user_profiles"}');

-- step create:index:account_entries.account_entries__ix__60bcb44d (additive)
-- operational risk: writes-blocked, table-scan
create index "account_entries__ix__60bcb44d" on "account_entries" ("settlement");

-- step create:index:orders.orders__ix__e1848275 (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__e1848275" on "orders" ("contact");

-- step create:index:order_amendments.order_amendments__ix__5eccff31 (additive)
-- operational risk: writes-blocked, table-scan
create index "order_amendments__ix__5eccff31" on "order_amendments" ("product");
