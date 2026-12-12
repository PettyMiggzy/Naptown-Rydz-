// Crüz site: header, mobile menu, scroll reveal, fare calculator, legal-page TOC.
(() => {
  const header = document.querySelector('.site-header');
  const menuBtn = document.querySelector('.menu-btn');

  if (header) {
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  if (menuBtn && header) {
    menuBtn.addEventListener('click', () => {
      const open = header.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', String(open));
      menuBtn.textContent = open ? 'Close' : 'Menu';
    });
    header.querySelectorAll('.nav-links a').forEach((a) =>
      a.addEventListener('click', () => {
        header.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
        menuBtn.textContent = 'Menu';
      }),
    );
  }

  // Reveal on scroll
  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }),
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
    );
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('in'));
  }

  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });

  // ---------- Fare calculator ----------
  // Mirrors src/core/pricing.ts with the launch defaults (DEFAULT_PRICING). All math in cents.
  const CFG = {
    platformProfitCents: 300,
    driverMinCents: 450,
    driverMinPerMileCents: 115,
    driverSuggestedPerMileCents: 140,
    suggestedMinBumpCents: 150,
    insuranceRateCentsPerMile: 28,
    processingFeeBps: 290,
    processingFeeFixedCents: 30,
  };
  const insurance = (mi) => Math.ceil(Math.max(0, mi) * CFG.insuranceRateCentsPerMile - 1e-9);
  const processing = (t) => Math.round((t * CFG.processingFeeBps) / 10000) + CFG.processingFeeFixedCents;
  const grossUp = (net) => {
    let t = Math.max(net, Math.floor(((net + CFG.processingFeeFixedCents) * 10000) / (10000 - CFG.processingFeeBps)) - 2);
    while (t - processing(t) < net) t += 1;
    return t;
  };
  const floorPay = (mi) => Math.max(CFG.driverMinCents, Math.ceil(mi * CFG.driverMinPerMileCents - 1e-9));
  const floorBid = (mi) => grossUp(floorPay(mi) + insurance(mi) + CFG.platformProfitCents);
  const suggested = (mi) =>
    grossUp(Math.max(floorPay(mi) + CFG.suggestedMinBumpCents, Math.ceil(mi * CFG.driverSuggestedPerMileCents - 1e-9)) + insurance(mi) + CFG.platformProfitCents);
  const usd = (c) => '$' + (c / 100).toFixed(2);

  const calc = document.querySelector('[data-calc]');
  if (calc) {
    const miles = calc.querySelector('#miles');
    const offer = calc.querySelector('#offer');
    const $ = (sel) => calc.querySelector(sel);
    let touchedOffer = false;

    const paint = (input) => {
      const p = ((input.value - input.min) / (input.max - input.min)) * 100;
      input.style.setProperty('--p', p + '%');
    };

    const render = () => {
      const mi = Number(miles.value);
      const floor = floorBid(mi);
      const sugg = suggested(mi);

      // Offer slider tracks the trip: floor .. 2.5x suggested, in 50c steps
      offer.min = String(Math.ceil(floor / 50) * 50);
      offer.max = String(Math.max(Number(offer.min) + 1000, Math.ceil((sugg * 2.5) / 50) * 50));
      if (!touchedOffer) offer.value = String(Math.ceil(sugg / 50) * 50);
      if (Number(offer.value) < Number(offer.min)) offer.value = offer.min;

      const fare = Number(offer.value);
      const proc = processing(fare);
      const ins = insurance(mi);
      const plat = CFG.platformProfitCents;
      const driver = Math.max(0, fare - proc - ins - plat);
      const perMile = mi > 0 ? driver / mi : 0;

      $('#milesOut').textContent = mi.toFixed(mi < 10 ? 1 : 0) + ' mi';
      $('#offerOut').textContent = usd(fare);
      $('#floorOut').textContent = usd(floor);
      $('#suggOut').textContent = usd(sugg);
      $('#driverBig').textContent = usd(driver);
      $('#driverPct').textContent = Math.round((driver / fare) * 100) + '% of your ' + usd(fare);
      $('#lgDriver').textContent = usd(driver);
      $('#lgIns').textContent = usd(ins);
      $('#lgProc').textContent = usd(proc);
      $('#lgPlat').textContent = usd(plat);
      $('#perMile').textContent = usd(Math.round(perMile)) + '/mi';

      const pct = (c) => (c / fare) * 100 + '%';
      $('.b-driver').style.width = pct(driver);
      $('.b-ins').style.width = pct(ins);
      $('.b-proc').style.width = pct(proc);
      $('.b-plat').style.width = pct(plat);

      const note = $('#floorNote');
      if (fare <= floor + 49) {
        note.className = 'floor-note warn';
        note.textContent = 'That’s right at the floor. It’s allowed, but drivers may wait for a better offer. You can bump it later.';
      } else if (fare < sugg) {
        note.className = 'floor-note';
        note.textContent = 'Above the floor, below suggested. Fine on a slow night — bump it if nobody bites in 10 minutes.';
      } else {
        note.className = 'floor-note';
        note.textContent = 'At or above suggested. Expect a driver to grab this one fast.';
      }
      paint(miles);
      paint(offer);
    };

    miles.addEventListener('input', render);
    offer.addEventListener('input', () => { touchedOffer = true; render(); });
    miles.addEventListener('change', () => { touchedOffer = false; render(); });
    render();
  }

  // ---------- Demo board (sample rides, real pricing math) ----------
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ACCEPT_RADIUS = 5;
  const POOL = [
    ['Broad Ripple', 'Downtown', 7.4, 17], ['Fountain Square', 'Indianapolis Airport', 11.8, 19],
    ['Mass Ave', 'Carmel Arts District', 17.6, 27], ['Irvington', 'Lucas Oil Stadium', 6.1, 14],
    ['Butler-Tarkington', 'Castleton', 6.8, 15], ['Speedway', 'Mass Ave', 7.9, 16],
    ['Keystone at the Crossing', 'Fishers', 8.3, 15], ['Bates-Hendricks', 'IU Health Methodist', 3.2, 9],
    ['Herron-Morton', 'Broad Ripple', 5.1, 12], ['Garfield Park', 'Greenwood', 8.9, 16],
    ['Meridian-Kessler', 'Downtown', 5.6, 13], ['Downtown', 'Noblesville', 22.4, 30],
    ['Fletcher Place', 'Butler University', 7.1, 16], ['Old Northside', 'Beech Grove', 7.6, 15],
  ];
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const half = (c) => Math.round(c / 50) * 50;
  let rideSeq = 0;

  const netOf = (r) => r.bid - processing(r.bid) - insurance(r.miles + r.pickup) - CFG.platformProfitCents + r.tip;
  const makeRide = (over = {}) => {
    const [from, to, miles, mins] = pick(POOL);
    const sugg = suggested(miles);
    const bid = Math.max(Math.ceil(floorBid(miles) / 50) * 50, half(sugg * rand(0.94, 1.22)));
    const r = {
      id: 'r' + ++rideSeq, from, to, miles, mins, bid, raisedFrom: null,
      tip: Math.random() < 0.35 ? pick([100, 200, 300, 500]) : 0,
      pickup: Math.round(rand(0.4, 7.2) * 10) / 10, fresh: true, ...over,
    };
    return r;
  };
  const canAccept = (r) => r.pickup <= ACCEPT_RADIUS;
  const perMile = (r) => netOf(r) / (r.miles + r.pickup);

  function rideHTML(r, opts) {
    const net = netOf(r);
    const tags = [];
    if (r.mine) tags.push('<span class="pill you">Your ride</span>');
    else if (r.raisedNow) tags.push('<span class="pill up">Raised</span>');
    else if (r.fresh) tags.push('<span class="pill new">New</span>');
    if (r.tip && !r.mine) tags.push('<span class="pill tip">+' + usd(r.tip).replace('.00', '') + ' tip</span>');
    const offer = 'Rider offers ' + usd(r.bid) + (r.raisedFrom ? ' <s>' + usd(r.raisedFrom) + '</s>' : '') + (r.tip ? ' + ' + usd(r.tip) + ' tip' : '');
    let action;
    if (r.accepted) action = '<p class="ride-unlock">Accepted · exact pickup unlocked: ' + r.street + '</p>';
    else if (!canAccept(r)) action = '<button class="ride-btn" type="button" disabled>Get ' + (r.pickup - ACCEPT_RADIUS).toFixed(1) + ' mi closer to unlock</button>';
    else action = '<button class="ride-btn" type="button" data-accept="' + r.id + '"' + (opts.mini ? ' tabindex="-1"' : '') + '>Accept</button>';
    const cls = ['ride', r.fresh && !reduceMotion ? 'enter' : '', r.raisedNow ? 'flash' : '', r.mine ? 'mine' : '', r.accepted ? 'done' : '', canAccept(r) ? '' : 'locked', r.leaving ? 'leave' : ''].join(' ');
    return '<article class="' + cls + '" data-id="' + r.id + '">' +
      '<div class="ride-tags">' + tags.join('') + '</div>' +
      '<div class="ride-net">' + usd(net) + '<small>net · ' + usd(Math.round(perMile(r))) + '/mi</small></div>' +
      '<div class="ride-offer">' + offer + '</div>' +
      '<div class="ride-route">' + r.from + ' → ' + r.to + '</div>' +
      '<div class="ride-meta">' + r.miles + ' mi · ' + r.mins + ' min · ' + r.pickup + ' mi to pickup</div>' +
      action + '</article>';
  }

  const STREETS = ['N Meridian St & E 54th St', 'College Ave & E 62nd St', 'Virginia Ave & Prospect St', 'E Washington St & N Ritter Ave', 'W 10th St & N Pennsylvania St'];

  function Board(el, opts = {}) {
    const max = opts.mini ? 3 : 4;
    let rows = Array.from({ length: max }, () => makeRide({ fresh: false }));
    let timer = null;
    let visible = false;
    const self = { rows: () => rows };

    const sorted = () => {
      const mine = rows.filter((r) => r.mine);
      const rest = rows.filter((r) => !r.mine).sort((a, b) => Number(canAccept(b)) - Number(canAccept(a)) || perMile(b) - perMile(a));
      return [...mine, ...rest].slice(0, max + 1);
    };
    const render = () => {
      el.innerHTML = sorted().map((r) => rideHTML(r, opts)).join('');
      rows.forEach((r) => { r.fresh = false; r.raisedNow = false; });
    };
    const removeLater = (r, ms = 450) => { r.leaving = true; render(); setTimeout(() => { rows = rows.filter((x) => x !== r); render(); }, ms); };

    const tick = () => {
      const others = rows.filter((r) => !r.mine && !r.accepted && !r.leaving);
      const roll = Math.random();
      if (others.length >= max && roll < 0.45) removeLater(pick(others)); // taken by another driver
      else if (others.length && roll < 0.65) {
        const r = pick(others);
        if (!r.raisedFrom) { r.raisedFrom = r.bid; r.bid += pick([100, 200]); r.raisedNow = true; render(); } // rider bumped it
        else { rows.push(makeRide()); render(); }
      } else if (others.length < max + 1) { rows.push(makeRide()); render(); }
      else removeLater(pick(others));
    };
    const start = () => { if (!timer && !reduceMotion && visible) timer = setInterval(tick, opts.mini ? 3200 : 3800); };
    const stop = () => { clearInterval(timer); timer = null; };

    if (!opts.mini) {
      el.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-accept]');
        if (!btn) return;
        const r = rows.find((x) => x.id === btn.dataset.accept);
        if (!r) return;
        r.accepted = true; r.street = r.street || pick(STREETS);
        render();
        if (r.mine) opts.onAcceptMine?.(r);
        else setTimeout(() => removeLater(r), 2600);
      });
    }
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : stop(); }, { threshold: 0.15 }).observe(el);
    } else { visible = true; start(); }

    self.addMine = (r) => { rows.forEach((x) => { if (x.mine) x.mine = false; }); rows.unshift(r); render(); };
    self.removeMine = () => { rows = rows.filter((r) => !r.mine); render(); };
    self.acceptMine = () => { const r = rows.find((x) => x.mine && !x.accepted); if (r) el.querySelector('[data-accept="' + r.id + '"]')?.click(); };
    render();
    return self;
  }

  document.querySelectorAll('[data-board]').forEach((el) => {
    if (el.closest('[data-demo]')) return; // the rider+driver demo wires its own board
    Board(el, { mini: el.dataset.board === 'mini' });
  });

  // ---------- Rider + driver demo ----------
  const demo = document.querySelector('[data-demo]');
  if (demo) {
    const screen = demo.querySelector('[data-rider]');
    const TRIP = { from: 'Meridian-Kessler', to: 'Fountain Square', miles: 6.4, mins: 15, pickup: 0.9 };
    const floor = Math.ceil(floorBid(TRIP.miles) / 50) * 50;
    const sugg = Math.ceil(suggested(TRIP.miles) / 50) * 50;
    const DRIVERS = [['Jordan', 'Gray Honda Civic'], ['Maria', 'Blue Toyota Camry'], ['Dee', 'White Hyundai Elantra'], ['Andre', 'Black Ford Fusion']];
    let offer = sugg; let tip = 0; let countdown = null; let autoAccept = null;

    const board = Board(demo.querySelector('[data-board]'), {
      onAcceptMine: () => { clearTimeout(autoAccept); setTimeout(showAccepted, 700); },
    });

    // Same formula as the board: insurance covers the driver's pickup miles too.
    const keeps = () => offer - processing(offer) - insurance(TRIP.miles + TRIP.pickup) - CFG.platformProfitCents + tip;

    function showCompose() {
      clearInterval(countdown); clearTimeout(autoAccept);
      screen.innerHTML =
        '<div class="r-card"><div class="r-leg"><span>From</span><b>' + TRIP.from + '</b><span>To</span><b>' + TRIP.to + '</b></div>' +
        '<div class="r-trip">' + TRIP.miles + ' mi · about ' + TRIP.mins + ' min</div></div>' +
        '<div class="r-card"><div class="demo-label">Your offer</div>' +
        '<div class="r-amount"><button class="r-step" type="button" data-step="-50" aria-label="Lower offer by 50 cents">−</button>' +
        '<output aria-live="polite">' + usd(offer) + '</output>' +
        '<button class="r-step" type="button" data-step="50" aria-label="Raise offer by 50 cents">+</button></div>' +
        '<div class="r-hint">Lowest allowed ' + usd(floor) + ' · suggested ' + usd(sugg) + '</div>' +
        '<div class="r-tips" role="group" aria-label="Pre-tip">' + [0, 100, 200, 300].map((t) => '<button type="button" data-tip="' + t + '" aria-pressed="' + (t === tip) + '">' + (t ? '+' + usd(t).replace('.00', '') + ' tip' : 'No tip') + '</button>').join('') + '</div>' +
        '<div class="r-keep"><span>Your driver keeps</span><b>' + usd(keeps()) + '</b></div></div>' +
        '<button class="r-cta" type="button" data-post>Post my offer</button>';
      screen.querySelector('[data-step="-50"]').disabled = offer - 50 < floor;
    }

    function showWaiting() {
      let left = 15 * 60;
      screen.innerHTML =
        '<div class="r-card"><div class="demo-label">Offer is live</div><div class="r-big">' + usd(offer) + (tip ? ' + ' + usd(tip) + ' tip' : '') + '</div>' +
        '<div class="r-trip">' + TRIP.from + ' → ' + TRIP.to + '</div>' +
        '<div class="r-keep"><span>Expires in</span><span class="r-timer" data-timer>15:00</span></div></div>' +
        '<div class="r-card"><p class="r-nudge">Drivers nearby can see it now. Play the driver: tap <b>Accept</b> on your ride on the board.</p>' +
        '<div class="r-hint">Your card isn’t charged yet. We only place a hold once a driver accepts.</div></div>' +
        '<button class="r-cta ghost" type="button" data-cancel>Cancel offer</button>';
      const t = screen.querySelector('[data-timer]');
      countdown = setInterval(() => { left -= 1; t.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'); }, 1000);
      const mine = { id: 'mine' + ++rideSeq, from: TRIP.from, to: TRIP.to, miles: TRIP.miles, mins: TRIP.mins, pickup: TRIP.pickup, bid: offer, tip, raisedFrom: null, mine: true, fresh: true, street: 'N Meridian St & E 54th St' };
      board.addMine(mine);
      autoAccept = setTimeout(() => board.acceptMine(), 12000);
    }

    function showAccepted() {
      clearInterval(countdown);
      const [name, car] = pick(DRIVERS);
      const pin = String(Math.floor(1000 + Math.random() * 9000)).split('');
      screen.innerHTML =
        '<div class="r-card"><div class="demo-label"><b>Accepted</b></div><div class="r-big">' + name + ' is on the way</div>' +
        '<div class="r-trip">' + car + ' · about 3 min away · 4.9 rating</div></div>' +
        '<div class="r-card"><div class="demo-label">Your pickup PIN</div><div class="r-pin">' + pin.map((d) => '<b>' + d + '</b>').join('') + '</div>' +
        '<div class="r-hint">Only you can see this. ' + name + ' must enter it before the trip can start.</div></div>' +
        '<button class="r-cta ghost" type="button" data-reset>Try it again</button>';
    }

    screen.addEventListener('click', (e) => {
      const step = e.target.closest('[data-step]');
      const t = e.target.closest('[data-tip]');
      if (step) { offer = Math.max(floor, offer + Number(step.dataset.step)); showCompose(); screen.querySelector('[data-step="' + step.dataset.step + '"]')?.focus(); }
      else if (t) { tip = Number(t.dataset.tip); showCompose(); }
      else if (e.target.closest('[data-post]')) showWaiting();
      else if (e.target.closest('[data-cancel]')) { board.removeMine(); showCompose(); }
      else if (e.target.closest('[data-reset]')) { board.removeMine(); offer = sugg; tip = 0; showCompose(); }
    });
    showCompose();
  }

  // ---------- Legal TOC highlight ----------
  const tocLinks = [...document.querySelectorAll('.toc a[href^="#"]')];
  if (tocLinks.length && 'IntersectionObserver' in window) {
    const map = new Map(tocLinks.map((a) => [a.getAttribute('href').slice(1), a]));
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) {
          tocLinks.forEach((a) => a.classList.remove('active'));
          map.get(e.target.id)?.classList.add('active');
        }
      }),
      { rootMargin: '-20% 0px -70% 0px' },
    );
    map.forEach((_, id) => { const el = document.getElementById(id); if (el) io.observe(el); });
  }
})();
