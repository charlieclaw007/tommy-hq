#!/usr/bin/env node
// KYVO social dashboard: merge raw pulls into data/kyvo_metrics.json and
// generate the self-contained kyvo-dashboard.html from it.
//
//   node scripts/kyvo-dashboard.mjs merge data/kyvo_pulls/<date>.json
//   node scripts/kyvo-dashboard.mjs build
//
// The pull file is written by Claude from Metricool and Klaviyo connector
// calls (see scripts/KYVO_REFRESH.md). This script never invents a value:
// anything a source did not return stays absent and renders as "no data".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data', 'kyvo_metrics.json');
const OUT = path.join(ROOT, 'kyvo-dashboard.html');

const PLATFORMS = ['instagram', 'tiktok', 'facebook'];
const NAME = { instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook' };
const ABBR = { instagram: 'IG', tiktok: 'TT', facebook: 'FB' };
const COLOR = { instagram: '#1F3A2E', tiktok: '#555555', facebook: '#8C8C8C' };
const WEEKS_SHOWN = 12;
const TOP_POST_DAYS = 14;

const CONFIG = {
  brand: 'KYVO',
  timezone: 'America/New_York',
  metricool_brand_id: 6938732,
  goals: { clubhouse_members: 1000, instagram_followers: 5000 },
  klaviyo: { list_id: 'QW44K9', list_name: 'The Clubhouse, named Early Access - Lander until Dec 2026', signup_metric_id: 'XirFqY' },
  metric_ids: {
    instagram: {
      followers: 'IGEV01', views: 'IGEV05', posts: 'IGEV37',
      post_fields: 'IGRE02 IGRE03 IGRE23 IGRE10 IGRE07 IGRE06 (reels); IGPO02 IGPO03 IGPO28 IGPO13 IGPO08 IGPO06 (feed posts)',
    },
    tiktok: {
      followers: 'TKEV07', views: 'TKEV02', posts: 'TKEV01',
      post_fields: 'TKPO02 TKPO05 TKPO07 TKPO08 TKPO09 TKPO03',
    },
    facebook: {
      followers: 'FBEV17', views: 'FBEV49', posts: 'FBEV33',
      post_fields: 'FBRE02 FBRE05 FBRE10 FBRE08 FBRE06 (reels); FBPO02 FBPO03 FBPO11 FBPO13 FBPO08 FBPO06 (feed posts)',
    },
  },
  // Days before a platform was connected to Metricool are dropped on merge.
  connected_on: { tiktok: '2026-11-27' },
};

// ---------- date helpers (calendar dates as YYYY-MM-DD strings) ----------
const toDate = (s) => new Date(s + 'T00:00:00Z');
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const mondayOf = (s) => addDays(s, -((toDate(s).getUTCDay() + 6) % 7));
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (s) => `${MONTHS[+s.slice(5, 7) - 1]} ${+s.slice(8, 10)}`;
const fmtDayY = (s) => `${fmtDay(s)}, ${s.slice(0, 4)}`;
const fmtRange = (a, b) => (a === b ? fmtDayY(a) : a.slice(0, 4) === b.slice(0, 4) ? `${fmtDay(a)} – ${fmtDayY(b)}` : `${fmtDayY(a)} – ${fmtDayY(b)}`);
const compact = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

// ---------- merge ----------
function emptyStore() {
  const platforms = {};
  for (const p of PLATFORMS) platforms[p] = { daily: {}, posts: {} };
  return { meta: {}, clubhouse: { total_snapshots: {}, new_by_day: {} }, platforms };
}

function merge(pullPath) {
  const pull = JSON.parse(fs.readFileSync(pullPath, 'utf8'));
  const store = fs.existsSync(DATA) ? JSON.parse(fs.readFileSync(DATA, 'utf8')) : emptyStore();
  const warnings = [];
  const pulledDay = pull.pulled_at.slice(0, 10);
  const added = { days: 0, posts: 0 };

  // Klaviyo: one count per consecutive Eastern day. The first bucket is
  // dropped because the query filter is in UTC and only partly covers it.
  if (pull.klaviyo) {
    const k = pull.klaviyo;
    const last = addDays(k.first_bucket, k.counts.length - 1);
    if (last !== k.last_bucket) throw new Error(`Klaviyo: ${k.counts.length} counts from ${k.first_bucket} end on ${last}, expected ${k.last_bucket}`);
    k.counts.forEach((c, i) => {
      if (i === 0) return;
      const day = addDays(k.first_bucket, i);
      if (day > pulledDay) return; // the filter runs past today; a future bucket is not a real zero
      if (!(day in store.clubhouse.new_by_day)) added.days++;
      store.clubhouse.new_by_day[day] = c;
    });
    if (k.profile_count !== null && k.profile_count !== undefined) store.clubhouse.total_snapshots[pulledDay] = k.profile_count;
  }

  for (const p of PLATFORMS) {
    const src = pull.metricool?.[p];
    if (!src) continue;
    const target = store.platforms[p];
    for (const [key, block] of Object.entries(src)) {
      if (key.startsWith('evolution')) {
        const di = block.columns.indexOf('date');
        for (const row of block.rows) {
          const day = compact(row[di]);
          if (CONFIG.connected_on[p] && day < CONFIG.connected_on[p]) continue;
          const rec = (target.daily[day] ||= {});
          block.columns.forEach((col, i) => {
            if (col === 'date') return;
            const v = num(row[i]);
            if (v !== null) rec[col] = v; // a null never overwrites a stored value
          });
        }
      } else if (key.startsWith('posts')) {
        for (const row of block.rows) {
          const o = Object.fromEntries(block.columns.map((c, i) => [c, row[i]]));
          if (!(o.url in target.posts)) added.posts++;
          target.posts[o.url] = {
            published: `${compact(o.published)}T${o.published.slice(8, 10)}:${o.published.slice(10, 12)}:${o.published.slice(12, 14)}`,
            caption_prefix: o.caption_prefix || target.posts[o.url]?.caption_prefix || '',
            views: num(o.views), likes: num(o.likes), comments: num(o.comments),
            url: o.url, fetched_at: pull.pulled_at,
          };
        }
      }
    }
    // Cross-checks between the per-post list and the daily series in this pull.
    const postRows = Object.entries(src).filter(([k]) => k.startsWith('posts')).flatMap(([, b]) => b.rows.map((r) => Object.fromEntries(b.columns.map((c, i) => [c, r[i]]))));
    if (postRows.length) {
      const byDay = {};
      for (const o of postRows) { const d = compact(o.published); (byDay[d] ||= { n: 0, views: 0 }); byDay[d].n++; byDay[d].views += Number(o.views); }
      for (const [d, agg] of Object.entries(byDay)) {
        const rec = target.daily[d] || {};
        if (rec.posts != null && rec.posts !== agg.n) warnings.push(`${NAME[p]} ${d}: daily series says ${rec.posts} posts, post list has ${agg.n}`);
        if (p === 'tiktok' && rec.views != null && rec.views !== agg.views) warnings.push(`TikTok ${d}: daily views ${rec.views} != sum of post views ${agg.views}`);
      }
    }
  }

  store.meta = { ...CONFIG, as_of: pull.pulled_at, runs: [...(store.meta.runs || []), { pulled_at: pull.pulled_at, file: path.relative(ROOT, path.resolve(pullPath)) }] };
  for (const p of PLATFORMS) store.platforms[p].daily = Object.fromEntries(Object.entries(store.platforms[p].daily).sort());
  store.clubhouse.new_by_day = Object.fromEntries(Object.entries(store.clubhouse.new_by_day).sort());
  fs.writeFileSync(DATA, JSON.stringify(store, null, 1) + '\n');
  console.log(`Merged ${pullPath}: ${added.days} new Klaviyo days, ${added.posts} new posts. as_of ${pull.pulled_at}`);
  for (const p of PLATFORMS) { const ds = Object.keys(store.platforms[p].daily); console.log(`  ${NAME[p]}: ${ds.length} days stored${ds.length ? `, ${ds[0]} to ${ds.at(-1)}` : ''}`); }
  if (warnings.length) { console.log('Cross-check warnings:'); warnings.forEach((w) => console.log('  - ' + w)); }
}

// ---------- model ----------
function buildModel(store) {
  const asOf = store.meta.as_of;
  const today = asOf.slice(0, 10);
  const curStart = mondayOf(today);
  const weeks = [];
  for (let i = WEEKS_SHOWN - 1; i >= 0; i--) {
    const start = addDays(curStart, -7 * i);
    weeks.push({ start, end: addDays(start, 6), partial: i === 0 });
  }
  const daysOf = (w) => Array.from({ length: 7 }, (_, i) => addDays(w.start, i)).filter((d) => d <= today);
  const sumOf = (get, days) => {
    let total = 0, n = 0, last = null, first = null;
    for (const d of days) { const v = get(d); if (v != null) { total += v; n++; last = d; first ??= d; } }
    return n ? { value: total, days: n, first, last } : null;
  };
  const lastOf = (get, days) => { for (const d of [...days].reverse()) { const v = get(d); if (v != null) return { value: v, date: d }; } return null; };

  const getter = (p, field) => (d) => store.platforms[p].daily[d]?.[field] ?? null;
  const signupOn = (d) => store.clubhouse.new_by_day[d] ?? null;

  // Weekly series
  const weekly = weeks.map((w) => {
    const days = daysOf(w);
    const row = { ...w, signups: sumOf(signupOn, days), p: {} };
    for (const p of PLATFORMS) {
      row.p[p] = { views: sumOf(getter(p, 'views'), days), posts: sumOf(getter(p, 'posts'), days), followers: lastOf(getter(p, 'followers'), days) };
    }
    return row;
  });
  const priorWeekFollowers = (p, idx) => {
    if (idx > 0) return weekly[idx - 1].p[p].followers;
    const s = addDays(weeks[0].start, -7);
    return lastOf(getter(p, 'followers'), Array.from({ length: 7 }, (_, i) => addDays(s, i)));
  };

  // Funnel
  const funnel = weekly.map((w, idx) => {
    const vp = PLATFORMS.filter((p) => w.p[p].views);
    const views = vp.length ? vp.reduce((a, p) => a + w.p[p].views.value, 0) : null;
    const fp = PLATFORMS.filter((p) => w.p[p].views && w.p[p].followers && priorWeekFollowers(p, idx));
    const gained = fp.length ? fp.reduce((a, p) => a + (w.p[p].followers.value - priorWeekFollowers(p, idx).value), 0) : null;
    const fviews = fp.length ? fp.reduce((a, p) => a + w.p[p].views.value, 0) : null;
    return {
      views, viewPlatforms: vp,
      signups: w.signups?.value ?? null,
      signupsPer10k: w.signups && views ? (w.signups.value / views) * 10000 : null,
      gained, followerPlatforms: fp,
      followersPer10k: gained !== null && fviews ? (gained / fviews) * 10000 : null,
    };
  });

  // Clubhouse block
  const snaps = Object.entries(store.clubhouse.total_snapshots).sort();
  const cur = weekly.at(-1), prev = weekly.at(-2);
  const clubhouse = {
    total: snaps.length ? { value: snaps.at(-1)[1], date: snaps.at(-1)[0] } : null,
    thisWeek: cur.signups, lastWeek: prev.signups,
    thisRange: [cur.start, today], lastRange: [prev.start, prev.end],
    goal: store.meta.goals.clubhouse_members,
  };

  // Followers block
  const lookupBack = (p, date) => { for (let k = 0; k <= 6; k++) { const d = addDays(date, -k); const v = getter(p, 'followers')(d); if (v != null) return { value: v, date: d }; } return null; };
  const followers = {};
  for (const p of PLATFORMS) {
    const allDays = Object.keys(store.platforms[p].daily);
    const current = lastOf(getter(p, 'followers'), allDays);
    let week = null, four = null;
    if (current) {
      const wb = current.date >= curStart ? lookupBack(p, addDays(curStart, -1)) : null;
      if (wb) week = { delta: current.value - wb.value, from: wb.date, to: current.date };
      const fb = lookupBack(p, addDays(current.date, -28));
      if (fb) four = { delta: current.value - fb.value, from: fb.date, to: current.date };
    }
    followers[p] = { current, week, four };
  }

  // Views block: this week so far vs the same days last week, plus last week in full
  const views = {};
  for (const p of PLATFORMS) {
    const tw = cur.p[p].views;
    let same = null, n = 0;
    if (tw) {
      n = daysBetween(cur.start, tw.last) + 1;
      same = sumOf(getter(p, 'views'), Array.from({ length: n }, (_, i) => addDays(prev.start, i)));
    }
    views[p] = {
      thisWeek: tw, thisRange: tw ? [cur.start, tw.last] : null, spanDays: n,
      sameDays: same, sameRange: tw ? [prev.start, addDays(prev.start, n - 1)] : null,
      lastWeek: prev.p[p].views, lastRange: [prev.start, prev.end],
    };
  }

  // Top posts
  const topFrom = addDays(today, -(TOP_POST_DAYS - 1));
  const top = {};
  for (const p of PLATFORMS) {
    const all = Object.values(store.platforms[p].posts).filter((x) => x.published.slice(0, 10) >= topFrom && x.published.slice(0, 10) <= today);
    top[p] = { count: all.length, rows: all.filter((x) => x.views != null).sort((a, b) => b.views - a.views).slice(0, 5) };
  }

  return { asOf, today, weeks, weekly, funnel, clubhouse, followers, views, top, topRange: [topFrom, today], goals: store.meta.goals };
}

// ---------- render ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ND = '<span class="nd">no data</span>';
const int = (v) => (v == null ? ND : Math.round(v).toLocaleString('en-US'));
const dec = (v) => (v == null ? ND : (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const signed = (v, fmt = (x) => Math.round(x).toLocaleString('en-US')) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v));
const delta = (v, extra = '') => (v == null ? ND : `<span class="delta ${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${signed(v)}${extra}</span>`);
const rng = (r) => (r ? fmtRange(r[0], r[1]) : '');
const cap = (t) => `<div class="cap">${t}</div>`;
const bar = (value, goal, label) => {
  if (value == null) return `<div class="cap">${label}: ${ND}</div>`;
  const pct = Math.min(100, (value / goal) * 100);
  return `<div class="bar" role="img" aria-label="${esc(label)}"><div class="fill" style="width:${pct.toFixed(1)}%"></div></div>
  <div class="cap">${int(value)} of ${int(goal)} (${pct.toFixed(1)}%). ${int(goal - value)} to go.</div>`;
};

function render(m) {
  const cur = m.weekly.at(-1);
  const asOfD = new Date(m.asOf);
  const asOfTxt = asOfD.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
  const c = m.clubhouse;

  const clubhouse = `
<section class="block hero">
  <h2>Clubhouse</h2>
  <div class="herogrid">
    <div class="big">
      <div class="lbl">Total members</div>
      <div class="n1">${c.total ? int(c.total.value) : ND}</div>
      ${cap(c.total ? `Klaviyo list count as of ${fmtDayY(c.total.date)}` : '')}
    </div>
    <div>
      <div class="lbl">New this week <span class="tag">partial</span></div>
      <div class="n2">${c.thisWeek ? int(c.thisWeek.value) : ND}</div>
      ${cap(rng(c.thisRange))}
    </div>
    <div>
      <div class="lbl">New last week</div>
      <div class="n2">${c.lastWeek ? int(c.lastWeek.value) : ND}</div>
      ${cap(rng(c.lastRange))}
    </div>
  </div>
  ${bar(c.total?.value, c.goal, `Progress to ${c.goal.toLocaleString('en-US')} members`)}
</section>`;

  const followers = `
<section class="block">
  <h2>Followers</h2>
  <div class="cards">
  ${PLATFORMS.map((p) => {
    const f = m.followers[p];
    return `<div class="card">
      <div class="lbl">${NAME[p]}</div>
      <div class="n2">${f.current ? int(f.current.value) : ND}</div>
      ${cap(f.current ? `as of ${fmtDayY(f.current.date)}` : '')}
      <div class="row"><span>This week</span>${f.week ? delta(f.week.delta) : ND}</div>
      ${cap(f.week ? rng([f.week.from, f.week.to]) : `needs a count on or near ${fmtDay(addDays(cur.start, -1))}`)}
      <div class="row"><span>4 weeks</span>${f.four ? delta(f.four.delta) : ND}</div>
      ${cap(f.four ? rng([f.four.from, f.four.to]) : (f.current ? `no count near ${fmtDayY(addDays(f.current.date, -28))}` : ''))}
      ${p === 'instagram' ? bar(f.current?.value, m.goals.instagram_followers, `Progress to ${m.goals.instagram_followers.toLocaleString('en-US')} Instagram followers`) : ''}
    </div>`;
  }).join('')}
  </div>
</section>`;

  const views = `
<section class="block">
  <h2>Views</h2>
  <div class="cards">
  ${PLATFORMS.map((p) => {
    const v = m.views[p];
    const full = v.thisWeek && v.sameDays && v.sameDays.days === v.spanDays && v.thisWeek.days === v.spanDays;
    const d = full ? v.thisWeek.value - v.sameDays.value : null;
    const pct = d != null && v.sameDays.value > 0 ? ` (${signed((d / v.sameDays.value) * 100, (x) => x.toFixed(1))}%)` : '';
    const cov = (s, n) => (s && s.days < n ? `, ${s.days} of ${n} days reported` : '');
    return `<div class="card">
      <div class="lbl">${NAME[p]}</div>
      <div class="row"><span>This week <span class="tag">partial</span></span><b>${v.thisWeek ? int(v.thisWeek.value) : ND}</b></div>
      ${cap(v.thisWeek ? rng(v.thisRange) + cov(v.thisWeek, v.spanDays) : rng([cur.start, m.today]))}
      <div class="row"><span>Last week, same days</span><b>${v.thisWeek ? (v.sameDays ? int(v.sameDays.value) : ND) : ND}</b></div>
      ${cap(v.sameRange ? rng(v.sameRange) + cov(v.sameDays, v.spanDays) : '')}
      <div class="row"><span>Change, same days</span>${d != null ? delta(d, pct) : ND}</div>
      ${d == null && v.thisWeek ? cap('needs every day reported in both ranges') : ''}
      <div class="row"><span>Last week, full</span><b>${v.lastWeek ? int(v.lastWeek.value) : ND}</b></div>
      ${cap(rng(v.lastRange) + cov(v.lastWeek, 7))}
    </div>`;
  }).join('')}
  </div>
  <p class="note">Instagram: account views, all formats. Facebook: page media views. TikTok: views to date on videos published on each day, because Metricool returned no daily video-view series for TikTok.</p>
</section>`;

  const wkLabel = (w) => `${fmtDay(w.start)}${w.partial ? '*' : ''}`;
  const plats = (list) => `<span class="sub">${list.map((p) => ABBR[p]).join(' ')}</span>`;
  const funnel = `
<section class="block">
  <h2>Funnel efficiency</h2>
  <p class="note"><b>Correlation, not attribution.</b> Signups cannot be tied to one platform, so each week's signups and follower change are set against that week's combined views.</p>
  <div class="scroll"><table>
    <thead><tr><th>Week of</th><th>Views</th><th>Signups</th><th>Signups per 10k views</th><th>New followers</th><th>Followers per 10k views</th></tr></thead>
    <tbody>
    ${m.weekly.map((w, i) => {
      const f = m.funnel[i];
      return `<tr><td>${wkLabel(w)}</td><td>${int(f.views)}${f.views != null ? plats(f.viewPlatforms) : ''}</td><td>${int(f.signups)}</td><td>${dec(f.signupsPer10k)}</td><td>${f.gained == null ? ND : delta(f.gained)}${f.gained != null ? plats(f.followerPlatforms) : ''}</td><td>${dec(f.followersPer10k)}</td></tr>`;
    }).reverse().join('')}
    </tbody>
  </table></div>
  ${cap(`Weeks run Monday to Sunday, Eastern. ${fmtRange(m.weeks[0].start, m.today)}. * partial week, ${fmtRange(cur.start, m.today)}. IG, TT, FB mark the platforms with data in that week. New followers counts only platforms with a follower count in both that week and the week before; the per-10k figure uses the views of those same platforms.`)}
</section>`;

  const chartRange = `Weekly, ${fmtRange(m.weeks[0].start, m.today)}. Last point is the partial week of ${fmtDay(cur.start)}.`;
  const trends = `
<section class="block">
  <h2>Trends</h2>
  <h3>New Clubhouse signups per week</h3>
  ${cap(chartRange)}
  <div class="chart"><canvas id="c-signups"></canvas></div>

  <h3>Followers per platform</h3>
  ${cap(`Last count in each week. ${chartRange} Each platform has its own scale.`)}
  <div class="cards three">
    ${PLATFORMS.map((p) => `<div><div class="lbl">${NAME[p]}</div><div class="chart small"><canvas id="c-fol-${p}"></canvas></div></div>`).join('')}
  </div>

  <h3>Views per platform</h3>
  ${cap(chartRange)}
  <div class="legend">${PLATFORMS.map((p) => `<span><i style="background:${COLOR[p]}"></i>${NAME[p]}</span>`).join('')}</div>
  <div class="chart"><canvas id="c-views"></canvas></div>

  <h3>Posting volume: posts published per week</h3>
  ${cap(`Feed posts plus reels (Instagram, Facebook) and videos (TikTok). ${chartRange}`)}
  <div class="chart"><canvas id="c-posts"></canvas></div>

  <details>
    <summary>Weekly numbers as a table</summary>
    <div class="scroll"><table>
      <thead><tr><th>Week of</th><th>Signups</th>${PLATFORMS.map((p) => `<th>${ABBR[p]} followers</th>`).join('')}${PLATFORMS.map((p) => `<th>${ABBR[p]} views</th>`).join('')}${PLATFORMS.map((p) => `<th>${ABBR[p]} posts</th>`).join('')}</tr></thead>
      <tbody>
      ${m.weekly.map((w) => `<tr><td>${wkLabel(w)}</td><td>${int(w.signups?.value)}</td>${PLATFORMS.map((p) => `<td>${int(w.p[p].followers?.value)}</td>`).join('')}${PLATFORMS.map((p) => `<td>${int(w.p[p].views?.value)}</td>`).join('')}${PLATFORMS.map((p) => `<td>${int(w.p[p].posts?.value)}</td>`).join('')}</tr>`).reverse().join('')}
      </tbody>
    </table></div>
    ${cap('* partial week. Followers: last count reported in the week. Views and posts: sum of the days reported in the week.')}
  </details>
</section>`;

  const top = `
<section class="block">
  <h2>Top posts</h2>
  ${cap(`5 highest-view posts per platform published ${rng(m.topRange)}. Counts as of ${asOfTxt}.`)}
  ${PLATFORMS.map((p) => {
    const t = m.top[p];
    return `<h3>${NAME[p]}</h3>
    ${t.rows.length ? `<ol class="posts">${t.rows.map((x) => {
      const text = x.caption_prefix.replace(/\s+/g, ' ').trim();
      const short = text.length > 60 ? text.slice(0, 60) + '…' : text;
      return `<li><div class="ptitle">${esc(short)}</div>
        <div class="pmeta"><span>${fmtDay(x.published.slice(0, 10))}</span><span><b>${int(x.views)}</b> views</span><span>${int(x.likes)} likes</span><span>${int(x.comments)} comments</span><a href="${esc(x.url)}" target="_blank" rel="noopener">Link</a></div></li>`;
    }).join('')}</ol>${cap(`${t.count} posts returned for this window.`)}` : `<p>${ND}</p>`}`;
  }).join('')}
</section>`;

  const ids = m.metricIds;
  const sources = `
<section class="block src">
  <h2>Sources</h2>
  <p>Metricool brand ${m.brandId}, days as Metricool reports them for the brand timezone (America/New_York). Followers / views / posts: Instagram ${ids.instagram.followers} / ${ids.instagram.views} / ${ids.instagram.posts}; TikTok ${ids.tiktok.followers} / ${ids.tiktok.views} / ${ids.tiktok.posts}; Facebook ${ids.facebook.followers} / ${ids.facebook.views} / ${ids.facebook.posts}. TikTok was connected Nov 27, 2026; there is nothing earlier.</p>
  <p>Klaviyo list ${m.klaviyo.list_id} (${esc(m.klaviyo.list_name)}): total is the list profile count; new signups are Subscribed to List events (metric ${m.klaviyo.signup_metric_id}) for that list, per Eastern day.</p>
  <p>Facebook reel comments and Instagram and Facebook feed posts were not returned by Metricool for the top-posts window.</p>
</section>`;

  const chartData = {
    labels: m.weekly.map(wkLabel),
    signups: m.weekly.map((w) => w.signups?.value ?? null),
    platforms: PLATFORMS.map((p) => ({
      key: p, name: NAME[p], color: COLOR[p],
      followers: m.weekly.map((w) => w.p[p].followers?.value ?? null),
      views: m.weekly.map((w) => w.p[p].views?.value ?? null),
      posts: m.weekly.map((w) => w.p[p].posts?.value ?? null),
    })),
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KYVO, week of ${fmtDayY(cur.start)}</title>
<style>
:root{--bg:#F4F1EA;--ink:#1F3A2E;--muted:#5d6b63;--line:#d9d4c7;--up:#1a7f37;--down:#b42318}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:980px;margin:0 auto;padding:20px 16px 48px}
header h1{font-size:28px;margin:0;line-height:1.2}
header p{margin:4px 0 0;color:var(--muted);font-size:14px}
h2{font-size:14px;letter-spacing:.08em;text-transform:uppercase;margin:0 0 12px}
h3{font-size:16px;margin:24px 0 2px}
.block{border-top:2px solid var(--ink);padding:16px 0 8px;margin-top:24px}
.lbl{font-size:14px;font-weight:600}
.cap{font-size:12px;color:var(--muted);margin:2px 0 8px}
.note{font-size:13px;margin:8px 0}
.nd{color:var(--muted);font-style:italic;font-weight:400}
.tag{font-size:11px;font-weight:600;border:1px solid var(--ink);border-radius:3px;padding:0 4px;margin-left:4px;text-transform:uppercase;letter-spacing:.04em}
.n1{font-size:72px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
.n2{font-size:36px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}
.herogrid{display:grid;grid-template-columns:2fr 1fr 1fr;gap:16px;align-items:end;margin-bottom:8px}
.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.card{border:1px solid var(--line);border-radius:6px;padding:12px}
.row{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:14px;margin-top:6px;font-variant-numeric:tabular-nums}
.row b,.delta{font-size:16px;font-weight:700}
.delta.up{color:var(--up)}.delta.down{color:var(--down)}
.bar{height:14px;border:1px solid var(--ink);border-radius:7px;overflow:hidden;margin-top:10px}
.bar .fill{height:100%;background:var(--ink)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th:first-child,td:first-child{text-align:left;white-space:nowrap}
th{font-weight:600;font-size:12px}
.sub{display:block;font-size:10px;color:var(--muted);letter-spacing:.04em}
.chart{position:relative;height:240px;margin-bottom:8px}
.chart.small{height:170px}
.legend{display:flex;gap:16px;font-size:13px;margin:4px 0}
.legend i{display:inline-block;width:12px;height:12px;border-radius:2px;margin-right:6px;vertical-align:-1px}
details{margin-top:16px}summary{cursor:pointer;font-size:14px;font-weight:600}
.posts{list-style:decimal;padding-left:22px;margin:6px 0}
.posts li{padding:6px 0;border-bottom:1px solid var(--line)}
.ptitle{font-size:14px}
.pmeta{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}
.pmeta b{color:var(--ink)}
a{color:var(--ink)}
.src p{font-size:12px;color:var(--muted);margin:0 0 6px}
@media (max-width:699px){
  .herogrid,.cards{grid-template-columns:1fr}
  .n1{font-size:60px}
  header h1{font-size:24px}
  table{font-size:12px}th,td{padding:5px 4px}
}
</style>
</head>
<body>
<main>
<header>
  <h1>KYVO, week of ${fmtDayY(cur.start)}</h1>
  <p>Data as of ${asOfTxt}. Week runs ${fmtRange(cur.start, cur.end)}, Monday to Sunday, Eastern. Current week is partial.</p>
</header>
${clubhouse}
${followers}
${views}
${funnel}
${trends}
${top}
${sources}
</main>
<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>
<script>
(function(){
  var D = ${JSON.stringify(chartData).replace(/</g, '\\u003c')};
  if (!window.Chart) { document.querySelectorAll('.chart').forEach(function(el){ el.style.height='auto'; el.innerHTML='<p class="cap">Chart library did not load. The weekly table below has the same numbers.</p>'; }); return; }
  var INK='#1F3A2E', GRID='#d9d4c7', MUTED='#5d6b63', last=D.labels.length-1;
  Chart.defaults.font.family='system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
  Chart.defaults.font.size=12; Chart.defaults.color=MUTED;
  var fmt=function(v){return v==null?'no data':Number(v).toLocaleString('en-US');};
  var SHAPES={instagram:'circle',tiktok:'triangle',facebook:'rect'};
  function line(name,data,color,shape){
    return {label:name,data:data,borderColor:color,backgroundColor:color,borderWidth:2,tension:0,spanGaps:false,
      pointStyle:shape||'circle',pointRadius:function(c){return c.dataIndex===last?5:3;},pointHoverRadius:6,
      pointBackgroundColor:function(c){return c.dataIndex===last?'#F4F1EA':color;},pointBorderColor:color,pointBorderWidth:2,
      segment:{borderDash:function(c){return c.p1DataIndex===last?[4,4]:undefined;}}};
  }
  function opts(zero){
    return {responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:false},tooltip:{callbacks:{title:function(i){return 'Week of '+i[0].label.replace('*',' (partial)');},label:function(c){return c.dataset.label+': '+fmt(c.parsed.y);}}}},
      scales:{x:{grid:{display:false},border:{color:GRID},ticks:{maxRotation:0,autoSkipPadding:12}},
              y:{beginAtZero:zero,grid:{color:GRID},border:{display:false},ticks:{precision:0,callback:function(v){return Number(v).toLocaleString('en-US');}}}}};
  }
  function make(id,type,datasets,zero){ new Chart(document.getElementById(id),{type:type,data:{labels:D.labels,datasets:datasets},options:opts(zero)}); }
  make('c-signups','line',[line('New signups',D.signups,INK)],true);
  D.platforms.forEach(function(p){ make('c-fol-'+p.key,'line',[line(p.name+' followers',p.followers,p.color,SHAPES[p.key])],false); });
  make('c-views','line',D.platforms.map(function(p){return line(p.name,p.views,p.color,SHAPES[p.key]);}),true);
  make('c-posts','bar',D.platforms.map(function(p){return {label:p.name,data:p.posts,backgroundColor:p.color,borderColor:'#F4F1EA',borderWidth:1,borderRadius:2,categoryPercentage:.8,barPercentage:.95};}),true);
})();
</script>
</body>
</html>
`;
}

function build() {
  const store = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const m = buildModel(store);
  m.metricIds = store.meta.metric_ids; m.brandId = store.meta.metricool_brand_id; m.klaviyo = store.meta.klaviyo;
  fs.writeFileSync(OUT, render(m));
  // Headline numbers, printed so they can be checked against fresh tool calls.
  const h = { as_of: m.asOf, week: [m.weeks.at(-1).start, m.today], clubhouse_total: m.clubhouse.total, new_this_week: m.clubhouse.thisWeek?.value ?? null, new_last_week: m.clubhouse.lastWeek?.value ?? null, followers: {}, views_this_week: {}, views_last_week: {} };
  for (const p of PLATFORMS) { h.followers[p] = m.followers[p].current; h.views_this_week[p] = m.views[p].thisWeek; h.views_last_week[p] = m.views[p].lastWeek; }
  console.log(`Wrote ${path.relative(ROOT, OUT)}`);
  console.log(JSON.stringify(h, null, 1));
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'merge' && arg) merge(arg);
else if (cmd === 'build') build();
else { console.error('usage: kyvo-dashboard.mjs merge <pull.json> | build'); process.exit(1); }
