// Crüz site: header, menu, reveal, fare calculator, ride board, legal TOC, plus the
// cinematic layer (hero film + markers, story player, count-ups, parallax, galleries).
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
    platformFeeCapCents: 300,
    platformFeeBaseCents: 75,
    platformFeePerMileCents: 25,
    driverMinCents: 450,
    driverMinPerMileCents: 115,
    driverSuggestedPerMileCents: 125,
    suggestedMinBumpCents: 100,
    insuranceRateCentsPerMile: 28,
    processingFeeBps: 290,
    processingFeeFixedCents: 30,
  };
  const insurance = (mi) => Math.ceil(Math.max(0, mi) * CFG.insuranceRateCentsPerMile - 1e-9);
  // Crüz fee: 75c + 25c per trip mile, never more than $3. Set from the trip's miles.
  const platformFee = (mi) =>
    Math.min(CFG.platformFeeCapCents, CFG.platformFeeBaseCents + Math.ceil(Math.max(0, mi) * CFG.platformFeePerMileCents - 1e-9));
  const processing = (t) => Math.round((t * CFG.processingFeeBps) / 10000) + CFG.processingFeeFixedCents;
  const grossUp = (net) => {
    let t = Math.max(net, Math.floor(((net + CFG.processingFeeFixedCents) * 10000) / (10000 - CFG.processingFeeBps)) - 2);
    while (t - processing(t) < net) t += 1;
    return t;
  };
  const floorPay = (mi) => Math.max(CFG.driverMinCents, Math.ceil(mi * CFG.driverMinPerMileCents - 1e-9));
  const floorBid = (mi) => grossUp(floorPay(mi) + insurance(mi) + platformFee(mi));
  const suggested = (mi) =>
    grossUp(Math.max(floorPay(mi) + CFG.suggestedMinBumpCents, Math.ceil(mi * CFG.driverSuggestedPerMileCents - 1e-9)) + insurance(mi) + platformFee(mi));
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
      const plat = platformFee(mi);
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

  const netOf = (r) => r.bid - processing(r.bid) - insurance(r.miles + r.pickup) - platformFee(r.miles) + r.tip;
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
    Board(el, { mini: el.dataset.board === 'mini' });
  });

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
  window.CRUZ = { CFG, insurance, processing, platformFee, floorBid, suggested, usd };
})();

// ---------- Cinematic layer ----------
(() => {
  const P = window.CRUZ; if (!P) return;
  const { CFG, insurance, processing, platformFee, floorBid, suggested, usd } = P;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const saveData = navigator.connection && navigator.connection.saveData;
  const onScreen = (el, cb, threshold = 0.1) => {
    if (!('IntersectionObserver' in window)) { cb(true); return; }
    new IntersectionObserver(([e]) => cb(e.isIntersecting), { threshold }).observe(el);
  };
  const keeps = (offer, miles, pickup, tip = 0) => offer - processing(offer) - insurance(miles + pickup) - platformFee(miles) + tip;
  const half = (c) => Math.ceil(c / 50) * 50;

  // ---- Hero film + markers ----
  const cine = document.querySelector('[data-cine]');
  if (cine) {
    const media = cine.querySelector('.cine-media');
    const video = media.querySelector('video');
    const stage = cine.querySelector('.cine-stage');
    const VW = 1920, VH = 1080, POSX = 0.58, POSY = 0.5;
    if (video && !reduce && !saveData) {
      const src = innerWidth < 900 ? video.dataset.srcSm : video.dataset.src;
      video.src = src;
      video.addEventListener('playing', () => video.classList.add('on'), { once: true });
      onScreen(cine, (v) => { if (v) video.play().catch(() => {}); else video.pause(); }, 0.01);
    }
    let W = 0, H = 0, S = 1;
    const fit = () => {
      W = cine.clientWidth; H = cine.clientHeight; S = Math.max(W / VW, H / VH);
      const dw = VW * S, dh = VH * S;
      Object.assign(stage.style, { left: (W - dw) * POSX + 'px', top: (H - dh) * POSY + 'px', width: dw + 'px', height: dh + 'px' });
    };
    fit(); addEventListener('resize', fit, { passive: true });

    // Offer pins over the city, placed in video space (fractions of the frame) on rooftops and
    // streets below the skyline. Each pin plays one ride: offer -> accepted -> what the driver keeps,
    // then fades and reappears somewhere else.
    const SPOTS_XY = [[0.62, 0.58], [0.80, 0.66], [0.70, 0.78], [0.88, 0.52], [0.55, 0.70], [0.93, 0.74], [0.75, 0.47], [0.60, 0.86]];
    const SPOTS = [['Mass Ave', 'Fountain Sq', 2.1], ['Broad Ripple', 'Downtown', 7.4], ['Butler', 'Lucas Oil', 6.5], ['Downtown', 'IND', 16.2], ['Irvington', 'Mass Ave', 5.4], ['Speedway', 'Downtown', 6.8], ['Carmel', 'Downtown', 17.1]];
    const icon = '/icon-192.png';
    const LIFE = 9; // seconds per pin
    const marks = [];
    const used = new Set();
    // Phones: the headline fills the frame, so pins only use the open strips above the eyebrow
    // and between the buttons and the stats, two at a time. Spots are [x as a share of width, zone].
    const narrow = () => W <= 760;
    const MOBILE_XY = [[0.27, 0], [0.73, 0], [0.27, 1], [0.73, 1]];
    const PIN_H = 74; // car dot to the top of the pin
    let ZONES = [null, null];
    const zones = () => {
      if (!narrow()) return;
      const c = cine.getBoundingClientRect();
      const rel = (sel) => { const e = cine.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top - c.top, bottom: b.bottom - c.top }; };
      const eyebrow = rel('.eyebrow'), actions = rel('.hero-actions'), foot = rel('.cine-foot');
      const top = eyebrow && eyebrow.top - 8, bottom = actions && foot && foot.top - 14;
      ZONES = [
        top != null && top - PIN_H >= 66 ? top : null,
        bottom != null && bottom - PIN_H >= actions.bottom + 8 ? bottom : null,
      ];
    };
    const pickSpot = (m) => {
      const list = narrow() ? MOBILE_XY : SPOTS_XY;
      if (narrow() && m.idx >= 2) return null;
      const free = list.map((_, i) => i).filter((i) => !used.has(i) && (!narrow() || ZONES[list[i][1]] != null));
      if (!free.length) return null;
      const i = free[Math.floor(Math.random() * free.length)];
      used.add(i);
      return i;
    };
    const label = (m, b, s, ok) => {
      m.b.textContent = b; m.s.textContent = s; m.s.className = ok ? 'ok' : '';
      m.pin.classList.remove('pop'); void m.pin.offsetWidth; m.pin.classList.add('pop');
    };
    function reset(m, age) {
      if (m.spot != null) used.delete(m.spot);
      m.spot = null;
      m.spot = pickSpot(m);
      const [from, to, mi] = SPOTS[Math.floor(Math.random() * SPOTS.length)];
      const offer = half(suggested(mi) * (0.95 + Math.random() * 0.25));
      m.trip = { from, to, mi, offer, keep: keeps(offer, mi, 1.1) };
      m.age = age; m.phase = -1;
    }
    const place = (m) => {
      const life = Math.max(0, Math.min(1, m.age / 0.5, (LIFE - m.age) / 0.6));
      if (narrow()) {
        const sp = m.spot == null ? null : MOBILE_XY[m.spot];
        const zy = sp && ZONES[sp[1]];
        if (zy == null) { m.el.style.opacity = '0'; return; }
        const px = sp[0] * W - parseFloat(stage.style.left || 0), py = zy - parseFloat(stage.style.top || 0);
        m.el.style.transform = 'translate(' + px.toFixed(1) + 'px,' + py.toFixed(1) + 'px)';
        m.el.style.opacity = life.toFixed(2);
        return;
      }
      if (m.spot == null || m.spot >= SPOTS_XY.length) { m.el.style.opacity = '0'; return; }
      const [x, y] = SPOTS_XY[m.spot];
      m.el.style.transform = 'translate(' + (x * VW * S).toFixed(1) + 'px,' + (y * VH * S).toFixed(1) + 'px)';
      // Keep pins off the headline (left side on wide screens) and inside the frame.
      const sx = (x * VW * S + parseFloat(stage.style.left || 0)) / W;
      const clear = W > 900 ? 0.5 : 0;
      const edge = Math.max(0, Math.min(1, (sx - clear) / 0.06, (1.02 - sx) / 0.06));
      m.el.style.opacity = (edge * life).toFixed(2);
    };
    const tick = (m) => {
      const ph = m.age < 3 ? 0 : m.age < 6 ? 1 : 2;
      if (ph === m.phase || m.slim) return;
      m.phase = ph;
      if (ph === 0) label(m, usd(m.trip.offer), 'OFFER');
      else if (ph === 1) label(m, 'Accepted', '✓ ' + m.trip.to.toUpperCase(), true);
      else label(m, usd(m.trip.keep), 'DRIVER KEEPS');
    };
    for (let i = 0; i < 4; i++) {
      const el = document.createElement('div');
      const slim = i === 3;
      el.className = 'mk' + (slim ? ' slim' : '') + (i % 2 ? ' hi' : '');
      el.innerHTML = '<i class="mk-car"></i><i class="mk-stem"></i><div class="mk-pin"><img src="' + icon + '" alt=""><b></b><small></small></div>';
      stage.appendChild(el);
      const m = { el, slim, idx: i, spot: null, pin: el.querySelector('.mk-pin'), b: el.querySelector('b'), s: el.querySelector('small') };
      // Stagger the pins so they never change at the same moment.
      reset(m, reduce ? 1 : -i * (LIFE / 4));
      marks.push(m);
    }
    // Re-measure the open strips once fonts settle and on resize; a switch between phone and wide
    // layouts gives every pin a fresh spot from the right list.
    let wasNarrow = narrow();
    const relayout = () => {
      zones();
      if (narrow() !== wasNarrow) { wasNarrow = narrow(); used.clear(); marks.forEach((m) => { m.spot = null; m.spot = pickSpot(m); }); }
      marks.forEach(place);
    };
    zones();
    marks.forEach((m) => { if (m.spot == null) m.spot = pickSpot(m); });
    marks.forEach((m) => { if (m.age >= 0) tick(m); place(m); });
    addEventListener('resize', relayout, { passive: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);
    addEventListener('load', relayout);
    if (!reduce) {
      let last = 0, raf = 0, live = false;
      const step = (ts) => {
        const dt = Math.min(0.05, (ts - (last || ts)) / 1000); last = ts;
        for (const m of marks) {
          m.age += dt;
          if (m.age >= LIFE) reset(m, 0);
          if (m.age >= 0) tick(m);
          place(m);
        }
        raf = requestAnimationFrame(step);
      };
      onScreen(cine, (v) => { if (v && !live) { live = true; last = 0; raf = requestAnimationFrame(step); } else if (!v && live) { live = false; cancelAnimationFrame(raf); } }, 0.01);
    }
  }

  // ---- Story player: a rider and a driver phone, scripted ----
  const story = document.querySelector('[data-story]');
  if (story) {
    const tabs = [...story.querySelectorAll('[data-step]')];
    const R = story.querySelector('[data-phone="rider"]');
    const D = story.querySelector('[data-phone="driver"]');
    const TRIP = { from: 'Meridian-Kessler', to: 'Fountain Square', mi: 6.4, mins: 15, pickup: 0.9 };
    const sugg = half(suggested(TRIP.mi)), floorTxt = usd(floorBid(TRIP.mi)), suggTxt = usd(suggested(TRIP.mi));
    const FINAL = sugg + 100, TIP = 200;
    const OTHERS = [
      { from: 'Broad Ripple', to: 'Downtown', mi: 7.4, mins: 17, pickup: 1.6, offer: half(suggested(7.4) * 1.05), tip: 0 },
      { from: 'Irvington', to: 'Lucas Oil Stadium', mi: 6.1, mins: 14, pickup: 3.2, offer: half(suggested(6.1)), tip: 100 },
    ];
    const net = (r) => keeps(r.offer, r.mi, r.pickup, r.tip);
    const card = (r, o = {}) => '<article class="ride' + (o.cls ? ' ' + o.cls : '') + '"><div class="ride-tags">' + (o.tags || '') + '</div>' +
      '<div class="ride-net">' + usd(net(r)) + '<small>net · ' + usd(Math.round(net(r) / (r.mi + r.pickup))) + '/mi</small></div>' +
      '<div class="ride-offer">Rider offers ' + usd(r.offer) + (r.tip ? ' + ' + usd(r.tip) + ' tip' : '') + '</div>' +
      '<div class="ride-route">' + r.from + ' → ' + r.to + '</div><div class="ride-meta">' + r.mi + ' mi · ' + r.mins + ' min · ' + r.pickup + ' mi away</div>' + (o.foot || '') + '</article>';
    const mine = { ...TRIP, offer: FINAL, tip: TIP };
    const board = (top) => (top || '') + OTHERS.map((r) => card(r, { foot: '<button class="ride-btn" type="button" tabindex="-1">Accept</button>' })).join('');
    const compose = (offer, tip) => '<div class="r-card"><div class="r-leg"><span>From</span><b>' + TRIP.from + '</b><span>To</span><b>' + TRIP.to + '</b></div><div class="r-trip">' + TRIP.mi + ' mi · about ' + TRIP.mins + ' min</div></div>' +
      '<div class="r-card"><div class="demo-label">Your offer</div><div class="r-amount"><span class="r-step" data-m>−</span><output>' + usd(offer) + '</output><span class="r-step" data-p>+</span></div>' +
      '<div class="r-hint">Lowest ' + floorTxt + ' · suggested ' + suggTxt + '</div>' +
      '<div class="r-tips">' + [0, 100, 200].map((t) => '<button type="button" tabindex="-1" aria-pressed="' + (t === tip) + '"' + (t === 200 ? ' data-t2' : '') + '>' + (t ? '+' + usd(t).replace('.00', '') + ' tip' : 'No tip') + '</button>').join('') + '</div>' +
      '<div class="r-keep"><span>Driver keeps</span><b>' + usd(keeps(offer, TRIP.mi, TRIP.pickup, tip)) + '</b></div></div><button class="r-cta" type="button" tabindex="-1" data-post>Post my offer</button>';
    const tap = (root, sel) => { const el = root.querySelector(sel); if (el) { el.classList.remove('tapped'); void el.offsetWidth; el.classList.add('tapped'); } };
    const pin = ['4', '8', '2', '1'];
    let timers = [], cur = 0, paused = false, advance = 0;
    const later = (ms, fn) => timers.push(setTimeout(fn, ms));
    const clear = () => { timers.forEach(clearTimeout); timers = []; clearTimeout(advance); };
    const CH = [
      { dur: 6500, run() {
        let o = sugg, t = 0;
        R.innerHTML = compose(o, t); D.innerHTML = board();
        later(1300, () => { tap(R, '[data-p]'); o += 50; R.innerHTML = compose(o, t); tap(R, '[data-p]'); });
        later(2200, () => { o += 50; R.innerHTML = compose(o, t); tap(R, '[data-p]'); });
        later(3300, () => { t = TIP; R.innerHTML = compose(o, t); tap(R, '[data-t2]'); });
        later(5200, () => tap(R, '[data-post]'));
      } },
      { dur: 6000, run() {
        let left = 15 * 60;
        const wait = () => '<div class="r-card fade-in"><div class="demo-label">Offer is live</div><div class="r-big">' + usd(FINAL) + ' + ' + usd(TIP) + ' tip</div><div class="r-trip">' + TRIP.from + ' → ' + TRIP.to + '</div>' +
          '<div class="r-keep"><span>Expires in</span><span class="r-timer">' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + '</span></div></div>' +
          '<div class="r-card"><p class="r-nudge">Drivers nearby see your offer and exactly what they’d keep.</p><div class="r-hint">No charge yet. We only hold your card once a driver accepts.</div></div>';
        R.innerHTML = wait(); D.innerHTML = board();
        later(900, () => { D.innerHTML = board(card(mine, { cls: 'mine enter', tags: '<span class="pill new">New</span><span class="pill tip">+$2 tip</span>', foot: '<button class="ride-btn" type="button" tabindex="-1" data-acc>Accept</button>' })); });
        for (let i = 1; i <= 5; i++) later(i * 1000, () => { left -= 1; R.innerHTML = wait(); });
      } },
      { dur: 6000, run() {
        D.innerHTML = board(card(mine, { cls: 'mine', tags: '<span class="pill tip">+$2 tip</span>', foot: '<button class="ride-btn" type="button" tabindex="-1" data-acc>Accept</button>' }));
        R.innerHTML = '<div class="r-card"><div class="demo-label">Offer is live</div><div class="r-big">' + usd(FINAL) + ' + ' + usd(TIP) + ' tip</div><div class="r-hint">Waiting for a driver…</div></div>';
        later(1300, () => tap(D, '[data-acc]'));
        later(1800, () => { D.innerHTML = board(card(mine, { cls: 'done', tags: '<span class="pill you">Yours</span>', foot: '<p class="ride-unlock">Accepted · pickup unlocked: N Meridian St &amp; E 54th St</p>' })); });
        later(2300, () => { R.innerHTML = '<div class="r-card fade-in"><div class="demo-label"><b>Accepted</b></div><div class="r-big">Jordan is on the way</div><div class="r-trip">Gray Honda Civic · 3 min · 4.9 ★</div></div><div class="mini-map fade-in"><i class="rt"><i></i></i><i class="a"></i><i class="b"></i><img src="/icon-192.png" alt=""></div><div class="r-hint fade-in">Card held for ' + usd(FINAL + TIP) + ', charged at drop-off.</div>'; });
      } },
      { dur: 8000, run() {
        let n = 0;
        const boxes = () => '<div class="r-card"><div class="demo-label">Enter rider PIN</div><div class="pinbox">' + pin.map((d, i) => '<i class="' + (i < n ? 'f' : '') + '">' + (i < n ? d : '') + '</i>').join('') + '</div>' + (n === 4 ? '<p class="ride-unlock">Trip started ✓</p>' : '<div class="r-hint">Ask the rider for their 4 digits</div>') + '</div>';
        D.innerHTML = card(mine, { cls: 'done', tags: '<span class="pill you">Yours</span>' }) + boxes();
        R.innerHTML = '<div class="r-card fade-in"><div class="demo-label">Your pickup PIN</div><div class="r-pin">' + pin.map((d) => '<b>' + d + '</b>').join('') + '</div><div class="r-hint">Only you see this. The trip can’t start until Jordan enters it.</div></div>';
        for (let i = 1; i <= 4; i++) later(700 + i * 450, () => { n = i; D.innerHTML = card(mine, { cls: 'done', tags: '<span class="pill you">Yours</span>' }) + boxes(); });
        later(4600, () => {
          const k = keeps(FINAL, TRIP.mi, TRIP.pickup, 0);
          R.innerHTML = '<div class="r-card fade-in"><div class="demo-label"><b>Dropped off</b></div><div class="r-big">Thanks for riding</div><div class="receipt">' +
            '<div><span>Your offer</span><b>' + usd(FINAL) + '</b></div><div><span>Tip (100% to Jordan)</span><b>' + usd(TIP) + '</b></div>' +
            '<div><span>Jordan keeps</span><b>' + usd(k + TIP) + '</b></div><div><span>Insurance, at cost</span><b>' + usd(insurance(TRIP.mi + TRIP.pickup)) + '</b></div>' +
            '<div><span>Card processing</span><b>' + usd(processing(FINAL)) + '</b></div><div><span>Crüz fee</span><b>' + usd(platformFee(TRIP.mi)) + '</b></div>' +
            '<div class="tot"><span>You paid</span><b>' + usd(FINAL + TIP) + '</b></div></div></div>';
        });
      } },
    ];
    const show = (i, user) => {
      clear(); cur = (i + CH.length) % CH.length;
      tabs.forEach((t, j) => { t.setAttribute('aria-selected', String(j === cur)); t.style.setProperty('--dur', CH[j].dur + 'ms'); const b = t.querySelector('.bar'); if (b) { b.style.animation = 'none'; void b.offsetWidth; b.style.animation = ''; } });
      CH[cur].run();
      if (!reduce && !paused) advance = setTimeout(() => show(cur + 1), CH[cur].dur);
      if (user) story.dataset.touched = '1';
    };
    tabs.forEach((t, i) => t.addEventListener('click', () => show(i, true)));
    const pbtn = story.querySelector('[data-pause]');
    pbtn?.addEventListener('click', () => {
      paused = !paused; story.classList.toggle('paused', paused); pbtn.textContent = paused ? 'Play' : 'Pause';
      if (paused) clearTimeout(advance); else show(cur);
    });
    story.querySelector('[data-replay]')?.addEventListener('click', () => { paused = false; story.classList.remove('paused'); if (pbtn) pbtn.textContent = 'Pause'; show(0, true); });
    let started = false;
    onScreen(story, (v) => { if (v && !started) { started = true; show(0); } else if (!v && started && !paused) { clear(); started = false; } }, 0.25);
    show(0); clear(); // render first frame without JS timers until visible
  }

  // ---- Count-up numbers ----
  document.querySelectorAll('[data-count]').forEach((el) => {
    const end = parseFloat(el.dataset.count); const dec = (el.dataset.count.split('.')[1] || '').length;
    const pre = el.dataset.pre || '', suf = el.dataset.suf || '';
    if (reduce) return;
    el.textContent = pre + (0).toFixed(dec) + suf;
    let done = false;
    onScreen(el, (v) => {
      if (!v || done) return; done = true; const t0 = performance.now(), dur = 1400;
      const f = (t) => { const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3); el.textContent = pre + (end * e).toFixed(dec) + suf; if (p < 1) requestAnimationFrame(f); };
      requestAnimationFrame(f);
    }, 0.6);
  });

  // ---- Parallax ----
  const px = [...document.querySelectorAll('.pband img, .city-hero > img')];
  if (px.length && !reduce) {
    let ticking = false;
    const run = () => {
      ticking = false;
      for (const img of px) {
        const r = img.parentElement.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) continue;
        const p = (r.top + r.height / 2 - innerHeight / 2) / innerHeight;
        img.style.transform = 'translate3d(0,' + (p * -9).toFixed(2) + '%,0)';
      }
    };
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(run); } }, { passive: true });
    run();
  }

  // ---- Drag-to-scroll galleries ----
  document.querySelectorAll('[data-drag]').forEach((el) => {
    let down = false, x0 = 0, s0 = 0, moved = false;
    el.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') return; down = true; moved = false; x0 = e.clientX; s0 = el.scrollLeft; el.classList.add('drag'); });
    addEventListener('pointerup', () => { down = false; el.classList.remove('drag'); });
    el.addEventListener('pointermove', (e) => { if (!down) return; const dx = e.clientX - x0; if (Math.abs(dx) > 4) moved = true; el.scrollLeft = s0 - dx; });
    el.addEventListener('click', (e) => { if (moved) { e.preventDefault(); moved = false; } }, true);
  });
})();
