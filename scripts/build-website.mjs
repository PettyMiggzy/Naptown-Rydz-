#!/usr/bin/env node
// Builds the generated pages of gocruz.app (website/): home, the Indiana hub, city pages, FAQ and
// the fare calculator, then patches the shared header/footer into the hand-written pages and
// rewrites sitemap.xml. Prices come from the same launch defaults as src/core/pricing.ts.
// Run from the repo root: node scripts/build-website.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'website');
const SITE = 'https://gocruz.app';
const TODAY = new Date().toISOString().slice(0, 10);

// ---------- Pricing (mirrors src/core/pricing.ts, DEFAULT_PRICING) ----------
const CFG = { platformProfitCents: 300, driverMinCents: 450, driverMinPerMileCents: 115, driverSuggestedPerMileCents: 140, suggestedMinBumpCents: 150, insuranceRateCentsPerMile: 28, processingFeeBps: 290, processingFeeFixedCents: 30 };
const insurance = (mi) => Math.ceil(Math.max(0, mi) * CFG.insuranceRateCentsPerMile - 1e-9);
const processing = (t) => Math.round((t * CFG.processingFeeBps) / 10000) + CFG.processingFeeFixedCents;
const grossUp = (net) => { let t = Math.max(net, Math.floor(((net + CFG.processingFeeFixedCents) * 10000) / (10000 - CFG.processingFeeBps)) - 2); while (t - processing(t) < net) t += 1; return t; };
const floorPay = (mi) => Math.max(CFG.driverMinCents, Math.ceil(mi * CFG.driverMinPerMileCents - 1e-9));
const floorBid = (mi) => grossUp(floorPay(mi) + insurance(mi) + CFG.platformProfitCents);
const suggested = (mi) => grossUp(Math.max(floorPay(mi) + CFG.suggestedMinBumpCents, Math.ceil(mi * CFG.driverSuggestedPerMileCents - 1e-9)) + insurance(mi) + CFG.platformProfitCents);
const keeps = (fare, mi) => fare - processing(fare) - insurance(mi) - CFG.platformProfitCents;
const usd = (c) => '$' + (c / 100).toFixed(2);
const priced = (mi) => { const s = suggested(mi); return { floor: floorBid(mi), sugg: s, keep: keeps(s, mi) }; };

// ---------- Images ----------
const DIM = { airport: [1280, 859], bloomington: [1280, 859], 'canal-walk': [1280, 859], carmel: [1280, 859], driver: [1280, 908], evansville: [1280, 859], fishers: [1280, 859], 'fort-wayne': [1280, 859], 'hero-poster': [1280, 712], 'hero-skyline': [1280, 714], 'mass-ave': [1280, 859], 'monument-circle': [1280, 859], rider: [1280, 1589], 'south-bend': [1280, 859], 'stadium-night': [1280, 859] };
const img = (name, alt, { sizes = '100vw', eager = false } = {}) => {
  const [w, h] = DIM[name];
  const widths = name === 'rider' || name === 'driver' ? [640, 1280] : [640, 1280, 1920];
  const srcset = widths.map((s) => `/assets/img/${name}-${s}.webp ${s}w`).join(', ');
  return `<img src="/assets/img/${name}-1280.webp" srcset="${srcset}" sizes="${sizes}" width="${w}" height="${h}" alt="${alt}"${eager ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}>`;
};

// ---------- Structured data ----------
const ORG = { '@type': 'Organization', '@id': SITE + '/#org', name: 'Crüz', alternateName: 'GoCruz', url: SITE + '/', logo: SITE + '/icon-512.png', email: 'support@gocruz.app', slogan: 'Name your price. Get a ride.', areaServed: { '@type': 'State', name: 'Indiana' } };
const ld = (...nodes) => ({ '@context': 'https://schema.org', '@graph': nodes });
const crumbs = (trail) => ({ '@type': 'BreadcrumbList', itemListElement: trail.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE + path })) });
const crumbNav = (trail) => `<ol class="crumbs reveal">${trail.map(([name, path], i) => i === trail.length - 1 ? `<li><span aria-current="page">${name}</span></li>` : `<li><a href="${path}">${name}</a></li>`).join('')}</ol>`;

// ---------- Shared chrome ----------
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com">\n  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700;12..96,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@600&display=swap" rel="stylesheet">';
const head = ({ title, desc, path, image = '/assets/img/og-indianapolis.jpg', graph, extra = '' }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${title}</title>
  <meta name="description" content="${desc}">
  <link rel="canonical" href="${SITE}${path}">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <meta name="theme-color" content="#0a0b0d">
  <meta name="geo.region" content="US-IN">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Crüz">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${desc}">
  <meta property="og:image" content="${SITE}${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  ${FONTS}
  <link rel="stylesheet" href="/assets/css/site.css">
  <script>document.documentElement.classList.add('js')</script>
  <script src="/assets/js/site.js" defer></script>${extra}
  <script type="application/ld+json">${JSON.stringify(graph)}</script>
</head>
<body>`;

const NAV = [['Ride', '/#how'], ['Drive', '/drive'], ['Cities', '/indiana'], ['Safety', '/safety'], ['FAQ', '/faq']];
const WORDMARK = (h) => `<img src="/assets/img/cruz-wordmark-light.svg" alt="Crüz" width="${Math.round((h * 3303) / 1383)}" height="${h}">`;
const header = (active = '', { solid = false, cta = ['Drive with Crüz', '/drive'] } = {}) => `<a class="skip" href="#main">Skip to content</a>

<header class="site-header${solid ? ' solid' : ''}">
  <nav class="wrap nav" aria-label="Main">
    <a class="logo" href="/" aria-label="Crüz home">${WORDMARK(30)}</a>
    <ul class="nav-links">
      ${NAV.map(([l, h]) => `<li><a href="${h}"${active === l ? ' aria-current="page"' : ''}>${l}</a></li>`).join('\n      ')}
    </ul>
    <div class="nav-cta">
      <a class="btn btn-primary btn-sm" href="${cta[1]}">${cta[0]}</a>
      <button class="menu-btn" type="button" aria-expanded="false" aria-label="Open menu">Menu</button>
    </div>
  </nav>
</header>`;

const footer = () => `<footer class="site-footer">
  <div class="wrap">
    <div class="foot-grid">
      <div class="foot-brand">
        <a class="logo" href="/" aria-label="Crüz home">${WORDMARK(34)}</a>
        <p>Name-your-price rideshare. Built in Indianapolis for riders and drivers who are done getting played.</p>
        <p><a href="mailto:support@gocruz.app">support@gocruz.app</a></p>
      </div>
      <div><h4>Ride</h4><ul><li><a href="/#how">How it works</a></li><li><a href="/fare-calculator">Fare calculator</a></li><li><a href="/safety">Safety</a></li><li><a href="/faq">FAQ</a></li></ul></div>
      <div><h4>Cities</h4><ul>${CITIES.map((c) => `<li><a href="/indiana/${c.slug}">${c.short}</a></li>`).join('')}<li><a href="/indiana">All of Indiana</a></li></ul></div>
      <div><h4>Company</h4><ul><li><a href="/drive">Drive with Crüz</a></li><li><a href="/support">Support</a></li><li><a href="/privacy">Privacy</a></li><li><a href="/terms">Terms</a></li></ul></div>
    </div>
    <div class="huge-word" aria-hidden="true"><img src="/assets/img/cruz-wordmark-light.svg" alt="" width="1100" height="461" loading="lazy"></div>
    <div class="foot-bottom"><span>© <span data-year>2026</span> Crüz. All rights reserved.</span><span>In an emergency, call 911.</span></div>
  </div>
</footer>
</body>
</html>
`;

const ctaBand = (title = 'Name your price. <span class="hl">Get a ride.</span>', imgName = 'hero-skyline') => `
  <section class="band">
    <div class="hero-media">${img(imgName, '')}</div>
    <div class="wrap">
      <span class="eyebrow reveal">Coming soon</span>
      <h2 class="reveal d1">${title}</h2>
      <p class="lede reveal d2">Crüz is launching on iPhone and Android, statewide in Indiana first. Everywhere else, join the waitlist in the app.</p>
      <div class="store-row reveal d3" aria-label="App stores (coming soon)">
        <span class="store"><small>COMING SOON ON THE</small><b>App Store</b></span>
        <span class="store"><small>COMING SOON ON</small><b>Google Play</b></span>
      </div>
    </div>
  </section>`;

// ---------- Cities ----------
const CITIES = [
  { slug: 'indianapolis', name: 'Indianapolis', short: 'Indianapolis', img: 'monument-circle', alt: 'Aerial view of Monument Circle in downtown Indianapolis',
    h1: 'Name your price. <em>Ride Indy.</em>', lede: 'From Mass Ave to Broad Ripple to a Colts Sunday at Lucas Oil, Crüz lets you set the fare for every ride in Indianapolis. No surge after the game, no mystery price at 2 a.m.',
    routes: [['Downtown', 'Indianapolis Airport (IND)', 16], ['Broad Ripple', 'Downtown', 7.4], ['Fountain Square', 'Mass Ave', 2], ['Butler University', 'Lucas Oil Stadium', 6.5], ['Carmel Arts & Design District', 'Downtown', 17], ['Fishers', 'Downtown', 20]],
    places: ['Mass Ave', 'Fountain Square', 'Broad Ripple', 'Irvington', 'Fletcher Place', 'Meridian-Kessler', 'Butler-Tarkington', 'Herron-Morton', 'Lockerbie', 'Speedway', 'Garfield Park', 'Castleton'],
    prose: [
      'Indianapolis is built for driving, which is exactly why rideshare prices here sting. A Pacers game lets out at Gainbridge Fieldhouse, a convention fills the new Signia by Hilton and the JW Marriott, and every app in town decides the same ride is suddenly worth more. Crüz doesn’t work that way. The price of your ride is the number you type, and it doesn’t change because the streets got busy.',
      'Post your trip, from a Fountain Square bar to a Meridian-Kessler front porch or from Monument Circle to the airport, and pick your offer. Crüz shows you the lowest offer allowed and a suggested fare for the miles. Drivers across the city see your offer with their take-home on top and grab the ones that work for them.',
      'Downtown events move a lot of people at once: the Indy 500 in May, Colts and Pacers home games, Gen Con, the Big Ten title game. On nights like that, offering a little above suggested gets you picked fast. On a quiet Tuesday you can go lower. Either way, it’s your call, not an algorithm’s.',
    ] },
  { slug: 'indianapolis-airport', name: 'Indianapolis International Airport (IND)', short: 'IND airport', img: 'airport', alt: 'Indianapolis International Airport terminal at dusk',
    h1: 'IND rides at <em>your price.</em>', lede: 'Flying in or out of Indianapolis International? Name your fare to or from IND, see what your driver keeps, and skip the airport-night price spike.',
    routes: [['IND', 'Downtown Indianapolis', 16], ['IND', 'Broad Ripple', 21], ['IND', 'Carmel', 30], ['IND', 'Fishers', 32], ['IND', 'Plainfield', 9], ['IND', 'Greenwood', 22]],
    places: ['Downtown', 'Plainfield', 'Avon', 'Brownsburg', 'Greenwood', 'Speedway', 'Broad Ripple', 'Carmel', 'Fishers', 'Zionsville', 'Mooresville', 'Westfield'],
    prose: [
      'Airport rides are where rideshare prices feel the most random. Land late, step out with everyone else from the same flight, and the fare quoted for the same 16 miles downtown can look nothing like last time. With Crüz the airport ride costs what you offer, and you see the lowest allowed offer and a suggested fare before you post.',
      'Heading to IND for an early flight? Post your ride the night before you leave the house, set an offer that’s worth a 5 a.m. pickup, and add a tip up front if you want to stand out on the board. Drivers on the west side and downtown see it with their take-home and $/mile, pickup miles included.',
      'Airports set their own rules for rideshare pickups and drop-offs. At IND, follow the posted signs for rideshare pickup. Your 4-digit PIN makes sure you get in the right car, and the trip can’t start until your driver enters it.',
    ] },
  { slug: 'carmel', name: 'Carmel', short: 'Carmel', img: 'carmel', alt: 'The Carmel Arts and Design District at dusk',
    h1: 'Carmel, at <em>your price.</em>', lede: 'Roundabouts, the Monon and the Palladium: name your price for rides around Carmel, to Keystone at the Crossing, or down to Indianapolis.',
    routes: [['Carmel Arts & Design District', 'Clay Terrace', 4], ['Carmel City Center', 'Keystone at the Crossing', 7], ['Carmel', 'Grand Park (Westfield)', 9], ['Carmel', 'Downtown Indianapolis', 17], ['Carmel', 'Indianapolis Airport (IND)', 30]],
    places: ['Arts & Design District', 'Carmel City Center', 'Midtown', 'Clay Terrace', 'the Palladium', 'Monon Trail', 'West Clay', 'Home Place', 'Village of WestClay', 'Old Meridian', 'Westfield', 'Zionsville'],
    prose: [
      'Carmel is famous for its roundabouts, more than 150 of them, and for a Main Street that fills up on gallery walks and Palladium show nights. It’s also a place where a ride downtown to Indianapolis can cost wildly different amounts depending on when you ask. Crüz fixes the asking part: you set the fare.',
      'Riding from the Arts & Design District to dinner in Midtown, from Clay Terrace home to West Clay, or to Grand Park for a tournament weekend in Westfield? Post the trip, see the lowest offer allowed and the suggested fare, and pick your number. Drivers nearby see it and choose the rides that work for them.',
      'The longer trips matter most. Carmel to downtown Indianapolis is about 17 miles, and Carmel to the airport is about 30. Those are the rides where hidden pricing costs the most, and where seeing exactly what your driver keeps makes it easy to offer a fair number.',
    ] },
  { slug: 'fishers', name: 'Fishers', short: 'Fishers', img: 'fishers', alt: 'The Nickel Plate District in Fishers at dusk',
    h1: 'Fishers, at <em>your price.</em>', lede: 'From the Nickel Plate District to a show at Ruoff Music Center, name your fare for rides around Fishers, Noblesville and the rest of Hamilton County.',
    routes: [['Nickel Plate District', 'Hamilton Town Center', 9], ['Fishers', 'Ruoff Music Center', 9], ['Fishers', 'Keystone at the Crossing', 9], ['Fishers', 'Downtown Indianapolis', 20], ['Fishers', 'Indianapolis Airport (IND)', 32]],
    places: ['Nickel Plate District', 'Fishers Event Center', 'Geist', 'Saxony', 'Hamilton Town Center', 'Ruoff Music Center', 'Noblesville', 'Castleton', 'Keystone', 'Lawrence', 'McCordsville', 'Westfield'],
    prose: [
      'Fishers grew fast, and its nights out grew with it: the Nickel Plate District, hockey and concerts at the Fishers Event Center, and summer shows a few miles north at Ruoff Music Center. When 20,000 people leave a concert at once, other apps price the ride home like it’s an emergency. On Crüz you choose the price before you go.',
      'Post a ride from Geist to the Nickel Plate District, from Saxony to Hamilton Town Center, or down I-69 to Castleton. You’ll see the lowest offer allowed and a suggested fare for the miles, then pick your number. Nearby drivers see your offer and their take-home, and take it if it works for them.',
      'Going downtown or to the airport? Fishers to downtown Indianapolis is about 20 miles, and to IND about 32. Those longer trips are where a flat $3 fee and a fare you set yourself save the most.',
    ] },
  { slug: 'bloomington', name: 'Bloomington', short: 'Bloomington', img: 'bloomington', alt: 'Kirkwood Avenue in Bloomington, Indiana, at dusk',
    h1: 'Bloomington, at <em>your price.</em>', lede: 'Kirkwood to Memorial Stadium, campus to College Mall, or home to IND for break: name your fare for rides around Bloomington and Indiana University.',
    routes: [['Kirkwood Avenue', 'College Mall', 3], ['IU campus', 'Memorial Stadium', 2.5], ['Downtown Bloomington', 'Lake Monroe', 11], ['Bloomington', 'Indianapolis Airport (IND)', 51]],
    places: ['Kirkwood Avenue', 'Indiana University', 'Sample Gates', 'Memorial Stadium', 'Assembly Hall', 'College Mall', 'B-Line Trail', 'Prospect Hill', 'Bryan Park', 'Lake Monroe', 'Ellettsville', 'Eastside'],
    prose: [
      'In a college town, rideshare prices follow the calendar: move-in week, IU football Saturdays, Little 500, and the rush to the airport before break. Those are exactly the days the usual apps charge the most for the same short ride. With Crüz the fare is the one you name, and it doesn’t move because the town is busy.',
      'Short rides are the core of Bloomington: Kirkwood to an apartment off 10th Street, campus to College Mall, a late ride home from the B-Line. Every trip shows the lowest offer allowed and a suggested fare, so you know what’s fair before you post. Drivers see your offer and their take-home, and pick the rides that work for them.',
      'The big one is the airport. Bloomington to Indianapolis International is about 51 miles, so post it early, set an offer that’s worth the drive, and see exactly how the fare splits before you book.',
    ] },
  { slug: 'fort-wayne', name: 'Fort Wayne', short: 'Fort Wayne', img: 'fort-wayne', alt: 'The Fort Wayne riverfront at dusk',
    h1: 'Fort Wayne, at <em>your price.</em>', lede: 'From Promenade Park and Parkview Field to Glenbrook Square and FWA, name your fare for rides around Fort Wayne.',
    routes: [['Downtown Fort Wayne', 'Fort Wayne International Airport (FWA)', 10], ['Downtown', 'Glenbrook Square', 6], ['Downtown', 'Purdue Fort Wayne', 5], ['Downtown', 'Jefferson Pointe', 4]],
    places: ['Downtown', 'The Landing', 'Promenade Park', 'Parkview Field', 'Electric Works', 'West Central', 'Glenbrook Square', 'Jefferson Pointe', 'Purdue Fort Wayne', 'Southwest', 'Aboite', 'New Haven'],
    prose: [
      'Fort Wayne’s downtown has had a real comeback: the riverfront at Promenade Park, TinCaps games at Parkview Field, Electric Works, and The Landing on a Friday night. Getting home shouldn’t cost more just because everybody had the same idea. On Crüz the price is the one you set.',
      'Post a ride from The Landing to West Central, from Electric Works out to Glenbrook Square, or from Purdue Fort Wayne back to Aboite. Every trip shows the lowest offer allowed and a suggested fare, and drivers see your offer with what they’d keep before they accept.',
      'Fort Wayne International Airport is about 10 miles from downtown. Post an early flight ride the night before, set your offer, and add a tip up front if you want it picked fast.',
    ] },
  { slug: 'evansville', name: 'Evansville', short: 'Evansville', img: 'evansville', alt: 'The Evansville riverfront on the Ohio River at dusk',
    h1: 'Evansville, at <em>your price.</em>', lede: 'From the riverfront and Haynie’s Corner to Eastland Mall, Newburgh and EVV, name your fare for rides around Evansville.',
    routes: [['Downtown Evansville', 'Evansville Regional Airport (EVV)', 6], ['Downtown', 'University of Evansville', 3], ['Downtown', 'Eastland Mall', 6], ['Evansville', 'Newburgh', 12]],
    places: ['Downtown', 'Riverside', 'Haynie’s Corner', 'Ford Center', 'Bosse Field', 'University of Evansville', 'USI', 'Eastland Mall', 'North Park', 'West Side', 'Newburgh', 'Darmstadt'],
    prose: [
      'Evansville sits on the Ohio River, with a downtown that comes alive for games and concerts at the Ford Center and a long walk of a riverfront. It’s a city where fewer drivers usually means bigger price swings on the usual apps. Crüz makes the fare yours to set, so a busy night doesn’t change what you pay.',
      'Post a ride from Haynie’s Corner to the West Side, from the University of Evansville to Eastland Mall, or out to Newburgh. Every trip shows the lowest offer allowed and a suggested fare, and drivers see your offer with their take-home before they accept.',
      'Evansville Regional Airport is about 6 miles from downtown, one of the shortest airport rides in the state. Post it early, pick your price, and read your PIN to the driver when they pull up.',
    ] },
  { slug: 'south-bend', name: 'South Bend', short: 'South Bend', img: 'south-bend', alt: 'Downtown South Bend along the St. Joseph River at dusk',
    h1: 'South Bend, at <em>your price.</em>', lede: 'Notre Dame game days, the East Race and Four Winds Field, Mishawaka and SBN: name your fare for rides around South Bend.',
    routes: [['Downtown South Bend', 'University of Notre Dame', 3], ['Downtown', 'South Bend International Airport (SBN)', 5], ['Downtown South Bend', 'Mishawaka', 6], ['Downtown', 'Potawatomi Zoo', 3]],
    places: ['Downtown', 'East Race Waterway', 'Four Winds Field', 'Notre Dame', 'Eddy Street Commons', 'East Bank', 'Mishawaka', 'University Park Mall', 'Potawatomi Zoo', 'River Park', 'Granger', 'Roseland'],
    prose: [
      'On a Notre Dame home football Saturday, South Bend fills up with tens of thousands of visitors, and every rideshare app in town knows it. That’s the day the same three miles from downtown to campus can cost the most. On Crüz the fare is the number you name, home game or not.',
      'Post a ride from the East Bank to Eddy Street Commons, from downtown to Four Winds Field for a South Bend Cubs game, or out to Mishawaka and University Park Mall. Every trip shows the lowest offer allowed and a suggested fare, and drivers see your offer with their take-home before they accept.',
      'South Bend International Airport is about 5 miles from downtown. Post your airport ride early, set an offer that’s worth it, and your PIN makes sure you get in the right car.',
    ] },
];

const fareTable = (routes) => `<div class="table-scroll reveal"><table class="fare-table">
        <thead><tr><th scope="col">Trip</th><th scope="col">About</th><th scope="col">Lowest offer</th><th scope="col">Suggested</th><th scope="col">Driver keeps at suggested</th></tr></thead>
        <tbody>
          ${routes.map(([a, b, mi]) => { const p = priced(mi); return `<tr><td><b>${a} → ${b}</b></td><td>${mi} mi</td><td>${usd(p.floor)}</td><td><b>${usd(p.sugg)}</b></td><td class="amb"><b>${usd(p.keep)}</b></td></tr>`; }).join('\n          ')}
        </tbody>
      </table></div>
      <p class="table-note">Distances are approximate driving miles. Prices use our launch defaults, before tips (which go 100% to the driver). The app shows the exact number for your route before you post. Offer anything from the lowest offer up.</p>`;

const promiseCells = `<div class="answer">
        <div class="reveal"><b>$3</b><span>Our whole cut, flat. The same on a $9 ride or a $90 ride.</span></div>
        <div class="reveal d1"><b>0</b><span>Surge. Your price never changes because it got busy.</span></div>
        <div class="reveal d2"><b>100%</b><span>Of tips go to the driver. We even cover the card fee.</span></div>
      </div>`;

function cityPage(c) {
  const path = '/indiana/' + c.slug;
  const trail = [['Home', '/'], ['Indiana', '/indiana'], [c.short, path]];
  const five = priced(5);
  const others = CITIES.filter((o) => o.slug !== c.slug);
  const title = `${c.name} rideshare: name your price | Crüz`;
  const desc = `Name-your-price rideshare in ${c.name}, Indiana. Set your own fare, see what your driver keeps, no surge pricing and a flat $3 fee. Sample fares for popular ${c.short} trips.`;
  const graph = ld(ORG, crumbs(trail), { '@type': 'Service', name: `Crüz rideshare in ${c.name}`, serviceType: 'Rideshare', provider: { '@id': SITE + '/#org' }, url: SITE + path, areaServed: { '@type': 'City', name: c.name.replace(/ International Airport.*/, ''), containedInPlace: { '@type': 'State', name: 'Indiana' } } });
  return head({ title, desc, path, graph }) + '\n' + header('Cities') + `

<main id="main">
  <section class="city-hero">
    ${img(c.img, c.alt, { eager: true })}
    <div class="wrap">
      ${crumbNav(trail)}
      <span class="eyebrow reveal">Crüz in ${c.short}</span>
      <h1 class="reveal d1">${c.h1}</h1>
      <p class="lede reveal d2">${c.lede}</p>
      <div class="status-chip glass reveal d3"><i class="pulse" aria-hidden="true"></i><b>Launching statewide in Indiana</b></div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Sample fares</span>
        <h2 class="reveal d1">What rides cost in ${c.short}<span class="hl">.</span></h2>
        <p class="lede reveal d2">You pick the price. These are the numbers the app would show you for popular trips, and exactly what your driver would keep.</p>
      </div>
      ${fareTable(c.routes)}
    </div>
  </section>

  <section class="section alt">
    <div class="wrap two-col">
      <div class="prose">
        <span class="eyebrow reveal">Riding in ${c.short}</span>
        <h2 class="reveal d1">Your ride. Your number.</h2>
        ${c.prose.map((p) => `<p class="reveal">${p}</p>`).join('\n        ')}
        <h3 class="reveal">Where we’ll ride</h3>
        <p class="reveal">${c.places.join(' · ')}, and everywhere in between. Crüz is launching statewide, so any Indiana pickup works.</p>
      </div>
      <aside class="side-card glass reveal">
        <span class="eyebrow">A 5-mile ride</span>
        <div class="big">${usd(five.sugg)}</div>
        <p>Suggested offer. Your driver keeps <b>${usd(five.keep)}</b>, insurance is ${usd(insurance(5))} at cost, card fees are ${usd(processing(five.sugg))}, and Crüz takes a flat $3.00. Lowest offer allowed: ${usd(five.floor)}.</p>
        <a class="btn btn-primary" href="/fare-calculator">Try any distance <span class="arrow">→</span></a>
      </aside>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">The deal</span>
        <h2 class="reveal d1">Rideshare, minus the games.</h2>
      </div>
      ${promiseCells}
      <div class="hero-actions reveal" style="margin-top:34px">
        <a class="btn btn-ghost" href="/#how">Watch a ride happen <span class="arrow">→</span></a>
        <a class="btn btn-ghost" href="/drive">Drive in ${c.short}</a>
      </div>
    </div>
  </section>

  <section class="section alt">
    <div class="wrap">
      <span class="eyebrow reveal">More of Indiana</span>
      <h2 class="reveal d1" style="margin:14px 0 26px">Crüz across the state.</h2>
      <nav class="pill-links reveal" aria-label="Other Indiana cities">${others.map((o) => `<a href="/indiana/${o.slug}">${o.short}</a>`).join('')}<a href="/indiana">All of Indiana</a></nav>
    </div>
  </section>
${ctaBand(`Ride ${c.short}. <span class="hl">Your price.</span>`)}
</main>

` + footer();
}

// ---------- Home ----------
const HOODS = ['Mass Ave', 'Fountain Square', 'Broad Ripple', 'Irvington', 'Fletcher Place', 'Meridian-Kessler', 'Herron-Morton', 'Butler-Tarkington', 'Lockerbie', 'Speedway', 'Bates-Hendricks', 'Garfield Park', 'Carmel', 'Fishers', 'Castleton', 'Nora'];
const GALLERY = [
  ['mass-ave', 'Mass Ave → Fountain Square', 2, '/indiana/indianapolis', 'Massachusetts Avenue in Indianapolis at night'],
  ['airport', 'Downtown → IND', 16, '/indiana/indianapolis-airport', 'Indianapolis International Airport at dusk'],
  ['canal-walk', 'Broad Ripple → Downtown', 7.4, '/indiana/indianapolis', 'The Indianapolis Canal Walk at dusk'],
  ['stadium-night', 'Butler → Lucas Oil Stadium', 6.5, '/indiana/indianapolis', 'A stadium in downtown Indianapolis lit up at night'],
  ['carmel', 'Carmel → Downtown', 17, '/indiana/carmel', 'The Carmel Arts and Design District at dusk'],
  ['fishers', 'Fishers → Downtown', 20, '/indiana/fishers', 'The Nickel Plate District in Fishers at dusk'],
];
const HOME_FAQ = [
  ['Can I really offer whatever I want?', 'Almost. Every trip has a floor: the lowest offer that still covers the driver’s minimum pay, rideshare insurance, card fees and our flat $3 booking fee. Anything above that is up to you.'],
  ['How do Crüz Points work?', 'Every completed ride earns 50 points, the same on every trip. 500 points is $5 of ride credit and 1,000 points is $10, and you can use credit on any ride, up to the whole fare. Crüz pays for credits out of its own $3 fee, so drivers are always paid in full. Points expire only if you go 12 months without a ride.'],
  ['Does Crüz ever use surge pricing?', 'No. The price of your ride is the offer you post. It never goes up because it’s raining, late, or busy, and it’s never personalized to you.'],
  ['What does Crüz make on a ride?', 'A flat $3 booking fee, shown in the fare split before you book. Insurance is passed through at cost, card processing goes to the card network, and the rest goes to your driver. Tips go 100% to the driver.'],
  ['Where is Crüz available?', 'We’re launching statewide in Indiana: Indianapolis, the airport, Carmel, Fishers, Bloomington, Fort Wayne, Evansville, South Bend and everywhere in between. Everywhere else, join the waitlist in the app.'],
];
const words = (parts) => parts.map(([t, em], i) => `<span class="w"><span style="--i:${i}">${em ? `<em>${t}</em>` : t}</span></span>`).join(' ');

function home() {
  const graph = ld(ORG,
    { '@type': 'WebSite', '@id': SITE + '/#site', name: 'Crüz', url: SITE + '/', publisher: { '@id': SITE + '/#org' }, inLanguage: 'en-US' },
    { '@type': 'MobileApplication', name: 'Crüz', operatingSystem: 'iOS, Android', applicationCategory: 'TravelApplication', description: 'Name-your-price rideshare: riders set the fare, drivers choose the rides, and everyone sees the split.', publisher: { '@id': SITE + '/#org' }, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
    { '@type': 'FAQPage', mainEntity: HOME_FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
  const extra = '\n  <link rel="preload" as="image" href="/assets/img/hero-poster-1280.webp" imagesrcset="/assets/img/hero-poster-640.webp 640w, /assets/img/hero-poster-1280.webp 1280w, /assets/img/hero-poster-1920.webp 1920w" imagesizes="100vw">';
  const head1 = head({ title: 'Crüz: name-your-price rideshare in Indianapolis &amp; Indiana', desc: 'Crüz is the name-your-price rideshare app built in Indianapolis. Set your own fare, see exactly what your driver keeps, no surge pricing and one flat $3 fee. Launching statewide in Indiana.', path: '/', graph, extra });
  const hoods = HOODS.map((h) => `<span>${h}</span>`).join('');
  const ex = priced(6);
  return head1 + '\n' + header() + `

<main id="main">

  <!-- HERO: real drone footage of downtown Indianapolis (Adobe Stock 753370918), with Crüz offer pins over the city -->
  <section class="cine" data-cine aria-labelledby="hero-title">
    <div class="cine-media">
      <img src="/assets/img/hero-poster-1280.webp" srcset="/assets/img/hero-poster-640.webp 640w, /assets/img/hero-poster-1280.webp 1280w, /assets/img/hero-poster-1920.webp 1920w" sizes="100vw" width="1920" height="1068" alt="The Indianapolis skyline at dusk, with traffic crossing a bridge in the foreground" fetchpriority="high">
      <video muted playsinline loop preload="none" aria-hidden="true" data-src="/assets/video/hero-indy-1080.mp4" data-src-sm="/assets/video/hero-indy-720.mp4"></video>
    </div>
    <div class="cine-stage" aria-hidden="true"></div>
    <div class="wrap cine-inner">
      <span class="eyebrow">Name-your-price rideshare<span class="hide-sm"> · Built in Indianapolis</span></span>
      <h1 id="hero-title" aria-label="Name your price. Ride Indy.">${words([['Name'], ['your'], ['price.'], ['Ride'], ['Indy.', true]])}</h1>
      <p class="lede reveal d2">Crüz is the rideshare app where you set the fare. Nearby drivers take the offers they like, and you see exactly what your driver keeps. No surge. No personalized pricing. One flat $3 fee.</p>
      <div class="hero-actions reveal d3">
        <a class="btn btn-primary" href="#how">Watch a ride happen <span class="arrow">→</span></a>
        <a class="btn btn-ghost" href="/drive">I want to drive</a>
      </div>
      <div class="cine-foot reveal d3">
        <div class="hero-meta"><span><i class="pulse" aria-hidden="true"></i><b>Launching statewide in Indiana</b></span><span>iPhone &amp; Android</span></div>
        <div class="proof glass">
          <div><b>0</b><span>surge, ever</span></div>
          <div><b><em>$3</em></b><span>flat fee per ride</span></div>
          <div><b>100%</b><span>of tips to drivers</span></div>
        </div>
      </div>
    </div>
    <span class="cine-caption">Fare tags are an illustration</span>
    <a class="scroll-cue" href="#truth" aria-label="Scroll to learn more"></a>
  </section>

  <div class="ticker hoods" aria-hidden="true"><div class="ticker-track">${hoods}${hoods}</div></div>

  <!-- THE TRUTH -->
  <section class="section" id="truth">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Why Crüz exists</span>
        <h2 class="reveal d1">Rideshare got expensive. <span class="hl">Nobody can see why.</span></h2>
      </div>
      <div class="truth">
        <article class="truth-card reveal"><b><span data-count="42.4">42.4</span>%</b><p>Median gap between the highest and lowest prices Uber and Lyft quoted for the same trip, across 30 test routes in 18 states.</p><cite><a href="https://www.consumerreports.org/money/questionable-business-practices/uber-lyft-different-prices-for-same-ride-and-fake-discounts-a1093538909/" rel="noopener">Consumer Reports, June 2026</a></cite></article>
        <article class="truth-card reveal d1"><b><span data-count="60.4">60.4</span>%</b><p>Of riders surveyed said they’d already cut back on Uber, Lyft and similar apps because prices went up. Fares rose 9.6% in 2025.</p><cite><a href="https://www.entrepreneur.com/business-news/uber-lyft-rides-got-more-expensive-2025" rel="noopener">Gridwise survey, via Entrepreneur</a></cite></article>
        <article class="truth-card reveal d2"><b class="sm">32%→42%</b><p>Uber’s average cut of the fare, from the start of upfront pricing to the end of 2024. Drivers call their pay a black box.</p><cite><a href="https://www.nelp.org/app/uploads/2025/07/Unpacking-Uber-Lyfts-Take-Rates-July-2025-Update.pdf" rel="noopener">NELP, July 2025</a></cite></article>
      </div>
      <h3 class="reveal" style="margin:44px 0 0;font-size:clamp(24px,2.6vw,32px)">The Crüz answer:</h3>
      ${promiseCells}
    </div>
  </section>

  <!-- STORY: both phones, one trip -->
  <section class="section alt" id="how">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">How it works</span>
        <h2 class="reveal d1">Watch a ride happen. <span class="hl">Both sides.</span></h2>
        <p class="lede reveal d2">One trip across Indianapolis, Meridian-Kessler to Fountain Square. The rider names the price, a driver sees exactly what they’d keep, and a PIN starts the ride. Same math the app runs.</p>
      </div>
      <div class="story reveal" data-story>
        <div>
          <ol class="story-steps" role="tablist" aria-label="How a Crüz ride works">
            <li><button type="button" role="tab" aria-selected="true" data-step><span class="n">01</span><span class="t">Name your price</span><span class="d">Pick your destination and the fare. We show the lowest offer allowed and a suggested one. Add a tip to stand out.</span><i class="bar"></i></button></li>
            <li><button type="button" role="tab" aria-selected="false" data-step><span class="n">02</span><span class="t">Drivers see your offer</span><span class="d">Nearby drivers see it with their take-home on top. Nobody is assigned, and passing never counts against them.</span><i class="bar"></i></button></li>
            <li><button type="button" role="tab" aria-selected="false" data-step><span class="n">03</span><span class="t">A driver accepts</span><span class="d">Your card is held, not charged. You see who’s coming, their car, and the route.</span><i class="bar"></i></button></li>
            <li><button type="button" role="tab" aria-selected="false" data-step><span class="n">04</span><span class="t">PIN, ride, paid</span><span class="d">Read your 4-digit PIN to start. At drop-off you see the whole split: driver, insurance, card fees, and our flat $3.</span><i class="bar"></i></button></li>
          </ol>
          <div class="story-ctl"><button class="chip" type="button" data-pause>Pause</button><button class="chip" type="button" data-replay>Replay</button></div>
        </div>
        <div class="phones" aria-hidden="true">
          <div class="phone rider"><div class="scr"><i class="island"></i><div class="sb"><span>9:41</span><span>5G</span></div><div class="ah"><img src="/assets/img/cruz-wordmark-light.svg" alt="" width="43" height="18"><span>Rider</span></div><div class="body" data-phone="rider"></div></div><span class="tag">Rider · Meridian-Kessler</span></div>
          <div class="phone driver"><div class="scr"><i class="island"></i><div class="sb"><span>9:41</span><span>5G</span></div><div class="ah"><img src="/assets/img/cruz-wordmark-light.svg" alt="" width="43" height="18"><span>Driver</span></div><div class="body" data-phone="driver"></div></div><span class="tag">Driver · Jordan</span></div>
        </div>
      </div>
      <p class="demo-note">Illustration with a sample trip. Prices use our launch defaults; the app shows live numbers for your route.</p>
    </div>
  </section>

  <!-- FARE CALCULATOR -->
  <section class="section" id="fare">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">The fare split</span>
        <h2 class="reveal d1">Every dollar, <span class="hl">out in the open.</span></h2>
        <p class="lede reveal d2">Other apps never show riders how much of the fare the driver keeps. We show it before you book. Slide it around: this is the same math the app runs.</p>
      </div>
      ${CALC}
      <p class="reveal" style="margin-top:22px"><a class="btn btn-ghost" href="/fare-calculator">Full fare table by distance <span class="arrow">→</span></a></p>
    </div>
  </section>

  <!-- ROUTES -->
  <section class="section alt" style="padding-bottom:40px">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Real Indy trips</span>
        <h2 class="reveal d1">What it costs to get around Indy.</h2>
        <p class="lede reveal d2">Suggested fares at launch defaults. You can offer less, down to the floor, or more to get picked up fast.</p>
      </div>
    </div>
    <div class="routes reveal" data-drag>
      ${GALLERY.map(([im, t, mi, href, alt]) => { const p = priced(mi); return `<a class="route" href="${href}">${img(im, alt, { sizes: '400px' })}<div class="in"><span class="k">${mi} mi trip</span><h3>${t}</h3><div class="px"><span>Suggested<b>${usd(p.sugg)}</b></span><span>Driver keeps<b class="amb">${usd(p.keep)}</b></span></div></div></a>`; }).join('\n      ')}
    </div>
    <div class="wrap"><p class="routes-note">Drag or swipe. Distances are approximate driving miles; fares are before tips.</p></div>
  </section>

  <!-- RIDERS -->
  <section class="section">
    <div class="wrap split">
      <div class="split-media reveal">
        ${img('rider', 'A rider buckling up in the back seat of a car at dusk', { sizes: '(max-width: 900px) 100vw, 50vw' })}
        <div class="tag"><b>Back seat, buckled.</b>Your offer, your ride.</div>
      </div>
      <div class="split-body">
        <span class="eyebrow reveal">For riders</span>
        <h2 class="reveal d1">Pay what the trip is worth to you.</h2>
        <ul class="checks reveal d2">
          <li><span><b>Nobody bit? Bump it.</b> After 10 minutes you can raise your offer by as little as 50¢ and we re-ping drivers.</span></li>
          <li><span><b>Free to change your mind.</b> Cancel free in the first 2 minutes after a driver accepts.</span></li>
          <li><span><b>Ghost drivers don’t cost you.</b> If your driver isn’t actually heading your way, cancelling is free and your ride goes back on the board.</span></li>
          <li><span><b>Your card isn’t charged up front.</b> We place a hold when a driver accepts and charge at drop-off.</span></li>
        </ul>
      </div>
    </div>
  </section>

  <!-- CRÜZ POINTS -->
  <section class="section alt" id="points">
    <div class="wrap points">
      <div>
        <span class="eyebrow reveal">Crüz Points · starting at launch</span>
        <h2 class="reveal d1">Ride more. <span class="hl">Pay less.</span></h2>
        <p class="lede reveal d2">Every completed ride earns 50 points. Save them up and cash them in for ride credit: 500 points is $5 off, 1,000 points is $10 off. We pay for it out of our own $3 fee, so your driver’s pay never changes.</p>
        <ul class="checks reveal d3">
          <li><span><b>Same 50 points on every ride.</b> A 2-mile hop or a trip to the airport, it’s the same, just like our fee.</span></li>
          <li><span><b>Spend them when you want.</b> Use credit on any ride, up to the whole fare.</span></li>
          <li><span><b>Your driver still gets every cent.</b> Credit comes out of our cut, never theirs.</span></li>
          <li><span><b>They don’t vanish.</b> Points only expire if you go 12 months without a ride.</span></li>
        </ul>
      </div>
      <div class="pts-card glass reveal" aria-hidden="true">
        <div class="pts-top"><img src="/assets/img/cruz-wordmark-light.svg" alt="" width="53" height="22"><span>Your points</span></div>
        <div class="pts-num"><span data-count="350">350</span><small>PTS</small></div>
        <div class="pts-bar"><i></i></div>
        <div class="pts-meta"><span>3 more rides to <b>$5 off</b></span><span>350 / 500</span></div>
        <ul class="pts-log">
          <li><span>Mass Ave → Fountain Square</span><b>+50</b></li>
          <li><span>Broad Ripple → Downtown</span><b>+50</b></li>
          <li><span>Downtown → IND</span><b>+50</b></li>
        </ul>
        <div class="pts-tiles"><div class="on"><b>$5 off</b><span>500 points · 10 rides</span></div><div><b>$10 off</b><span>1,000 points · 20 rides</span></div></div>
      </div>
    </div>
  </section>

  <!-- GAME NIGHT BAND -->
  <section class="pband">
    ${img('stadium-night', 'A downtown Indianapolis stadium lit up on game night')}
    <div class="wrap">
      <span class="eyebrow reveal">Game night</span>
      <h2 class="reveal d1">Stadium lets out. <span class="hl">Same price.</span></h2>
      <p class="lede reveal d2">When the whole crowd leaves at once, other apps multiply the fare. On Crüz the price is whatever you offered. Drivers take it or leave it, and nothing multiplies.</p>
    </div>
  </section>

  <!-- DRIVERS -->
  <section class="section">
    <div class="wrap split flip">
      <div class="split-media reveal">
        ${img('driver', 'A rideshare driver behind the wheel at night', { sizes: '(max-width: 900px) 100vw, 50vw' })}
        <div class="tag"><b>No acceptance rate.</b>Take the rides that pay.</div>
      </div>
      <div class="split-body">
        <span class="eyebrow reveal">For drivers</span>
        <h2 class="reveal d1">Driver-first isn’t a slogan. It’s the math.</h2>
        <p class="lede reveal d2">Every offer has a floor that covers your minimum pay, insurance and fees before a rider can post it. You see your take-home and $/mile before you accept. On a ${6}-mile ride at the suggested ${usd(ex.sugg)}, you keep ${usd(ex.keep)}.</p>
        <div class="hero-actions reveal d3" style="margin-top:6px"><a class="btn btn-primary" href="/drive">See driver details <span class="arrow">→</span></a></div>
      </div>
    </div>
  </section>

  <!-- PROMISES -->
  <section class="section amber">
    <div class="wrap">
      <span class="eyebrow reveal">The numbers that don’t move</span>
      <h2 class="reveal d1">Four promises. No fine print.</h2>
      <div class="promises">
        <div class="promise reveal"><b data-count="0">0</b><span>Surge pricing. Not at 2 a.m., not in the rain, not ever.</span></div>
        <div class="promise reveal d1"><b data-count="3" data-pre="$">$3</b><span>Flat booking fee per ride. That’s our whole cut.</span></div>
        <div class="promise reveal d2"><b data-count="100" data-suf="%">100%</b><span>Of every tip goes to the driver.</span></div>
        <div class="promise reveal d3"><b data-count="4">4</b><span>Digit PIN on every pickup, so you never get in the wrong car.</span></div>
      </div>
    </div>
  </section>

  <!-- CITIES -->
  <section class="section">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Where we’re launching</span>
        <h2 class="reveal d1">Indiana first. <span class="hl">All of it.</span></h2>
        <p class="lede reveal d2">Crüz is launching statewide in Indiana. Other states: join the waitlist in the app and we’ll come to you next.</p>
      </div>
      <div class="cities reveal">
        ${cityCard(CITIES[0], 'wide')}
        ${cityCard(CITIES[1])}
        ${cityCard(CITIES[2])}
        ${cityCard(CITIES[3])}
        ${cityCard(CITIES[4])}
        ${cityCard(CITIES[5])}
        ${cityCard(CITIES[6])}
        ${cityCard(CITIES[7], 'wide')}
        <a class="city wide" href="/indiana">${img('canal-walk', 'The Indianapolis Canal Walk at dusk', { sizes: '50vw' })}<div><b>Everywhere in Indiana</b><span>Any pickup in the state</span></div><span class="go" aria-hidden="true">→</span></a>
      </div>
    </div>
  </section>

  <!-- SAFETY -->
  <section class="section alt">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Safety</span>
        <h2 class="reveal d1">Cheap rides. Never cheap on safety.</h2>
      </div>
      <div class="grid-3 reveal">
        <div class="cell"><span class="k">Pickup PIN</span><h3>Right car, right rider</h3><p>Only you can see your 4-digit PIN. The trip can’t start until the driver enters it.</p></div>
        <div class="cell"><span class="k">Screened drivers</span><h3>Background-checked</h3><p>License, insurance, vehicle and a background check through Checkr before anyone drives.</p></div>
        <div class="cell"><span class="k">Share your trip</span><h3>Someone’s watching</h3><p>Send a live link so a friend can follow your ride on a map.</p></div>
        <div class="cell"><span class="k">Zero tolerance</span><h3>Report impairment</h3><p>Report a driver for drugs or alcohol and they’re suspended immediately while we review.</p></div>
        <div class="cell"><span class="k">Dashcam badge</span><h3>Know before you go</h3><p>See if your driver runs a dashcam, and if it records audio, before you get in.</p></div>
        <div class="cell"><span class="k">911</span><h3>Help in one tap</h3><p>Emergency call button on every live trip screen.</p></div>
      </div>
      <div class="hero-actions reveal" style="margin-top:34px"><a class="btn btn-ghost" href="/safety">How we keep you safe <span class="arrow">→</span></a></div>
    </div>
  </section>

  <!-- FAQ -->
  <section class="section" id="faq">
    <div class="wrap">
      <div class="section-head center">
        <span class="eyebrow reveal">Questions</span>
        <h2 class="reveal d1">The fine print, in plain English.</h2>
      </div>
      <div class="faq reveal">
        ${HOME_FAQ.map(([q, a]) => `<details><summary>${q}</summary><div class="a"><p>${a}</p></div></details>`).join('\n        ')}
      </div>
      <div class="hero-actions reveal" style="margin-top:30px;justify-content:center"><a class="btn btn-ghost" href="/faq">All questions <span class="arrow">→</span></a></div>
    </div>
  </section>
${ctaBand()}
</main>

` + footer();
}
const cityCard = (c, cls = '') => `<a class="city${cls ? ' ' + cls : ''}" href="/indiana/${c.slug}">${img(c.img, c.alt, { sizes: cls ? '50vw' : '25vw' })}<div><b>${c.short}</b><span>${c.routes.length} sample fares</span></div><span class="go" aria-hidden="true">→</span></a>`;

const CALC = `<div class="calc reveal" data-calc>
        <div class="calc-panel">
          <h3>Your trip</h3>
          <p class="hint">Launch defaults. The app shows live numbers for your state before you book.</p>
          <div class="field">
            <div class="field-top"><label for="miles">Trip distance</label><output id="milesOut" for="miles">6.0 mi</output></div>
            <input id="miles" type="range" min="1" max="60" step="0.5" value="6">
          </div>
          <div class="field">
            <div class="field-top"><label for="offer">Your offer</label><output id="offerOut" for="offer">$0.00</output></div>
            <input id="offer" type="range" min="900" max="4000" step="50" value="1600">
            <small>Floor <b id="floorOut">$0.00</b> · Suggested <b id="suggOut">$0.00</b></small>
          </div>
          <p id="floorNote" class="floor-note" role="status">At or above suggested.</p>
        </div>
        <div class="calc-panel">
          <h3>Your driver keeps</h3>
          <div class="result-big" aria-live="polite"><b id="driverBig">$0.00</b><span id="driverPct"></span></div>
          <div class="bar" aria-hidden="true"><i class="b-driver"></i><i class="b-ins"></i><i class="b-proc"></i><i class="b-plat"></i></div>
          <ul class="legend">
            <li><i style="background:var(--amber)"></i><span>Driver pay (<span id="perMile">$0.00/mi</span>)</span><b id="lgDriver">$0.00</b></li>
            <li><i style="background:var(--teal)"></i><span>Rideshare insurance, at cost</span><b id="lgIns">$0.00</b></li>
            <li><i style="background:#6f747d"></i><span>Card processing</span><b id="lgProc">$0.00</b></li>
            <li><i style="background:var(--ink)"></i><span>Crüz booking fee (flat)</span><b id="lgPlat">$0.00</b></li>
          </ul>
          <p class="calc-foot">Tips go 100% to your driver and aren’t shown here. Insurance uses actual miles at the end of the trip, so the final split can move by a few cents.</p>
        </div>
      </div>`;

// ---------- Indiana hub ----------
function indiana() {
  const trail = [['Home', '/'], ['Indiana', '/indiana']];
  const graph = ld(ORG, crumbs(trail), { '@type': 'Service', name: 'Crüz rideshare in Indiana', serviceType: 'Rideshare', provider: { '@id': SITE + '/#org' }, areaServed: CITIES.filter((c) => !c.slug.includes('airport')).map((c) => ({ '@type': 'City', name: c.name, containedInPlace: { '@type': 'State', name: 'Indiana' } })) });
  return head({ title: 'Rideshare across Indiana: name your price | Crüz', desc: 'Crüz is launching statewide in Indiana: Indianapolis, IND airport, Carmel, Fishers, Bloomington, Fort Wayne, Evansville and South Bend. Set your own fare, no surge, flat $3 fee.', path: '/indiana', graph }) + '\n' + header('Cities') + `

<main id="main">
  <section class="city-hero">
    ${img('hero-skyline', 'The Indianapolis skyline at dusk', { eager: true })}
    <div class="wrap">
      ${crumbNav(trail)}
      <span class="eyebrow reveal">Crüz in Indiana</span>
      <h1 class="reveal d1">Indiana first. <em>All of it.</em></h1>
      <p class="lede reveal d2">Crüz is launching statewide, from downtown Indy to the Ohio River and the Michigan line. Any pickup in Indiana, at the price you name.</p>
      <div class="status-chip glass reveal d3"><i class="pulse" aria-hidden="true"></i><b>Launching statewide in Indiana</b></div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">Pick your city</span>
        <h2 class="reveal d1">Sample fares, city by city.</h2>
      </div>
      <div class="cities reveal">
        ${CITIES.map((c, i) => cityCard(c, i === 0 || i === 7 ? 'wide' : '')).join('\n        ')}
        <a class="city wide" href="/fare-calculator">${img('canal-walk', 'The Indianapolis Canal Walk at dusk', { sizes: '50vw' })}<div><b>Anywhere else</b><span>Price any distance</span></div><span class="go" aria-hidden="true">→</span></a>
      </div>
    </div>
  </section>

  <section class="section alt">
    <div class="wrap prose">
      <span class="eyebrow reveal">Why Indiana</span>
      <h2 class="reveal d1">Built here, for here.</h2>
      <p class="reveal">Crüz started in Indianapolis, a city where almost everyone drives and rideshare prices still swing for no reason you can see. So we’re launching in our own state first, statewide, not one neighborhood at a time.</p>
      <p class="reveal">That means the same deal in every Indiana city: you name the fare, drivers take the rides that work for them, and every ride shows the full split. Our cut is a flat $3, whether it’s a 2-mile hop on Kirkwood or 51 miles from Bloomington to IND.</p>
      <p class="reveal">Not in Indiana? Open the app and join the waitlist for your state. We use it to decide where to go next. Drivers outside Indiana can sign up and upload documents now, and go online when we launch in their state.</p>
    </div>
  </section>
${ctaBand('Ride Indiana. <span class="hl">Your price.</span>')}
</main>

` + footer();
}

// ---------- FAQ ----------
const FAQ = [
  ['Riding and prices', [
    ['How does name-your-price rideshare work?', 'You enter your pickup and destination, and Crüz maps the route so you know the miles. Then you name your fare. Nearby drivers see your offer, along with what they’d keep, and the first driver who wants it accepts. You read them your 4-digit PIN and the trip starts.'],
    ['Can I really offer whatever I want?', 'Almost. Every trip has a floor: the lowest offer that still covers the driver’s minimum pay ($4.50, or $1.15 per trip mile, whichever is more), rideshare insurance, card fees and our flat $3 booking fee. Anything above that is up to you.'],
    ['How is the suggested fare calculated?', 'The suggested fare aims for the driver to keep about $1.40 per trip mile (and at least $1.50 above the minimum), plus insurance at cost, card fees and the $3 booking fee. It’s a suggestion: you can go lower, down to the floor, or higher to get picked up faster.'],
    ['Does Crüz use surge pricing?', 'No. Your fare is the offer you post. It never goes up because it’s raining, late, or busy, and it’s never personalized to who you are or what phone you use.'],
    ['What if no driver takes my offer?', 'Requests stay open for 15 minutes. After 10, you can bump your offer by 50¢ or more, which re-pings drivers and restarts the clock. You can also revive a request that expired in the last hour.'],
    ['When does my card get charged?', 'We hold the fare on your card when a driver accepts and charge it when you’re dropped off. If the trip is cancelled, the hold is released.'],
    ['Are there cancellation fees?', 'Cancel free within 2 minutes of a driver accepting, or any time your driver clearly isn’t heading to you. If you leave a driver waiting at your pickup for 5 minutes and don’t show, they can charge a $5 no-show fee, and it goes to them, not us.'],
    ['How do Crüz Points work?', 'Every completed ride earns 50 points, the same on every trip. 500 points is $5 of ride credit and 1,000 points is $10, and you can use credit on any ride, up to the whole fare. Crüz pays for credits out of its own $3 fee, so drivers are always paid in full. Points expire only if you go 12 months without a ride. Crüz Points start when the app launches.'],
    ['Do tips go to the driver?', 'All of it. Tips go 100% to the driver, and Crüz covers the card fee on tips. You can add a tip before the ride, which drivers see on the board, or after.'],
  ]],
  ['Money and transparency', [
    ['What does Crüz make on a ride?', 'A flat $3 booking fee, shown in the fare split before you book. Insurance is passed through at cost, card processing goes to the card network, and the rest goes to your driver.'],
    ['Why do you show what the driver keeps?', 'Because riders deserve to know where their money goes, and fair offers get picked up faster. Every ride card and receipt shows the full split: driver pay, insurance, card fees and our $3.'],
    ['Is insurance included in the fare?', 'Yes. Rideshare insurance is built into every fare at cost, $0.28 per mile at launch, and it’s shown on every ride card. It’s charged on actual GPS miles, so the final split can move by a few cents.'],
  ]],
  ['Driving', [
    ['Is there an acceptance rate?', 'No. There’s no acceptance rate anywhere in Crüz. Drivers take the offers that work for them and skip the rest, with no penalty.'],
    ['How much do drivers keep?', 'Everything except insurance at cost, card fees (about 2.9% + 30¢) and our flat $3. On a 6-mile ride at the suggested fare that’s about ' + usd(priced(6).keep) + ', before tips.'],
    ['What do I need to drive?', 'A valid driver’s license, your own auto insurance where your state requires it, vehicle registration and inspection, a background check through Checkr, our zero-tolerance drug and alcohol policy, and a Stripe payouts account.'],
    ['Is there a screening fee?', 'Uploading documents is free. The background check is a one-time $45 screening fee, and once you’ve completed 10 rides, we pay it back to you.'],
    ['Am I an employee?', 'No. Drivers are independent contractors. You choose when you drive and which rides you take, and you can drive for other apps too.'],
  ]],
  ['Safety and availability', [
    ['How does the pickup PIN work?', 'Every trip has a 4-digit PIN that only the rider can see. The trip can’t start until the driver enters it, so you never get in the wrong car.'],
    ['Are drivers background-checked?', 'Yes. Every driver passes a background check through Checkr and a review of their license, insurance and vehicle before they can go online.'],
    ['Where is Crüz available?', 'We’re launching statewide in Indiana, including Indianapolis, the airport, Carmel, Fishers, Bloomington, Fort Wayne, Evansville and South Bend. Everywhere else, join the waitlist in the app.'],
    ['When does the app launch?', 'Crüz is coming soon to iPhone and Android, starting in Indiana. Join the waitlist in the app to hear first.'],
  ]],
];
function faqPage() {
  const trail = [['Home', '/'], ['FAQ', '/faq']];
  const all = FAQ.flatMap(([, qs]) => qs);
  const graph = ld(ORG, crumbs(trail), { '@type': 'FAQPage', mainEntity: all.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
  return head({ title: 'Crüz FAQ: name-your-price rideshare, fares, drivers and safety', desc: 'How Crüz works: naming your price, the fare floor and suggested fare, no surge pricing, the flat $3 fee, tips, cancellations, driving requirements and safety.', path: '/faq', graph }) + '\n' + header('FAQ') + `

<main id="main">
  <section class="city-hero" style="min-height:62svh">
    ${img('canal-walk', 'The Indianapolis Canal Walk at dusk', { eager: true })}
    <div class="wrap">
      ${crumbNav(trail)}
      <span class="eyebrow reveal">Questions</span>
      <h1 class="reveal d1">The fine print, <em>in plain English.</em></h1>
      <p class="lede reveal d2">Everything about naming your price, what drivers keep, and how we keep rides safe.</p>
    </div>
  </section>
  <section class="section">
    <div class="wrap">
      ${FAQ.map(([g, qs]) => `<div class="faq-group">
        <h2 class="reveal">${g}</h2>
        <div class="faq reveal">
          ${qs.map(([q, a]) => `<details><summary>${q}</summary><div class="a"><p>${a}</p></div></details>`).join('\n          ')}
        </div>
      </div>`).join('\n      ')}
      <p class="table-note reveal" style="margin-top:40px">Still stuck? Email <a href="mailto:support@gocruz.app">support@gocruz.app</a> or visit <a href="/support">Support</a>.</p>
    </div>
  </section>
${ctaBand()}
</main>

` + footer();
}

// ---------- Fare calculator ----------
function farePage() {
  const trail = [['Home', '/'], ['Fare calculator', '/fare-calculator']];
  const graph = ld(ORG, crumbs(trail), { '@type': 'WebApplication', name: 'Crüz fare calculator', url: SITE + '/fare-calculator', applicationCategory: 'TravelApplication', operatingSystem: 'Any', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } });
  const dists = [1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 40, 50];
  return head({ title: 'Rideshare fare calculator: see what your driver keeps | Crüz', desc: 'Estimate a Crüz rideshare fare for any distance. See the lowest offer allowed, the suggested fare, and exactly how it splits between driver pay, insurance, card fees and a flat $3.', path: '/fare-calculator', graph }) + '\n' + header('Ride') + `

<main id="main">
  <section class="city-hero" style="min-height:62svh">
    ${img('mass-ave', 'Massachusetts Avenue in Indianapolis at night', { eager: true })}
    <div class="wrap">
      ${crumbNav(trail)}
      <span class="eyebrow reveal">Fare calculator</span>
      <h1 class="reveal d1">See the split <em>before you ride.</em></h1>
      <p class="lede reveal d2">Pick a distance and an offer. You’ll see the lowest offer allowed, the suggested fare, and exactly where every dollar goes.</p>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      ${CALC}
    </div>
  </section>

  <section class="section alt">
    <div class="wrap">
      <div class="section-head">
        <span class="eyebrow reveal">By distance</span>
        <h2 class="reveal d1">Fares at a glance.</h2>
      </div>
      <div class="table-scroll reveal"><table class="fare-table">
        <thead><tr><th scope="col">Trip</th><th scope="col">Lowest offer</th><th scope="col">Suggested</th><th scope="col">Insurance</th><th scope="col">Card fees</th><th scope="col">Crüz</th><th scope="col">Driver keeps</th></tr></thead>
        <tbody>
          ${dists.map((mi) => { const p = priced(mi); return `<tr><td><b>${mi} mi</b></td><td>${usd(p.floor)}</td><td><b>${usd(p.sugg)}</b></td><td>${usd(insurance(mi))}</td><td>${usd(processing(p.sugg))}</td><td>$3.00</td><td class="amb"><b>${usd(p.keep)}</b><small>${usd(Math.round(p.keep / mi))}/mi</small></td></tr>`; }).join('\n          ')}
        </tbody>
      </table></div>
      <p class="table-note">At the suggested fare, before tips. Launch defaults; the app shows live numbers for your state and exact route.</p>
    </div>
  </section>

  <section class="section">
    <div class="wrap prose">
      <span class="eyebrow reveal">How a fare is built</span>
      <h2 class="reveal d1">Four parts. One of them is ours.</h2>
      <p class="reveal"><b>Driver pay.</b> Everything that’s left. The lowest offer allowed guarantees the driver at least $4.50, or $1.15 per trip mile, whichever is more. The suggested fare aims for about $1.40 per mile.</p>
      <p class="reveal"><b>Rideshare insurance.</b> $0.28 per mile, passed through at cost and charged on actual GPS miles.</p>
      <p class="reveal"><b>Card processing.</b> About 2.9% + 30¢, which goes to the card network, not to us.</p>
      <p class="reveal"><b>Crüz.</b> A flat $3.00 booking fee. It doesn’t grow when you offer more, so every extra dollar you offer goes to your driver, minus the card fee.</p>
      <p class="reveal">Tips aren’t in the table because they go 100% to the driver, and we cover the card fee on them.</p>
    </div>
  </section>
${ctaBand()}
</main>

` + footer();
}

// ---------- Write generated pages ----------
const out = (rel, html) => { const p = join(ROOT, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, html); };
out('index.html', home());
out('indiana/index.html', indiana());
for (const c of CITIES) out(`indiana/${c.slug}.html`, cityPage(c));
out('faq.html', faqPage());
out('fare-calculator.html', farePage());

// ---------- Patch hand-written pages ----------
const PATCH = {
  'drive.html': { active: 'Drive', trail: [['Home', '/'], ['Drive', '/drive']], imgs: [['/assets/img/driver.webp', '/assets/img/driver-1280.webp'], ['<img src="/assets/img/city.webp" alt="Highways and city streets lit up at night"', '<img src="/assets/img/hero-skyline-1280.webp" alt="The Indianapolis skyline at dusk"'], ['/assets/img/hero.webp', '/assets/img/stadium-night-1920.webp']] },
  'safety.html': { active: 'Safety', trail: [['Home', '/'], ['Safety', '/safety']], imgs: [['/assets/img/rider.webp', '/assets/img/rider-1280.webp'], ['<img src="/assets/img/hero.webp" alt="View from the back seat of a car at night"', '<img src="/assets/img/mass-ave-1280.webp" alt="Massachusetts Avenue in Indianapolis at night"'], ['/assets/img/city.webp', '/assets/img/monument-circle-1920.webp']] },
  'support.html': { trail: [['Home', '/'], ['Support', '/support']] },
  'privacy.html': { trail: [['Home', '/'], ['Privacy', '/privacy']] },
  'terms.html': { trail: [['Home', '/'], ['Terms', '/terms']] },
  '404.html': { imgs: [['/assets/img/city.webp', '/assets/img/hero-skyline-1920.webp']] },
};
for (const [file, opt] of Object.entries(PATCH)) {
  const p = join(ROOT, file);
  let s = readFileSync(p, 'utf8');
  const hm = s.match(/<header class="site-header( solid)?">[\s\S]*?<\/header>/);
  if (hm) {
    const cta = hm[0].match(/<a class="btn btn-primary btn-sm" href="([^"]+)">([^<]+)<\/a>/);
    s = s.replace(/<a class="skip"[^>]*>[^<]*<\/a>\s*<header class="site-header( solid)?">[\s\S]*?<\/header>/, header(opt.active || '', { solid: !!hm[1], cta: cta ? [cta[2], cta[1]] : undefined }));
  }
  s = s.replace(/<footer class="site-footer">[\s\S]*?<\/html>\s*$/, footer());
  s = s.replace(/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${SITE}/assets/img/og-indianapolis.jpg">`);
  if (!s.includes("classList.add('js')")) s = s.replace('<link rel="stylesheet" href="/assets/css/site.css">', `<link rel="stylesheet" href="/assets/css/site.css">\n  <script>document.documentElement.classList.add('js')</script>`);
  for (const [a, b] of opt.imgs || []) s = s.split(a).join(b);
  if (opt.trail) {
    s = s.replace(/\n  <script type="application\/ld\+json">[\s\S]*?<\/script>/, '');
    s = s.replace('</head>', `  <script type="application/ld+json">${JSON.stringify(ld(ORG, crumbs(opt.trail)))}</script>\n</head>`);
  }
  writeFileSync(p, s);
}

// ---------- Sitemap ----------
const urls = ['/', '/indiana', ...CITIES.map((c) => '/indiana/' + c.slug), '/fare-calculator', '/faq', '/drive', '/safety', '/support', '/privacy', '/terms'];
writeFileSync(join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${SITE}${u}</loc><lastmod>${TODAY}</lastmod></url>`).join('\n')}\n</urlset>\n`);
console.log('Built', 4 + CITIES.length, 'pages, patched', Object.keys(PATCH).length, 'pages, sitemap with', urls.length, 'URLs');
