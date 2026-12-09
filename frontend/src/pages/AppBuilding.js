import React, { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import PageHeader from '../components/ui/PageHeader';
import {
  AB_NAV, AB_SECTION_INFO, AB_FRESHNESS, AB_HIGHLIGHTS, AB_NICHES, AB_NEW_APPS, AB_NEW_APPS_TOTAL,
  AB_VIDEOS, AB_PULSE_TABS, AB_PULSE_KPIS, AB_LAUNCHES, AB_BURST, AB_NEW_THIS_WEEK, AB_LAUNCH_FEED,
  AB_BUILD_KPIS, AB_BUILD_TABS, AB_BUILD_NICHES, AB_MY_APPS,
  AV_QUICK, AV_KPIS, AV_TOPICS, AV_COUNTRIES, AV_ADS,
  MI_CLONE, MI_BEST, MI_COUNTRIES, MI_TOPICS,
  TA_TABS, TA_COUNTRIES, TA_ADS,
  AT_ADVERTISERS, AT_APPS, AT_TEXTS, CL_ROWS, CE_GROUPS,
  ADV_KPIS, ADV_ROWS, BA_KPIS, BA_APPS, WS_ROWS, OA_ROWS,
  SC_KPIS, SC_ROWS, CR_KPIS, CR_ROWS,
  AB_COUNTRIES, AB_TOPICS, AB_STORE_REMOVED, AB_STORE_BACK, AB_ADS_STOPPED,
} from '../mocks/appBuildingData';
import './AppBuilding.css';

const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const SLUGS = AB_NAV.flatMap((g) => g.items.map(([id]) => id));

function AppIcon({ color, label }) {
  return <span className="ab-appicon" style={{ background: color }} aria-hidden>{String(label || '?').charAt(0)}</span>;
}
function IdeaBtn({ label, onIdea, ideas }) {
  const on = ideas.some((i) => i.name === label);
  return (
    <button type="button" className={`ab-idea${on ? ' is-on' : ''}`} onClick={() => onIdea(label)} aria-pressed={on}>
      {on ? '★ Saved' : '☆ Idea'}
    </button>
  );
}
function Card({ title, sub, action, children, className = '' }) {
  return (
    <section className={`ab-card ${className}`}>
      <div className="ab-card-head">
        <div>
          <h3 className="ab-card-title">{title}</h3>
          {sub ? <p className="ab-card-sub">{sub}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function VideoCard({ v, onIdea, ideas, isNew }) {
  return (
    <article className="ab-video">
      <div className="ab-thumb" style={{ background: v.color }}>
        <span className="ab-pill ab-pill--video">video</span>
        {isNew ? <span className="ab-pill ab-pill--new">NEW</span> : null}
        {v.winner ? <span className="ab-pill ab-pill--winner">🏆 Winner</span> : null}
        <span className="ab-play" aria-hidden>▶</span>
        <span className="ab-age">{v.age}</span>
        <span className="ab-views">▶ {v.views}</span>
      </div>
      <div className="ab-video-body">
        <div className="ab-video-app"><AppIcon color={v.color} label={v.app} /><div><span className="ab-link-text">{v.app}</span><div className="ab-muted">{v.adv} · Google</div></div></div>
        <strong>{v.title}</strong>
        {v.copy ? <p className="ab-muted">{v.copy}</p> : null}
        <div className="ab-chips">
          {v.tag ? <span className="ab-chip">{v.tag}</span> : null}
          {v.cat ? <span className="ab-chip">{v.cat}</span> : null}
          {v.cc.map((c) => <span key={c} className="ab-chip">{c}</span>)}
          <span className="ab-chip">{v.gain}</span>
          {v.used ? <span className="ab-chip">{v.used}</span> : null}
          {v.variants ? <span className="ab-chip">{v.variants} variants</span> : null}
        </div>
      </div>
      <footer className="ab-video-foot">
        <span><span className={v.live.startsWith('Live') ? 'ab-live' : 'ab-ended'}>{v.live.split(' · ')[0]}</span> · {v.live.split(' · ')[1]}</span>
        <span className="ab-muted">YT · Store · ATC</span>
        <IdeaBtn label={v.title} onIdea={onIdea} ideas={ideas} />
      </footer>
    </article>
  );
}

function RdBoard({ q, onIdea, ideas, onNiche, niche }) {
  const [days, setDays] = useState(14);
  const [showAll, setShowAll] = useState(false);
  const niches = AB_NICHES.filter((n) => !q || n.name.toLowerCase().includes(q));
  const apps = AB_NEW_APPS
    .filter((a) => (!q || `${a.name} ${a.adv}`.toLowerCase().includes(q)) && (!niche || a.name.toLowerCase().includes(niche.toLowerCase())))
    .slice(0, days === 7 ? 6 : 10);
  const vids = AB_VIDEOS.filter((v) => !q || `${v.title} ${v.app}`.toLowerCase().includes(q));
  return (
    <>
      <p className="ab-note"><strong>How fresh is this?</strong>{AB_FRESHNESS.replace('How fresh is this?', '')}</p>
      <div className="ab-highlights">
        {AB_HIGHLIGHTS.map((h) => (
          <div key={h.k} className="ab-highlight">
            <span className="ab-eyebrow">{h.k}</span>
            <strong>{h.t}</strong>
            <span className="ab-muted">{h.s}</span>
          </div>
        ))}
      </div>

      <Card
        title="Hot niches"
        sub="A word many competitor app names share. Click one — every part below then shows only that niche."
        action={<button type="button" className="ab-link" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show less' : 'See all →'}</button>}
      >
        <div className="ab-niche-grid">
          {(showAll ? niches : niches.slice(0, 14)).map((n) => (
            <div
              key={n.name}
              className={`ab-niche${niche === n.name ? ' is-active' : ''}`}
              role="button" tabIndex={0}
              onClick={() => onNiche(niche === n.name ? '' : n.name)}
              onKeyDown={(e) => { if (e.key === 'Enter') onNiche(niche === n.name ? '' : n.name); }}
            >
              <div className="ab-niche-top"><strong>{n.name}</strong><span className="ab-niche-score">{n.score}</span></div>
              <div className="ab-bar"><span style={{ width: `${n.score}%` }} /></div>
              <p>{n.apps} apps · <span className="ab-crowded">Crowded</span></p>
              <p>{n.fresh} new apps started advertising in 14 days</p>
              <span onClick={(e) => e.stopPropagation()}><IdeaBtn label={n.name} onIdea={onIdea} ideas={ideas} /></span>
            </div>
          ))}
        </div>
      </Card>

      <Card
        title="New apps that started advertising"
        sub="First ad on Google inside the window, still running. The surest sign of what others are building now."
        action={(
          <div className="ab-seg" role="group" aria-label="Window">
            {[7, 14, 30].map((d) => (
              <button key={d} type="button" className={days === d ? 'is-on' : ''} onClick={() => setDays(d)}>{d} days</button>
            ))}
          </div>
        )}
      >
        <div className="ab-table-scroll">
          <table className="ab-table">
            <thead>
              <tr><th /><th>App</th><th>Advertiser</th><th>First ad</th><th className="n">Running ads</th><th className="n">New in 7 d</th><th className="n">Video ads</th><th className="n">Countries</th><th /></tr>
            </thead>
            <tbody>
              {apps.map((a) => (
                <tr key={a.name}>
                  <td><AppIcon color={a.color} label={a.name} /></td>
                  <td><span className="ab-link-text">{a.name}</span><div className="ab-muted">Google Play · {a.cat} · <span className="ab-link-text">store ↗</span></div></td>
                  <td><span className="ab-link-text">{a.adv}</span><div className="ab-muted">{a.tier}</div></td>
                  <td className="mono">{fmtDay(a.first)}</td>
                  <td className="n mono">{a.running}</td>
                  <td className="n mono">{a.new7}</td>
                  <td className="n mono">{a.video}</td>
                  <td className="n mono">{a.countries || '—'}</td>
                  <td className="ab-row-actions"><button type="button" className="ab-idea">Ads</button><IdeaBtn label={a.name} onIdea={onIdea} ideas={ideas} /></td>
                </tr>
              ))}
              {!apps.length && <tr><td colSpan="9" className="ab-empty">No apps match this niche or search.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="ab-muted ab-foot">Showing the {apps.length} biggest of {AB_NEW_APPS_TOTAL}.</p>
      </Card>

      <Card title="Videos gaining views" sub="Competitor videos with the most YouTube views gained in 7 days. Click a card to play it." action={<button type="button" className="ab-link">See all →</button>}>
        <div className="ab-video-grid">
          {vids.map((v) => (
            <VideoCard key={v.title + v.age} v={v} onIdea={onIdea} ideas={ideas} />
          ))}
        </div>
      </Card>

      <Card title="Store changes" sub="Apps of tracked competitors that left the store, came back, or stopped their ads." action={<button type="button" className="ab-link">See all →</button>}>
        <div className="ab-store-cols">
          {[['Removed from the store', AB_STORE_REMOVED], ['Back in the store', AB_STORE_BACK], ['Ads stopped', AB_ADS_STOPPED]].map(([title, rows]) => (
            <div key={title}>
              <h4 className="ab-eyebrow ab-col-title">{title}</h4>
              <ul className="ab-store-list">
                {rows.filter((r) => !q || r.name.toLowerCase().includes(q)).map((r) => (
                  <li key={r.name}><AppIcon color={r.color} label={r.name} /><div><span className="ab-link-text">{r.name}</span><div className="ab-muted">{r.sub}</div></div></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}

function MarketPulse({ onNav, onIdea, ideas }) {
  const [tab, setTab] = useState('Overview');
  const max = Math.max(...AB_LAUNCHES.map((d) => d.video + d.image + d.text));
  const maxC = AB_COUNTRIES[0][2];
  return (
    <>
      <div className="ab-tabs" role="tablist">
        {AB_PULSE_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <PageHeader title="Market Pulse" subtitle="What your 2.5K tracked advertisers are launching on Google right now · updated 14:13 IST">
        <button type="button" className="ab-primary" onClick={() => setTab('Burst board')}>New creatives this week</button>
        <button type="button" className="ab-ghost" onClick={() => onNav('marketing')}>Marketing Intel</button>
      </PageHeader>
      <p className="ab-note ab-note--blue"><strong>Today’s data:</strong> 1.6K / 2.5K tracked advertisers refreshed · last refresh 14:20 IST &nbsp;|&nbsp; Collector is scraping · 840 advertisers left</p>
      <div className="ab-kpis">
        {AB_PULSE_KPIS.map((k) => (
          <div key={k.k} className="ab-kpi">
            <span className="ab-muted">{k.k}</span>
            <strong>{k.v}</strong>
            <span className={k.down ? 'ab-down' : 'ab-muted'}>{k.s}</span>
            {k.mix ? <div className="ab-mixbar"><span style={{ width: `${k.mix[0]}%` }} /><span className="b" style={{ width: `${k.mix[1]}%` }} /><span className="c" style={{ width: `${k.mix[2]}%` }} /></div> : null}
          </div>
        ))}
      </div>

      <Card title="Creative launches per day" sub="last 30 days (IST)">
        <div className="ab-launch-chart">
          {AB_LAUNCHES.map((d) => {
            const tot = d.video + d.image + d.text;
            return (
              <button key={+d.date} type="button" className={`ab-lbar${d.partial ? ' is-partial' : ''}`} style={{ height: `${(tot / max) * 100}%` }} title={`${d.date.toDateString()}: ${tot} (video ${d.video}, image ${d.image}, text ${d.text})`}>
                <span className="t" style={{ flex: d.text }} /><span className="i" style={{ flex: d.image }} /><span className="v" style={{ flex: d.video }} />
              </button>
            );
          })}
        </div>
        <div className="ab-axis" aria-hidden>
          {AB_LAUNCHES.map((d, i) => <span key={+d.date}>{i % 5 === 4 ? d.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''}</span>)}
        </div>
        <p className="ab-legend"><i className="v" /> Video <i className="i" /> Image <i className="t" /> Text · lighter bars = last 2 days, still filling in · click a bar to open that day</p>
      </Card>

      <div className="ab-two">
        <Card title="Burst board" sub="most new creatives in 7 days" action={<span><button type="button" className="ab-link">top 15</button> · <button type="button" className="ab-link">See all</button></span>}>
          <ol className="ab-rank">
            {AB_BURST.map((b, i) => (
              <li key={b.name}>
                <span className="ab-muted">{i + 1}</span><AppIcon color={b.color} label={b.name} />
                <div><strong>{b.name}</strong><div className="ab-muted">{b.sub}</div></div>
                <span className="mono">{b.n}</span>
                <span className={b.delta < 0 ? 'ab-down' : 'ab-up'}>{b.delta < 0 ? '▼' : '▲'} {b.delta > 0 ? '+' : ''}{b.delta}%</span>
              </li>
            ))}
          </ol>
        </Card>
        <Card title="New apps this week" action={<button type="button" className="ab-link">all</button>}>
          <ol className="ab-rank ab-rank--plain">
            {AB_NEW_THIS_WEEK.map((a) => (
              <li key={a.name}>
                <AppIcon color={a.color} label={a.name} />
                <div><strong>{a.name}</strong><div className="ab-muted">{a.adv} · first ad {a.first}</div></div>
                <span className="mono">{a.ads} ads</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <Card title="Launch feed" sub="first shown in the last 3 days" action={<button type="button" className="ab-link">See all</button>}>
        <div className="ab-video-grid">
          {AB_LAUNCH_FEED.map((v) => <VideoCard key={v.title + v.app} v={v} isNew onIdea={onIdea} ideas={ideas} />)}
        </div>
      </Card>

      <div className="ab-two">
        <Card title="Where they advertise" sub="7 days, Google-listed">
          <ul className="ab-hbars">
            {AB_COUNTRIES.map(([cc, name, n]) => (
              <li key={cc}><span><small>{cc}</small> {name}</span><div className="ab-bar"><span style={{ width: `${(n / maxC) * 100}%` }} /></div><span className="mono">{fmtK(n)}</span></li>
            ))}
          </ul>
        </Card>
        <Card title="Topic mix" sub="7 days">
          <ul className="ab-hbars ab-hbars--topics">
            {AB_TOPICS.map(([name, n, pct]) => (
              <li key={name}><span>{name}</span><div className="ab-bar ab-bar--alt"><span style={{ width: `${(n / AB_TOPICS[0][1]) * 100}%` }} /></div><span className="mono">{fmtK(n)} · {pct}%</span></li>
            ))}
          </ul>
        </Card>
      </div>
      <p className="ab-muted ab-foot">Scope: tracked (★) advertisers. Dates are Google’s first / last shown. <button type="button" className="ab-link">Database Overview</button> shows everything.</p>
    </>
  );
}

function WhatToBuild({ q, onIdea, ideas, onNav }) {
  const [tab, setTab] = useState(AB_BUILD_TABS[0]);
  const niches = AB_BUILD_NICHES.filter((n) => !q || n.name.toLowerCase().includes(q));
  const entrants = AB_NEW_APPS.filter((a) => !q || `${a.name} ${a.adv}`.toLowerCase().includes(q));
  return (
    <>
      <div className="ab-kpis">
        {AB_BUILD_KPIS.map((k) => (
          <div key={k.k} className="ab-kpi"><span className="ab-muted">{k.k}</span><strong>{k.v}</strong><span className="ab-muted">{k.s}</span></div>
        ))}
      </div>
      <div className="ab-subtabs" role="tablist">
        {AB_BUILD_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {tab === 'Niches to build' && (
        <div className="ab-build-grid">
          {niches.map((n) => (
            <article key={n.name} className="ab-build">
              <header>
                <div><h3>{n.name}</h3><p className="ab-muted">{n.apps} apps · {n.adv} advertisers · <span className="ab-crowded">Crowded</span></p></div>
                <span className="ab-score"><strong>{n.score}</strong><small>SCORE</small></span>
              </header>
              <div className="ab-bar ab-bar--rg"><span style={{ width: `${n.score}%` }} /></div>
              <ul>
                <li>{n.fresh} new apps started advertising in 14 days</li>
                <li>{n.long} apps have an ad still running after 30+ days</li>
                <li>{n.ads} new ads this week</li>
                <li>{n.views} YouTube views gained this week</li>
              </ul>
              <div className="ab-icons">{n.icons.map((c, i) => <span key={i} className="ab-appicon" style={{ background: c }}><em>new</em></span>)}</div>
              <div className="ab-build-actions">
                <button type="button" className="ab-idea" onClick={() => onNav('top-ads')}>🏆 Winner ads</button>
                <button type="button" className="ab-idea" onClick={() => onNav('viewer')}>New this week</button>
                <IdeaBtn label={n.name} onIdea={onIdea} ideas={ideas} />
              </div>
              <button type="button" className="ab-primary ab-primary--sm" onClick={() => onIdea(`Campaign: ${n.name}`)}>Build campaign →</button>
            </article>
          ))}
        </div>
      )}
      {tab === 'Fast new entrants' && (
        <Card title="Fast new entrants" sub="New apps that scaled their ads quickest after the first ad.">
          <div className="ab-table-scroll"><table className="ab-table"><thead><tr><th /><th>App</th><th>Advertiser</th><th>First ad</th><th className="n">Running ads</th><th className="n">New in 7 d</th></tr></thead>
            <tbody>{entrants.slice().sort((a, b) => b.new7 - a.new7).map((a) => (
              <tr key={a.name}><td><AppIcon color={a.color} label={a.name} /></td><td><span className="ab-link-text">{a.name}</span><div className="ab-muted">{a.cat}</div></td><td>{a.adv}</td><td className="mono">{fmtDay(a.first)}</td><td className="n mono">{a.running}</td><td className="n mono">{a.new7}</td></tr>
            ))}</tbody></table></div>
        </Card>
      )}
      {tab === 'My apps vs competitors' && (
        <Card title="My apps vs competitors" sub="How many ads you run compared with rivals in the same niche.">
          <div className="ab-table-scroll"><table className="ab-table"><thead><tr><th>My app</th><th>Niche</th><th className="n">Rival new apps · 14d</th><th className="n">My live ads</th><th>Status</th></tr></thead>
            <tbody>{AB_MY_APPS.map((a) => (
              <tr key={a.name}><td><strong>{a.name}</strong></td><td>{a.niche}</td><td className="n mono">{a.rivals}</td><td className="n mono">{a.ours}</td><td><span className={`ab-chip ab-status--${a.status.replace(' ', '').toLowerCase()}`}>{a.status}</span></td></tr>
            ))}</tbody></table></div>
        </Card>
      )}
    </>
  );
}

function AdCard({ a, onIdea, ideas, rank }) {
  const dark = a.color !== '#fff' && a.color !== '#f8fafc';
  return (
    <article className="ab-video">
      <div className={`ab-thumb ab-thumb--${a.type}`} style={{ background: a.type === 'text' ? 'var(--bg-soft)' : a.color, aspectRatio: a.type === 'text' ? 'auto' : undefined, minHeight: a.type === 'text' ? 180 : undefined, alignItems: a.type === 'text' ? 'start' : undefined }}>
        {rank ? <span className="ab-pill ab-pill--rank">#{rank}</span> : <span className={`ab-pill ab-pill--${a.type === 'video' ? 'video' : a.type === 'text' ? 'text' : 'image'}`}>{a.type}</span>}
        {a.winner ? <span className="ab-pill ab-pill--winner" style={{ left: rank ? 44 : a.type === 'text' ? 52 : a.type === 'image' ? 62 : 56 }}>🏆 Winner</span> : null}
        {a.type === 'text' ? (
          <div className="ab-textad"><strong className="ab-link-text">{a.headline}</strong><p>{a.copy}</p></div>
        ) : <span className="ab-play" aria-hidden style={{ opacity: a.type === 'video' ? 1 : 0 }}>▶</span>}
        <span className="ab-age">{a.days}d</span>
        {a.viewsLabel && a.type === 'video' ? <span className="ab-views">▶ {a.viewsLabel}</span> : null}
        {!dark ? null : null}
      </div>
      <div className="ab-video-body">
        <div className="ab-video-app">
          <span className="ab-appicon" style={{ background: a.icon, color: a.letter ? '#111' : '#fff' }}>{a.letter || a.app.charAt(0)}</span>
          <div>
            <span className="ab-link-text">{a.app}</span>
            {a.organic ? <span className="ab-chip ab-chip--sm">Organic ↗</span> : null}
            {a.paid ? <span className="ab-chip ab-chip--sm">Paid ↗</span> : null}
            <div className="ab-muted">{a.tracked ? '★ ' : ''}{a.adv} · Google Play</div>
          </div>
        </div>
        {a.type !== 'text' && a.title ? <strong>{a.title} {a.verified ? <span className="ab-verified">✓ Google</span> : null}</strong> : null}
        {a.type !== 'text' && a.copy ? <p className="ab-muted">{a.copy}</p> : null}
        <div className="ab-chips">{a.chips.map((c) => <span key={c} className="ab-chip">{c}</span>)}</div>
      </div>
      <footer className="ab-video-foot">
        <span><span className="ab-live">Live</span> · {a.live.split(' · ')[1]}</span>
        <span className="ab-muted">{a.type === 'video' ? 'YT · ' : ''}Store · ATC</span>
        <IdeaBtn label={a.app} onIdea={onIdea} ideas={ideas} />
      </footer>
    </article>
  );
}

function AdsViewer({ q, onIdea, ideas }) {
  const [text, setText] = useState('');
  const [quick, setQuick] = useState('');
  const [showFilters, setShowFilters] = useState(true);
  const [f, setF] = useState({ status: 'all', store: 'all', country: 'all', topic: 'all', yt: 'any', run: 'any', tracked: false, verified: false, eu: false, from: '', to: '' });
  const [sort, setSort] = useState('tracked');
  const [kind, setKind] = useState('all');
  const [size, setSize] = useState(24);
  const set = (k, v) => setF((o) => ({ ...o, [k]: v }));
  const term = (text || q).trim().toLowerCase();
  const ads = AV_ADS.filter((a) => {
    if (term && !`${a.app} ${a.adv} ${a.title || a.headline || ''} ${a.copy}`.toLowerCase().includes(term)) return false;
    if (f.status === 'active' && !a.active) return false;
    if (f.status === 'inactive' && a.active) return false;
    if (f.country !== 'all' && !a.cc.includes(f.country)) return false;
    if (f.topic !== 'all' && a.topic !== f.topic) return false;
    if (f.yt !== 'any' && a.views < Number(f.yt)) return false;
    if (f.run !== 'any' && a.days < Number(f.run)) return false;
    if (f.tracked && !a.tracked) return false;
    if (f.verified && !a.verified) return false;
    if (kind !== 'all' && a.type !== kind) return false;
    if (quick === 'Winners' && !a.winner) return false;
    return true;
  }).sort((a, b) => (sort === 'views' ? b.views - a.views : sort === 'running' ? b.days - a.days : 0)).slice(0, size);
  const reset = () => { setF({ status: 'all', store: 'all', country: 'all', topic: 'all', yt: 'any', run: 'any', tracked: false, verified: false, eu: false, from: '', to: '' }); setText(''); setQuick(''); setKind('all'); };
  return (
    <>
      <p className="ab-note ab-note--blue"><strong>Today’s data:</strong> 1.6K / 2.5K tracked advertisers refreshed · last refresh 14:31 IST &nbsp;|&nbsp; Collector is scraping · 839 advertisers left</p>
      <form className="ab-bigsearch" onSubmit={(e) => e.preventDefault()}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search copy, app, advertiser, package, AR… / CR… id, YouTube link (press /)" aria-label="Search ads" />
        <button type="submit" className="ab-primary">Search</button>
      </form>
      <div className="ab-quick">
        {AV_QUICK.map((c) => <button key={c} type="button" className={quick === c ? 'is-on' : ''} onClick={() => setQuick(quick === c ? '' : c)}>{c}</button>)}
      </div>
      <div className="ab-kpis">
        {AV_KPIS.map((k) => (
          <div key={k.k} className="ab-kpi"><span className="ab-muted">{k.k}</span><strong>{k.v}</strong><span className="ab-muted">{k.s}</span>
            {k.mix ? <div className="ab-mixbar"><span style={{ width: `${k.mix[0]}%` }} /><span className="b" style={{ width: `${k.mix[1]}%` }} /><span className="c" style={{ width: `${k.mix[2]}%` }} /></div> : null}</div>
        ))}
      </div>
      <p className="ab-muted">Numbers measured on the top 1.4K creatives for this sort — exact totals loading…</p>
      <div className={`ab-viewer${showFilters ? '' : ' no-filters'}`}>
        {showFilters && (
          <aside className="ab-filters" aria-label="Filters">
            <h4 className="ab-eyebrow">Status</h4>
            <div className="ab-seg">{['all', 'active', 'inactive'].map((x) => <button key={x} type="button" className={f.status === x ? 'is-on' : ''} onClick={() => set('status', x)}>{x[0].toUpperCase() + x.slice(1)}</button>)}</div>
            <h4 className="ab-eyebrow">Store</h4>
            <select className="ab-select" value={f.store} onChange={(e) => set('store', e.target.value)}><option value="all">All destinations</option><option>Google Play</option><option>App Store</option><option>Website</option></select>
            <h4 className="ab-eyebrow">Country</h4>
            <select className="ab-select" value={f.country} onChange={(e) => set('country', e.target.value)}><option value="all">All countries</option>{AV_COUNTRIES.map((c) => <option key={c}>{c}</option>)}</select>
            <h4 className="ab-eyebrow">Topic (Google-labelled)</h4>
            <select className="ab-select" value={f.topic} onChange={(e) => set('topic', e.target.value)}><option value="all">All topics</option>{AV_TOPICS.map((c) => <option key={c}>{c}</option>)}</select>
            <h4 className="ab-eyebrow">YouTube views at least</h4>
            <select className="ab-select" value={f.yt} onChange={(e) => set('yt', e.target.value)}><option value="any">Any</option><option value="1000">1K</option><option value="100000">100K</option><option value="1000000">1M</option><option value="10000000">10M</option></select>
            <h4 className="ab-eyebrow">Running at least</h4>
            <select className="ab-select" value={f.run} onChange={(e) => set('run', e.target.value)}><option value="any">Any</option><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option></select>
            <h4 className="ab-eyebrow">More</h4>
            <label className="ab-check"><input type="checkbox" checked={f.tracked} onChange={(e) => set('tracked', e.target.checked)} /> ★ Tracked advertisers only</label>
            <label className="ab-check"><input type="checkbox" checked={f.verified} onChange={(e) => set('verified', e.target.checked)} /> Google-verified copy &amp; countries</label>
            <label className="ab-check"><input type="checkbox" checked={f.eu} onChange={(e) => set('eu', e.target.checked)} /> Has EU impression range</label>
            <select className="ab-select" aria-label="Ad text"><option>Ad text: all</option><option>Has ad text</option><option>No ad text</option></select>
            <h4 className="ab-eyebrow">First shown from</h4>
            <input className="ab-select" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} />
            <h4 className="ab-eyebrow">Last shown until</h4>
            <input className="ab-select" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} />
            <button type="button" className="ab-ghost" onClick={reset}>Reset filters</button>
          </aside>
        )}
        <div className="ab-viewer-main">
          <div className="ab-viewer-bar">
            <button type="button" className="ab-ghost" onClick={() => setShowFilters((v) => !v)}>☰ Filters</button>
            <span className="ab-muted">≥1.4K ads · top 1.4K browsable by this sort · showing {ads.length} sample{ads.length === 1 ? '' : 's'}</span>
            <span className="ab-spacer" />
            <select className="ab-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="tracked">Tracked advertisers first</option><option value="views">Most viewed</option><option value="running">Longest running</option></select>
            <select className="ab-select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Creative type"><option value="all">All creatives</option><option value="video">Video</option><option value="image">Image</option><option value="text">Text</option></select>
            <select className="ab-select" aria-label="View"><option>Cards</option><option>List</option></select>
            <select className="ab-select" value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Page size"><option>12</option><option>24</option><option>48</option></select>
          </div>
          <div className="ab-ad-grid">
            {ads.map((a) => <AdCard key={a.id} a={a} onIdea={onIdea} ideas={ideas} />)}
            {!ads.length && <p className="ab-empty">No ads match these filters. <button type="button" className="ab-link" onClick={reset}>Reset filters</button></p>}
          </div>
        </div>
      </div>
    </>
  );
}

function WindowSelect({ value, onChange }) {
  return <select className="ab-select" value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Time window"><option value={7}>7 days</option><option value={30}>30 days</option></select>;
}

function MarketingIntel({ q }) {
  const [bestDays, setBestDays] = useState(7);
  const [cDays, setCDays] = useState(7);
  const [tDays, setTDays] = useState(7);
  const match = (...t) => !q || t.join(' ').toLowerCase().includes(q);
  const clone = MI_CLONE.filter((r) => match(r.app, r.adv, r.topic));
  const best = MI_BEST[bestDays].filter((r) => match(r[0], r[1]));
  return (
    <>
      <Card title="Clone recommendations" sub="Apps tracked competitors are pushing hard right now: reach (est.), fresh creatives and days active this week → score 0-100.">
        <div className="ab-table-scroll"><table className="ab-table">
          <thead><tr><th>#</th><th>Score</th><th>App</th><th>Advertiser</th><th>Topic (Google)</th><th className="n">Active ads 7d</th><th className="n">New 7d</th><th className="n">Days active</th><th className="n">Est. impressions</th></tr></thead>
          <tbody>{clone.map((r, i) => (
            <tr key={r.app + r.adv}>
              <td>{i + 1}</td><td><span className="ab-score-pill">{r.score}</span></td>
              <td><div className="ab-cell-app"><AppIcon color={r.color} label={r.app} /><strong>{r.app}</strong></div></td>
              <td><span className="ab-link-text">★ {r.adv}</span></td><td>{r.topic}</td>
              <td className="n mono">{r.active}</td><td className="n mono">{r.fresh}</td><td className="n mono">{r.days} of 7</td><td className="n mono">{r.imp}</td>
            </tr>
          ))}{!clone.length && <tr><td colSpan="9" className="ab-empty">Nothing matches your search.</td></tr>}</tbody>
        </table></div>
      </Card>

      <Card title="Best marketing — tracked advertisers" sub="Apps with the most advertising in the window." action={<WindowSelect value={bestDays} onChange={setBestDays} />}>
        <div className="ab-table-scroll"><table className="ab-table">
          <thead><tr><th>#</th><th>App</th><th>Advertiser</th><th className="n">Active ads</th><th className="n">New ads</th><th className="n">Est. impressions</th><th className="n">Total ads</th><th>Store</th></tr></thead>
          <tbody>{best.map((r, i) => (
            <tr key={r[0] + r[1]}>
              <td>{i + 1}</td><td><div className="ab-cell-app"><AppIcon color={r[6]} label={r[0]} /><strong>{r[0]}</strong></div></td>
              <td><span className="ab-link-text">★ {r[1]}</span></td><td className="n mono">{r[2]}</td><td className="n mono">{r[3]}</td><td className="n mono">{r[4]}</td><td className="n mono">{r[5]}</td><td>Google Play</td>
            </tr>
          ))}</tbody>
        </table></div>
      </Card>

      <Card title="Where tracked advertisers run ads" sub="Countries as listed by Google." action={<WindowSelect value={cDays} onChange={setCDays} />}>
        <div className="ab-table-scroll"><table className="ab-table">
          <thead><tr><th>Country</th><th className="n">Ads</th><th className="n">Advertisers</th><th className="n">Times shown (EU) · Google</th></tr></thead>
          <tbody>{MI_COUNTRIES.filter((r) => match(r[1], r[0])).map((r) => (
            <tr key={r[0]}><td><small className="ab-cc">{r[0]}</small> <span className="ab-link-text">{r[1]}</span> <small className="ab-cc">{r[0]}</small></td><td className="n mono">{cDays === 30 ? `${(parseFloat(r[2]) * 4.2).toFixed(1)}K` : r[2]}</td><td className="n mono">{r[3]}</td><td className="n mono">{r[4]}</td></tr>
          ))}</tbody>
        </table></div>
      </Card>

      <Card title="Topic mix" sub="Google’s own topic labels on live ads." action={<WindowSelect value={tDays} onChange={setTDays} />}>
        <div className="ab-table-scroll"><table className="ab-table">
          <thead><tr><th>Topic</th><th className="n">Ads</th><th className="n">Advertisers</th><th className="n">New</th><th>Share</th><th className="n" /></tr></thead>
          <tbody>{MI_TOPICS.filter((r) => match(r[0])).map((r) => (
            <tr key={r[0]}><td><span className="ab-link-text">{r[0]}</span></td><td className="n mono">{r[1]}</td><td className="n mono">{r[2]}</td><td className="n mono">{r[3]}</td>
              <td className="ab-share"><div className="ab-bar ab-bar--alt"><span style={{ width: `${(r[4] / MI_TOPICS[0][4]) * 100}%` }} /></div></td><td className="n mono">{r[4]}%</td></tr>
          ))}</tbody>
        </table></div>
      </Card>
    </>
  );
}

function TopAds({ q, onIdea, ideas, onNav }) {
  const [tab, setTab] = useState(TA_TABS[0][0]);
  const [adv, setAdv] = useState('tracked');
  const [fmt, setFmt] = useState('all');
  const [country, setCountry] = useState('all');
  const [, desc, key] = TA_TABS.find((t) => t[0] === tab);
  const key2 = { gain: 'gain', days: 'days', views: 'views', eu: 'eu' }[key];
  const ads = TA_ADS
    .filter((a) => (adv === 'all' || a.tracked) && (fmt === 'all' || a.type === fmt) && (country === 'all' || a.country.includes(country))
      && (!q || `${a.app} ${a.adv} ${a.title || ''}`.toLowerCase().includes(q))
      && (tab !== 'Winning' || a.days >= 30) && (tab !== 'Best new this week' || a.days <= 14))
    .sort((a, b) => b[key2] - a[key2]);
  return (
    <>
      <div className="ab-tabs ab-tabs--line" role="tablist">
        {TA_TABS.map(([t]) => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>{t}</button>)}
      </div>
      <div className="ab-filter-row">
        <select className="ab-select" value={adv} onChange={(e) => setAdv(e.target.value)} aria-label="Advertisers"><option value="tracked">★ Tracked advertisers</option><option value="all">All advertisers</option></select>
        <select className="ab-select" value={fmt} onChange={(e) => setFmt(e.target.value)} aria-label="Formats"><option value="all">All formats</option><option value="video">Video</option><option value="image">Image</option><option value="text">Text</option></select>
        <select className="ab-select ab-select--wide" value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Countries"><option value="all">All countries</option>{TA_COUNTRIES.map((c) => <option key={c}>{c}</option>)}</select>
        <span className="ab-muted">{desc}</span>
      </div>
      <div className="ab-ad-grid ab-ad-grid--wide">
        {ads.map((a, i) => <AdCard key={a.id} a={a} rank={i + 1} onIdea={onIdea} ideas={ideas} />)}
        {!ads.length && <p className="ab-empty">No ads match these filters.</p>}
      </div>
    </>
  );
}

function AdCompare({ onNav, onIdea, ideas }) {
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(null);
  const run = () => {
    const tokens = text.split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
    const found = [];
    tokens.forEach((t) => {
      const m = t.match(/(\d+)$/);
      const ad = AV_ADS.find((a) => (m && /^cr/.test(t) && a.id === Number(m[1])) || a.app.toLowerCase().includes(t));
      if (ad && !found.includes(ad)) found.push(ad);
    });
    setPicked(found.slice(0, 4));
  };
  const clear = () => { setText(''); setPicked(null); };
  return (
    <>
      <Card title="Compare ads" sub="2–4 ads side by side. Easiest way: open any ad and press + Compare. You can also paste ad links or ids here.">
        <form className="ab-bigsearch" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste Ads Transparency links or CR… ids (2 to 4)" aria-label="Ad links or ids" />
          <button type="submit" className="ab-primary">Compare</button>
          <button type="button" className="ab-ghost" onClick={clear}>Clear</button>
        </form>
        <p className="ab-muted ab-foot">
          {picked === null ? <>Nothing picked yet. <button type="button" className="ab-link" onClick={() => onNav('viewer')}>Open the Ads Viewer</button>, click an ad, then “+ Compare”. Try <code>CR1 CR3</code> or an app name.</>
            : picked.length < 2 ? 'Add at least 2 ads to compare (up to 4).' : `Comparing ${picked.length} ads.`}
        </p>
      </Card>
      {picked && picked.length >= 2 && (
        <div className="ab-ad-grid">{picked.map((a) => <AdCard key={a.id} a={a} onIdea={onIdea} ideas={ideas} />)}</div>
      )}
    </>
  );
}

function AdTexts() {
  const [adv, setAdv] = useState('');
  const [app, setApp] = useState('');
  const ready = adv.trim() || app.trim();
  return (
    <Card title="Ad Texts" sub="Every headline and description one competitor or one app uses, with how many ads use each.">
      <div className="ab-filter-row">
        <input className="ab-search" list="at-adv" value={adv} onChange={(e) => { setAdv(e.target.value); setApp(''); }} placeholder="Type an advertiser name…" aria-label="Advertiser" />
        <span className="ab-muted">or</span>
        <input className="ab-search" list="at-app" value={app} onChange={(e) => { setApp(e.target.value); setAdv(''); }} placeholder="Type an app name or package…" aria-label="App" />
        <datalist id="at-adv">{AT_ADVERTISERS.map((x) => <option key={x} value={x} />)}</datalist>
        <datalist id="at-app">{AT_APPS.map((x) => <option key={x} value={x} />)}</datalist>
      </div>
      <p className="ab-muted ab-foot">Start typing and pick from the list.</p>
      {ready ? (
        <div className="ab-table-scroll"><table className="ab-table">
          <thead><tr><th>Type</th><th>Text</th><th className="n">Ads using it</th></tr></thead>
          <tbody>{AT_TEXTS.map((t) => <tr key={t.text}><td><span className="ab-chip">{t.kind}</span></td><td>{t.text}</td><td className="n mono">{t.ads}</td></tr>)}</tbody>
        </table></div>
      ) : null}
    </Card>
  );
}

function CopyLibrary({ onNav }) {
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState('advertisers');
  const [shared, setShared] = useState(true);
  const [multi, setMulti] = useState(true);
  const rows = CL_ROWS
    .filter((r) => r.headline.toLowerCase().includes(term.trim().toLowerCase()) && (!shared || r.advertisers >= 2) && (!multi || r.adsN >= 2))
    .sort((a, b) => (sort === 'ads' ? b.adsN - a.adsN : b.advertisers - a.advertisers));
  return (
    <Card title="Copy Library" sub="Headlines competitors reuse across many ads and advertisers — the hooks that work.">
      <div className="ab-filter-row">
        <input className="ab-search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search headline" aria-label="Search headline" />
        <select className="ab-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="advertisers">Most advertisers</option><option value="ads">Most ads</option></select>
        <label className="ab-check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> used by 2+ advertisers (shared hooks, not app names)</label>
        <label className="ab-check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> used by 2+ ads</label>
      </div>
      <p className="ab-muted ab-foot">9.2K headlines · 457.1K ads</p>
      <div className="ab-table-scroll"><table className="ab-table">
        <thead><tr><th>Headline</th><th className="n">Ads</th><th className="n">Advertisers</th><th>Seen</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.headline}>
            <td><strong>{r.headline}</strong> {r.verified ? <span className="ab-verified-chip">verified</span> : null}{r.button ? <div className="ab-muted">{r.button}</div> : null}</td>
            <td className="n mono">{r.ads}</td><td className="n mono">{r.advertisers}</td><td className="mono">{r.seen}</td>
            <td><button type="button" className="ab-idea" onClick={() => onNav('viewer')}>View ad</button></td>
          </tr>
        ))}{!rows.length && <tr><td colSpan="5" className="ab-empty">No headlines match.</td></tr>}</tbody>
      </table></div>
    </Card>
  );
}

function CreativeExplorer({ q }) {
  const [group, setGroup] = useState('Advertiser');
  const rows = CE_GROUPS[group].filter((r) => !q || r[0].toLowerCase().includes(q));
  const max = CE_GROUPS[group][0][1];
  const fmt = (n) => `${n}K`;
  return (
    <Card title="Creative Explorer" sub="Browse the library grouped the way you think — by advertiser, app, video or topic.">
      <div className="ab-filter-row"><label>Group by: <select className="ab-select" value={group} onChange={(e) => setGroup(e.target.value)}>{Object.keys(CE_GROUPS).map((g) => <option key={g}>{g}</option>)}</select></label></div>
      <ul className="ab-explore">
        {rows.map(([name, ads, active]) => (
          <li key={name}><span className="ab-link-text">{name}</span><div className="ab-bar"><span style={{ width: `${(ads / max) * 100}%` }} /></div><span className="mono ab-muted">{fmt(ads)} ads · {fmt(active)} active</span></li>
        ))}
      </ul>
    </Card>
  );
}

function Kpis({ items }) {
  return <div className="ab-kpis ab-kpis--sm">{items.map((k) => <div key={k.k} className="ab-kpi"><span className="ab-muted">{k.k}</span><strong>{k.v}</strong>{k.s ? <span className="ab-muted">{k.s}</span> : null}</div>)}</div>;
}

function Advertisers({ q }) {
  const blank = { search: '', category: 'any', country: 'any', status: 'any', tracked: false, onlyNew: false, hasAds: true, minAds: '', minScore: '', sort: 'popularity' };
  const [f, setF] = useState(blank);
  const [vh, setVh] = useState(() => ADV_ROWS.filter((r) => r.vh).map((r) => r.name));
  const set = (k, v) => setF((o) => ({ ...o, [k]: v }));
  const term = (f.search || q).trim().toLowerCase();
  const rows = ADV_ROWS.filter((r) => (!term || `${r.name} ${r.primary}`.toLowerCase().includes(term))
    && (f.category === 'any' || r.cat === f.category) && (f.country === 'any' || r.country.includes(f.country))
    && (!f.tracked || r.tracked) && (!f.minScore || r.score >= Number(f.minScore)))
    .sort((a, b) => (f.sort === 'score' ? b.score - a.score : f.sort === 'trend' ? b.trend - a.trend : 0));
  return (
    <>
      <Kpis items={ADV_KPIS} />
      <div className="ab-viewer">
        <aside className="ab-filters" aria-label="Filters">
          <div className="ab-filters-head"><strong>Filters</strong><button type="button" className="ab-link" onClick={() => setF(blank)}>Clear</button></div>
          <h4 className="ab-eyebrow">Search</h4>
          <input className="ab-search" value={f.search} onChange={(e) => set('search', e.target.value)} placeholder="Name, primary app or AR id" />
          <h4 className="ab-eyebrow">Category</h4>
          <select className="ab-select" value={f.category} onChange={(e) => set('category', e.target.value)}><option value="any">Any</option>{[...new Set(ADV_ROWS.map((r) => r.cat))].map((c) => <option key={c}>{c}</option>)}</select>
          <h4 className="ab-eyebrow">Top country</h4>
          <select className="ab-select" value={f.country} onChange={(e) => set('country', e.target.value)}><option value="any">Any</option>{['DE', 'US', 'FR', 'IN', 'KR'].map((c) => <option key={c}>{c}</option>)}</select>
          <h4 className="ab-eyebrow">Status</h4>
          <select className="ab-select" value={f.status} onChange={(e) => set('status', e.target.value)}><option value="any">Any</option><option>Active</option><option>Inactive</option></select>
          <label className="ab-check"><input type="checkbox" checked={f.tracked} onChange={(e) => set('tracked', e.target.checked)} /> ★ Tracked only</label>
          <label className="ab-check"><input type="checkbox" checked={f.onlyNew} onChange={(e) => set('onlyNew', e.target.checked)} /> Only new (first ad in 30 days)</label>
          <label className="ab-check"><input type="checkbox" checked={f.hasAds} onChange={(e) => set('hasAds', e.target.checked)} /> Has ads</label>
          <h4 className="ab-eyebrow">Min total ads</h4>
          <input className="ab-search" type="number" min="0" value={f.minAds} onChange={(e) => set('minAds', e.target.value)} />
          <h4 className="ab-eyebrow">Min avg score (0-100)</h4>
          <input className="ab-search" type="number" min="0" max="100" value={f.minScore} onChange={(e) => set('minScore', e.target.value)} />
          <h4 className="ab-eyebrow">Sort</h4>
          <select className="ab-select" value={f.sort} onChange={(e) => set('sort', e.target.value)}><option value="popularity">Popularity</option><option value="score">Avg score</option><option value="trend">90-day trend</option></select>
        </aside>
        <div className="ab-viewer-main ab-table-scroll">
          <table className="ab-table ab-table--adv">
            <thead><tr><th>#</th><th>VH</th><th>Advertiser</th><th>Read · Remove</th><th className="n">All ads</th><th className="n">Active</th><th className="n">Apps</th><th>Top country</th><th className="n">Avg score</th><th className="n">90-day ads</th><th className="n">90-day trend</th><th className="n">Days advertising</th><th>Tags</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.name}>
                  <td>{i + 1}</td>
                  <td><button type="button" className={`ab-star${vh.includes(r.name) ? ' is-on' : ''}`} aria-pressed={vh.includes(r.name)} aria-label="Shortlist" onClick={() => setVh((l) => (l.includes(r.name) ? l.filter((x) => x !== r.name) : [...l, r.name]))}>★</button></td>
                  <td>
                    <div className="ab-adv"><span className="ab-appicon" style={{ background: r.color, color: r.letter ? '#111' : '#fff' }}>{r.letter || r.name.charAt(0)}</span>
                      <div><strong>{r.tracked ? '★ ' : ''}{r.name}</strong><div className="ab-muted">{r.primary}</div><div className="ab-muted">{r.apps}</div>{r.installs ? <div className="ab-muted">{r.installs}</div> : null}</div>
                    </div>
                  </td>
                  <td>{r.read}</td><td className="n mono">{r.all}</td><td className="n mono">{r.active}</td><td className="n mono">{r.appsN}</td>
                  <td className="mono">{r.country.length ? r.country.join(' ') : '—'}</td><td className="n mono">{r.score}</td><td className="n mono">{r.ads90}</td>
                  <td className={`n mono ${r.trend < 0 ? 'ab-down' : 'ab-up'}`}>{r.trend < 0 ? '▼' : '▲'} {r.trend > 0 ? '+' : ''}{r.trend}%</td><td className="n mono">{r.days}d</td><td />
                </tr>
              ))}
              {!rows.length && <tr><td colSpan="13" className="ab-empty">No advertisers match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function BestApps({ q }) {
  const [adv, setAdv] = useState('tracked');
  const [sort, setSort] = useState('score');
  const [term, setTerm] = useState('');
  const t = (term || q).trim().toLowerCase();
  const apps = BA_APPS.filter((a) => !t || `${a.name} ${a.adv}`.toLowerCase().includes(t))
    .sort((a, b) => (sort === 'ads' ? b.ads - a.ads : sort === 'rating' ? b.rating - a.rating : b.score - a.score));
  return (
    <>
      <Kpis items={BA_KPIS} />
      <div className="ab-filter-row">
        <select className="ab-select" value={adv} onChange={(e) => setAdv(e.target.value)} aria-label="Advertisers"><option value="tracked">★ Tracked advertisers</option><option value="all">All advertisers</option></select>
        <select className="ab-select" aria-label="Platform"><option>All platforms</option><option>Google Play</option><option>App Store</option></select>
        <select className="ab-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="score">Performance score</option><option value="ads">Most ads</option><option value="rating">Rating</option></select>
        <input className="ab-search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search app, developer, advertiser" aria-label="Search apps" />
        <span className="ab-muted">Showing 1-{apps.length} of 26.1K apps</span>
      </div>
      <div className="ab-ba-grid">
        {apps.map((a, i) => (
          <article key={a.name} className="ab-ba">
            <header>
              <span className={`ab-rankbadge${i === 0 ? ' is-gold' : ''}`}>#{i + 1}</span>
              <AppIcon color={a.color} label={a.name} />
              <div><strong>{a.name}</strong><div className="ab-muted">{a.store} · {a.cat} · ★ {a.rating} · {a.installs}</div><div className="ab-muted">★ {a.adv}</div></div>
            </header>
            <div className="ab-perf"><span>Performance score</span><div className="ab-bar"><span style={{ width: `${a.score}%`, background: '#16a34a' }} /></div><strong>{a.score}</strong></div>
            <div className="ab-minis">{[['Ads', a.ads], ['Views', a.views], ['Countries', a.countries], ['Advertisers', a.advs]].map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div>
            <div className="ab-chips"><span className="ab-chip">+{a.d7} (7d)</span><span className="ab-chip">+{a.d30} (30d)</span></div>
            <p className="ab-muted">{a.active}% of ads active · {a.from} → 2026-12-08</p>
          </article>
        ))}
      </div>
    </>
  );
}

function Websites({ q }) {
  const [adv, setAdv] = useState('tracked');
  const [sort, setSort] = useState('running');
  const [term, setTerm] = useState('');
  const t = (term || q).trim().toLowerCase();
  const rows = WS_ROWS.filter((r) => !t || `${r.site} ${r.adv}`.toLowerCase().includes(t))
    .sort((a, b) => (sort === 'ads' ? b.ads - a.ads : sort === 'new' ? b.newN - a.newN : sort === 'views' ? b.ytN - a.ytN : sort === 'newest' ? b.first.localeCompare(a.first) : b.running - a.running));
  return (
    <>
      <Kpis items={[{ k: 'Websites', v: '933', s: 'found on competitors’ ads' }, { k: 'Advertisers', v: '41', s: 'that run website ads' }]} />
      <div className="ab-filter-row">
        <select className="ab-select" value={adv} onChange={(e) => setAdv(e.target.value)} aria-label="Advertisers"><option value="tracked">★ Tracked advertisers</option><option value="all">All advertisers</option></select>
        <select className="ab-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="running">Ads running now</option><option value="ads">Total ads</option><option value="new">New this week</option><option value="views">YouTube views</option><option value="newest">Newest website</option></select>
        <input className="ab-search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search website or advertiser" aria-label="Search websites" />
        <span className="ab-muted">Showing 1-{rows.length} of 933</span>
      </div>
      <div className="ab-table-scroll"><table className="ab-table">
        <thead><tr><th>Website</th><th>Advertiser</th><th className="n">Running</th><th className="n">Ads</th><th className="n">New 7d</th><th className="n">Video ads</th><th className="n">Image ads</th><th className="n">YouTube views</th><th>First seen</th><th>Last seen</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.site}>
            <td><div className="ab-cell-app"><span className="ab-thumb-sm" style={{ background: r.color }} /><span className="ab-link-text">{r.site} ↗</span><span className="ab-chip">▶ video</span></div></td>
            <td><span className="ab-link-text">{r.adv}</span></td><td className="n mono">{r.running}</td><td className="n mono">{r.ads}</td><td className="n mono">{r.new7}</td>
            <td className="n mono">{r.video}</td><td className="n mono">{r.image}</td><td className="n mono">{r.yt}</td><td className="mono">{r.first}</td><td className="mono">{r.last}</td>
          </tr>
        ))}{!rows.length && <tr><td colSpan="10" className="ab-empty">No websites match.</td></tr>}</tbody>
      </table></div>
    </>
  );
}

function OtherAssets({ q, onNav }) {
  const [term, setTerm] = useState('');
  const [win, setWin] = useState('30');
  const t = (term || q).trim().toLowerCase();
  const rows = OA_ROWS.filter((r) => !t || `${r.name} ${r.id}`.toLowerCase().includes(t));
  return (
    <>
      <div className="ab-filter-row">
        <input className="ab-search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search advertiser" aria-label="Search advertiser" />
        <select className="ab-select" value={win} onChange={(e) => setWin(e.target.value)} aria-label="Window"><option value="7">Ads seen in 7 days</option><option value="30">Ads seen in 30 days</option><option value="90">Ads seen in 90 days</option></select>
        <span className="ab-muted">500 advertisers</span>
      </div>
      <div className="ab-table-scroll"><table className="ab-table">
        <thead><tr><th>Advertiser</th><th className="n">Ads without an app</th><th className="n">Running now</th><th>Read</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}><td><span className="ab-link-text">{r.name}</span><div className="ab-muted mono">{r.id}</div></td>
            <td className="n mono">{r.ads}</td><td className="n mono">{r.running}</td><td className="ab-muted">{r.read}</td>
            <td><button type="button" className="ab-idea" onClick={() => onNav('viewer')}>See assets →</button></td></tr>
        ))}{!rows.length && <tr><td colSpan="5" className="ab-empty">No advertisers match.</td></tr>}</tbody>
      </table></div>
    </>
  );
}

function Move({ n }) {
  if (!n) return <span className="ab-muted">=</span>;
  return <span className={n > 0 ? 'ab-up' : 'ab-down'}>{n > 0 ? '▲' : '▼'}{Math.abs(n)}</span>;
}

function StoreCharts({ q }) {
  const [store, setStore] = useState('App Store');
  const [chart, setChart] = useState('Top free');
  const [chip, setChip] = useState('All');
  const [country, setCountry] = useState('us');
  const rows = SC_ROWS.filter((r) => (!q || `${r.name} ${r.dev}`.toLowerCase().includes(q))
    && (chip === 'All' || (chip === 'Advertising' && r.advertising) || (chip === 'New today' && r.isNew) || (chip === 'Our apps' && r.ads > 2 && r.advertising)));
  const Seg = ({ items, value, onChange }) => <div className="ab-seg ab-seg--solid">{items.map((x) => <button key={x} type="button" className={value === x ? 'is-on' : ''} onClick={() => onChange(x)}>{x}</button>)}</div>;
  return (
    <>
      <Card title="" className="ab-controls">
        <div className="ab-filter-row">
          <Seg items={['App Store', 'Google Play']} value={store} onChange={setStore} />
          <select className="ab-select" value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country"><option value="us">us United States</option><option value="in">in India</option><option value="de">de Germany</option></select>
          <select className="ab-select" aria-label="Apps"><option>All apps</option><option>Apps only</option><option>Games only</option></select>
          <Seg items={['Top free', 'Top paid', 'Top grossing']} value={chart} onChange={setChart} />
          <select className="ab-select" aria-label="Date"><option>Latest (2026-12-09)</option><option>2026-12-08</option><option>2026-12-07</option></select>
          <Seg items={['All', 'Advertising', 'New today', 'Our apps']} value={chip} onChange={setChip} />
        </div>
        <p className="ab-muted ab-foot">From Apple’s public chart feeds, once a day · 28 day(s) so far, last 2026-12-09. Movement arrows fill in as days are collected.</p>
      </Card>
      <Kpis items={SC_KPIS} />
      <div className="ab-table-scroll"><table className="ab-table">
        <thead><tr><th>#</th><th>App</th><th>1 D</th><th>7 D</th><th>Best</th><th className="n">Days in chart</th><th className="n">Est. installs / day</th><th>Google ads</th><th>Released</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.name}>
            <td>{SC_ROWS.indexOf(r) + 1}</td>
            <td><div className="ab-cell-app"><AppIcon color={r.color} label={r.name} /><div><strong>{r.name}</strong><div className="ab-muted">{r.dev} · {r.cat}</div></div></div></td>
            <td><Move n={r.d1} /></td><td><Move n={r.d7} /></td><td className="mono">#{r.best}</td><td className="n mono">{r.days}</td><td className="n mono ab-muted">{r.inst}</td>
            <td className="mono">{r.ads ? `${r.ads} ads` : '—'}</td><td className="mono ab-muted">{r.released}</td>
          </tr>
        ))}{!rows.length && <tr><td colSpan="9" className="ab-empty">No apps match this filter.</td></tr>}</tbody>
      </table></div>
    </>
  );
}

function CountriesRegions({ q }) {
  const [region, setRegion] = useState('all');
  const [minAds, setMinAds] = useState('');
  const [sort, setSort] = useState('opp');
  const [hasAds, setHasAds] = useState(true);
  const rows = CR_ROWS.filter((r) => (region === 'all' || r.region === region) && (!q || r.name.toLowerCase().includes(q))
    && (!minAds || parseFloat(r.ads) * (r.ads.includes('K') ? 1000 : 1) >= Number(minAds)) && (!hasAds || parseFloat(r.ads) > 0))
    .sort((a, b) => (sort === 'ads' ? parseFloat(b.ads) - parseFloat(a.ads) : sort === 'score' ? b.score - a.score : b.opp - a.opp));
  const max = CR_ROWS[0].opp;
  return (
    <>
      <div className="ab-filter-row">
        <select className="ab-select" value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region"><option value="all">All regions</option>{['Asia', 'Europe', 'North America', 'Latin America'].map((r) => <option key={r}>{r}</option>)}</select>
        <input className="ab-search ab-search--sm" type="number" min="0" value={minAds} onChange={(e) => setMinAds(e.target.value)} placeholder="Min ads" aria-label="Min ads" />
        <select className="ab-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort"><option value="opp">Opportunity</option><option value="ads">Total ads</option><option value="score">Avg score</option></select>
        <label className="ab-check"><input type="checkbox" checked={hasAds} onChange={(e) => setHasAds(e.target.checked)} /> Has ads</label>
      </div>
      <Kpis items={CR_KPIS} />
      <div className="ab-table-scroll"><table className="ab-table">
        <thead><tr><th>Country</th><th>Region</th><th className="n">Pop.</th><th className="n">Total ads</th><th className="n">Advertisers</th><th className="n">Launching now (30d)</th><th className="n">Top adv. share</th><th className="n">Avg score</th><th>Opportunity</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.cc}>
            <td><small className="ab-cc">{r.cc}</small> <strong>{r.name}</strong> <span className="ab-muted">{r.cc}</span></td><td><span className="ab-chip">{r.region}</span></td>
            <td className="n mono">{r.pop}</td><td className="n mono">{r.ads}</td><td className="n mono">{r.advs}</td><td className="n mono">{r.launching}</td><td className="n mono">{r.share}</td><td className="n mono">{r.score}</td>
            <td><div className="ab-opp"><span className="mono">{r.opp}K</span><div className="ab-bar"><span style={{ width: `${(r.opp / max) * 100}%` }} /></div></div></td>
          </tr>
        ))}{!rows.length && <tr><td colSpan="9" className="ab-empty">No countries match.</td></tr>}</tbody>
      </table></div>
    </>
  );
}

export default function AppBuilding() {
  const { '*': slug } = useParams();
  const navigate = useNavigate();
  const view = SLUGS.includes(slug) ? slug : 'rnd';
  const [navOpen, setNavOpen] = useState(true);
  const [search, setSearch] = useState('');
  const [appsOnly, setAppsOnly] = useState(true);
  const [likeOurs, setLikeOurs] = useState(true);
  const [store, setStore] = useState('all');
  const [ideas, setIdeas] = useState([]);
  const [niche, setNiche] = useState('');
  const q = search.trim().toLowerCase();
  const label = useMemo(() => AB_NAV.flatMap((g) => g.items).find(([id]) => id === view)?.[1], [view]);
  const go = (id) => navigate(`/app-building/${id}`);
  const toggleIdea = (name) => setIdeas((list) => (list.some((i) => i.name === name)
    ? list.filter((x) => x.name !== name)
    : [...list, { name, by: 'You', at: new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), note: '' }]));
  const setIdeaNote = (name, note) => setIdeas((list) => list.map((i) => (i.name === name ? { ...i, note } : i)));

  return (
    <div className="ab-shell">
      {navOpen && (
        <aside className="ab-subnav" aria-label="App Building sections">
          <div className="ab-subnav-title"><i /> App Building</div>
          {AB_NAV.map((g) => (
            <div key={g.group}>
              <div className="ab-subnav-group">{g.group}</div>
              {g.items.map(([id, name]) => (
                <button key={id} type="button" className={view === id ? 'is-on' : ''} onClick={() => go(id)}>{name}</button>
              ))}
            </div>
          ))}
        </aside>
      )}
      <div className="ab-main">
        <div className="ab-toolbar">
          <button type="button" className="ab-iconbtn" onClick={() => setNavOpen((v) => !v)} aria-label="Toggle section menu">☰</button>
          <strong className="ab-crumb">App Building · {label}</strong>
          <input className="ab-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ads, apps, advertisers…" aria-label="Search" />
          <label className="ab-check"><input type="checkbox" checked={appsOnly} onChange={(e) => setAppsOnly(e.target.checked)} /> Apps only</label>
          <label className="ab-check"><input type="checkbox" checked={likeOurs} onChange={(e) => setLikeOurs(e.target.checked)} /> Like ours</label>
          <select className="ab-select" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Store">
            <option value="all">All stores</option><option value="play">Google Play</option><option value="ios">App Store</option>
          </select>
          <span className="ab-chip">Viewer</span>
        </div>

        <div className="ab-body">
          {view === 'rnd' && (
            <>
              <PageHeader title="R&D board" subtitle="What competitors like you did lately — in one screen. Press ☆ Idea on anything worth building or copying; it goes to the team’s idea list at the bottom." />
              <RdBoard q={q} onIdea={toggleIdea} ideas={ideas} niche={niche} onNiche={setNiche} />
              <Card title="Idea list" sub="The team’s shared list — who added it, when, and why.">
                {ideas.length ? (
                  <ul className="ab-ideas">
                    {ideas.map((i) => (
                      <li key={i.name}>
                        <div><strong>★ {i.name}</strong><div className="ab-muted">Added by {i.by} · {i.at}</div></div>
                        <input className="ab-search" value={i.note} onChange={(e) => setIdeaNote(i.name, e.target.value)} placeholder="Why is this worth building or copying?" aria-label={`Note for ${i.name}`} />
                        <button type="button" className="ab-link" onClick={() => toggleIdea(i.name)}>Remove</button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="ab-note">Nothing yet. Press ☆ Idea on any app, video, ad or niche on this board — it lands here for the whole team, with your note.</p>}
              </Card>
            </>
          )}
          {view === 'build' && (
            <>
              <PageHeader title="What to build" subtitle="Where competitors are putting money right now — niches with new apps coming in and ads that keep running." />
              <WhatToBuild q={q} onIdea={toggleIdea} ideas={ideas} onNav={go} />
            </>
          )}
          {view === 'viewer' && (
            <>
              <div className="ab-titlerow"><PageHeader title="Ads Viewer" subtitle="Every Google ad of the competitors we track — find, inspect, copy and export." /><span className="ab-chip">Creative Library</span></div>
              <AdsViewer q={q} onIdea={toggleIdea} ideas={ideas} />
            </>
          )}
          {view === 'marketing' && (
            <>
              <PageHeader title="Marketing Intel" subtitle="Which apps tracked competitors push hardest, launch, or sustain — and which are worth cloning. “Est.” numbers are our estimate; “Google” numbers are Google’s." />
              <MarketingIntel q={q} />
            </>
          )}
          {view === 'top-ads' && (
            <>
              <div className="ab-titlerow"><PageHeader title="Top Ads" subtitle="Ready-made rankings of the creatives competitors keep paying for." /><button type="button" className="ab-ghost ab-push" onClick={() => go('viewer')}>Open in Ads Viewer</button></div>
              <TopAds q={q} onIdea={toggleIdea} ideas={ideas} onNav={go} />
            </>
          )}
          {view === 'compare' && (
            <>
              <PageHeader title="Ad Compare" subtitle="2–4 ads side by side. Easiest way: open any ad and press + Compare. You can also paste ad links or ids here." />
              <AdCompare onNav={go} onIdea={toggleIdea} ideas={ideas} />
            </>
          )}
          {view === 'texts' && (
            <>
              <PageHeader title="Ad Texts" subtitle="Every headline and description one competitor or one app uses, with how many ads use each." />
              <AdTexts />
            </>
          )}
          {view === 'copy' && (
            <>
              <PageHeader title="Copy Library" subtitle="Headlines competitors reuse across many ads and advertisers — the hooks that work." />
              <CopyLibrary onNav={go} />
            </>
          )}
          {view === 'explorer' && (
            <>
              <PageHeader title="Creative Explorer" subtitle="Browse the library grouped the way you think — by advertiser, app, video or topic." />
              <CreativeExplorer q={q} />
            </>
          )}
          {view === 'advertisers' && (
            <>
              <PageHeader title="Advertisers" subtitle="Every advertiser seen in the ads — size, growth and quality. ★ = tracked." />
              <Advertisers q={q} />
            </>
          )}
          {view === 'best-apps' && (
            <>
              <PageHeader title="Best Apps" subtitle="The strongest apps by ads, views, rating, growth and countries. The list is sorted by the score you see." />
              <BestApps q={q} />
            </>
          )}
          {view === 'websites' && (
            <>
              <PageHeader title="Websites" subtitle="Competitors’ ads that send people to a website, not an app. Google shows only the website’s domain on an ad, never the full page link." />
              <Websites q={q} />
            </>
          )}
          {view === 'assets' && (
            <>
              <PageHeader title="Other assets" subtitle="Videos, images and text ads that are not confirmed for any app (Google gave no app link). Nothing here is counted for an app until you assign it. “Assign to app” shows only the apps of that asset’s own advertiser." />
              <OtherAssets q={q} onNav={go} />
            </>
          )}
          {view === 'charts' && (
            <>
              <PageHeader title="Store Charts" subtitle="Daily top charts — who is climbing, who is new, and which of them advertise on Google." />
              <StoreCharts q={q} />
            </>
          )}
          {view === 'countries' && (
            <>
              <PageHeader title="Countries &amp; Regions" subtitle="Where competitors advertise and where it is still open. Opportunity = population × advertisers launching new ads (30 days) × low concentration × share of ads still active." />
              <CountriesRegions q={q} />
            </>
          )}
          {view === 'pulse' && <MarketPulse onNav={go} onIdea={toggleIdea} ideas={ideas} />}
          {!['rnd', 'pulse', 'build', 'viewer', 'marketing', 'top-ads', 'compare', 'texts', 'copy', 'explorer', 'advertisers', 'best-apps', 'websites', 'assets', 'charts', 'countries'].includes(view) && (
            <>
              <PageHeader title={label} subtitle={AB_SECTION_INFO[view]} />
              <Card title={label}><p className="ab-muted">This section is not built yet. R&D board and Market Pulse are ready to use.</p></Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
