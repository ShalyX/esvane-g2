const header = document.querySelector('#site-header');
const menuButton = document.querySelector('#menu-toggle');
const nav = document.querySelector('#site-nav');
if (menuButton && header) {
  menuButton.addEventListener('click', () => {
    const open = header.classList.toggle('menu-open');
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  });
}
nav?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
  header?.classList.remove('menu-open');
  menuButton?.setAttribute('aria-expanded', 'false');
  menuButton?.setAttribute('aria-label', 'Open navigation');
}));
const targets = document.querySelectorAll('[data-reveal]');
const motionEnabled = 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (motionEnabled) {
  document.documentElement.classList.add('reveal-ready');
  const observer = new IntersectionObserver((entries, current) => entries.forEach((entry) => {
    if (entry.isIntersecting) { entry.target.classList.add('is-visible'); current.unobserve(entry.target); }
  }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  targets.forEach((target) => observer.observe(target));
} else targets.forEach((target) => target.classList.add('is-visible'));
window.addEventListener('scroll', () => header?.classList.toggle('is-scrolled', (window.scrollY || 0) > 18), { passive: true });
