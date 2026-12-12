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
