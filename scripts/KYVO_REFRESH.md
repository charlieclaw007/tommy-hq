# Refreshing the KYVO dashboard

`kyvo-dashboard.html` is generated from `data/kyvo_metrics.json`. The numbers come
from the Metricool and Klaviyo connectors, which only Claude can call, so a refresh
is a Claude session with both connectors attached. If either is missing, stop and say so.
Read-only calls only. Never use sample, estimated or placeholder values.

## Steps

1. Note the current Eastern time (`TZ=America/New_York date`). Call it `pulled_at`.
   `FROM` = 21 days before today, or the day after the last stored day in
   `data/kyvo_metrics.json` if that is earlier. `TO` = today.

2. Metricool, `getAnalyticsDataByMetrics`, brandId `6938732`, from `FROM` 00:00 to
   `TO` 23:59:59 with the Eastern offset. One call per line; columns come back in the
   order requested, with the date (`YYYYMMDD`) last on daily series:

   | Block | Metrics | Pull-file columns |
   |---|---|---|
   | instagram.evolution | IGEV01, IGEV05, IGEV37 | followers, views, posts, date |
   | facebook.evolution | FBEV17, FBEV49, FBEV33 | followers, views, posts, date |
   | tiktok.evolution | TKEV07 | followers, date |
   | tiktok.evolution_2 | TKEV01, TKEV02 | posts, views, date |
   | instagram.posts (reels) | IGRE02, IGRE03, IGRE23, IGRE10, IGRE07, IGRE06 | published, caption_prefix, views, likes, comments, url |
   | instagram.posts_feed | IGPO02, IGPO03, IGPO28, IGPO13, IGPO08, IGPO06 | same |
   | tiktok.posts | TKPO02, TKPO05, TKPO07, TKPO08, TKPO09, TKPO03 | same |
   | facebook.posts (reels) | FBRE02, FBRE05, FBRE10, FBRE08, FBRE06 | published, caption_prefix, views, likes, url |
   | facebook.posts_feed | FBPO02, FBPO03, FBPO11, FBPO13, FBPO08, FBPO06 | published, caption_prefix, views, likes, comments, url |

   Post calls only need the last 14 days. `caption_prefix` is the start of the caption,
   at least 60 characters, newlines replaced by spaces. Strip `?utm...` from TikTok URLs.
   If Metricool marks one of these IDs deprecated, call `getAnalyticsAvailableMetrics`
   for that network and pick the replacement; do not guess an ID.

3. Klaviyo:
   - `get_list` id `QW44K9` with `additional_fields_list=["profile_count"]`.
   - `query_metric_aggregates`: metric `XirFqY`, measurement `count`, interval `day`,
     by `List`, timezone `America/New_York`, filter
     `greater-or-equal(datetime,<FROM minus 1 day>T00:00:00)` and
     `less-than(datetime,<TO plus 2 days>T00:00:00)`. List QW44K9 was renamed
     from "Early Access - Lander" to "The Clubhouse" in Dec 2026 and events keep the name
     they were recorded under, so add the rows for both names day by day. Confirm the
     current name with `get_list`. Ignore other lists. `first_bucket` and `last_bucket` are the Eastern dates
     of the first and last entries in `dates`. The merge drops the first bucket
     because the UTC filter only partly covers it.

4. Write the raw rows, copied exactly, to `data/kyvo_pulls/<today>.json` in the same
   shape as the existing files there.

5. Run:

   ```
   node scripts/kyvo-dashboard.mjs merge data/kyvo_pulls/<today>.json
   node scripts/kyvo-dashboard.mjs build
   ```

   Merge adds new days and updates days that were pulled again; it never deletes a
   stored day and never replaces a stored value with a blank. Report any
   cross-check warnings it prints.

6. Verify: the build prints the headline numbers. Check each against a fresh tool
   call (list count, this week's signups with interval `week`, latest followers and
   this-week views per platform) and list any that do not match.

7. Commit `data/kyvo_metrics.json`, the pull file and `kyvo-dashboard.html`.
