-- ============================================================================
-- Compences · 1213.0200 · The bot nobody used
-- ----------------------------------------------------------------------------
-- 0912.0900 built a WhatsApp bot. A resident generated a short code in the
-- app, sent `link ABC123` to the society's number, and from then on could ask
-- it for events, the fund, notices and their own tasks. Every message in and
-- out was logged, and Meta's retries were de-duplicated on its message id.
--
-- It never ran. Meta's webhook was never pointed at it, no number was ever
-- linked, and the card that issued the codes was already gone from Settings.
-- Production held zero rows in all three tables — whatsapp_links,
-- whatsapp_link_codes and whatsapp_messages — checked on 13 December 2026,
-- before writing this. So there is nothing to keep, and nothing to move.
--
-- Leaving it would cost more than removing it. The Privacy Policy promised to
-- keep bot messages as operational records, the store data-safety forms
-- declared a WhatsApp number we never collected, and a reader of the schema
-- would reasonably believe residents can talk to their society over
-- WhatsApp. The code, the copy and the policy go in the same change as this.
--
-- What stays, on purpose:
--
--   · public.origin_channel keeps its 'whatsapp' value. Postgres cannot drop
--     an enum value without rebuilding the type, and audit rows may carry it.
--   · app.random_code stays; join codes and invite codes use it.
--   · A society's and an event's WhatsApp group link (whatsapp_group_url).
--   · The marketplace's WhatsApp button (listings.on_whatsapp) and the
--     enquiry message it opens, which goes from one resident's phone to
--     another's and never through us.
--   · Sharing an invite on WhatsApp from the apps, which is only a link.
--
-- None of those ever touched the bot's tables, and the suite checks they are
-- all still here after it.
-- ============================================================================

-- The function returns a whatsapp_link_codes row, so it goes first; dropping
-- the table under it would fail. Each table takes its own policies, indexes
-- and triggers with it.
drop function if exists public.create_whatsapp_link_code(uuid);

-- Takes whatsapp_link_codes_self and whatsapp_link_codes_user_idx with it.
drop table if exists public.whatsapp_link_codes;
-- Takes whatsapp_links_touch_updated_at, whatsapp_links_self and
-- whatsapp_links_user_idx with it.
drop table if exists public.whatsapp_links;
-- Takes whatsapp_messages_read_own_or_committee and both of its indexes.
drop table if exists public.whatsapp_messages;
