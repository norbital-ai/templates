-- 0014_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

drop index if exists "activities__ix__9c308dc1";

create index "activities__ix__712c9732" on "activities" ("id") where (("description" ~ '\S' and not coalesce("fus_i18n" ? 'description', false)) or ("title" ~ '\S' and not coalesce("fus_i18n" ? 'title', false)));

drop trigger if exists "store_i18n" on "activities";

create trigger store_i18n before update of "description", "title" on "activities" for each row execute function "activities__i18n__624c9554"();
