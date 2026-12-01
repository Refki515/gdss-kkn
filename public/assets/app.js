document.querySelectorAll('form[method="post"]').forEach((form) => {
    form.addEventListener('submit', () => {
        form.setAttribute('aria-busy', 'true');
        form.querySelectorAll('button[type="submit"]').forEach((button) => {
            button.disabled = true;
            button.dataset.originalText = button.textContent;
            button.textContent = 'Memproses…';
        });
    });
});

window.addEventListener('pageshow', () => {
    document.querySelectorAll('form[aria-busy]').forEach((form) => {
        form.removeAttribute('aria-busy');
        form.querySelectorAll('button[data-original-text]').forEach((button) => {
            button.disabled = false;
            button.textContent = button.dataset.originalText;
        });
    });
});

const errors = document.querySelector('.error-summary');
if (errors) errors.focus();

document.querySelectorAll('[data-password]').forEach((button) => {
    button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.password);
        const visible = input.type === 'password';
        input.type = visible ? 'text' : 'password';
        button.setAttribute('aria-pressed', String(visible));
        button.textContent = visible ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi';
    });
});

(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion || typeof window.gsap === 'undefined' || typeof window.Lenis === 'undefined') {
        return;
    }

    const { gsap, ScrollTrigger, Lenis } = window;
    if (ScrollTrigger) {
        gsap.registerPlugin(ScrollTrigger);
    }

    // Smooth page scrolling via Lenis synced to GSAP ticker
    const lenis = new Lenis({
        duration: 1.05,
        easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
        touchMultiplier: 1.2,
    });

    if (ScrollTrigger) {
        lenis.on('scroll', ScrollTrigger.update);
    }

    gsap.ticker.add((time) => {
        lenis.raf(time * 1000);
    });
    gsap.ticker.lagSmoothing(0);

    // Smooth anchor navigation without breaking keyboard focus
    document.querySelectorAll('a[href*="#"]').forEach((anchor) => {
        anchor.addEventListener('click', (event) => {
            const url = new URL(anchor.href, window.location.href);
            if (url.pathname !== window.location.pathname || url.search !== window.location.search || !url.hash) {
                return;
            }
            const target = document.querySelector(url.hash);
            if (!target) return;
            event.preventDefault();
            lenis.scrollTo(target, {
                offset: -24,
                onComplete: () => {
                    if (typeof target.focus === 'function') {
                        target.focus({ preventScroll: true });
                    }
                },
            });
        });
    });

    // Subtle editorial scroll progress bar when page scrolls
    if (ScrollTrigger && document.documentElement.scrollHeight > window.innerHeight + 80) {
        const bar = document.createElement('div');
        bar.className = 'scroll-progress';
        bar.setAttribute('aria-hidden', 'true');
        document.body.prepend(bar);

        gsap.to(bar, {
            scaleX: 1,
            ease: 'none',
            scrollTrigger: {
                trigger: document.documentElement,
                start: 'top top',
                end: 'bottom bottom',
                scrub: 0.15,
            },
        });
    }

    const animateIn = (targets, vars = {}, triggerEl = null) => {
        const list = gsap.utils.toArray(targets);
        if (!list.length) return;

        const config = {
            y: 16,
            opacity: 0,
            duration: 0.55,
            ease: 'power3.out',
            clearProps: 'transform,opacity',
            ...vars,
        };

        if (triggerEl && ScrollTrigger) {
            config.scrollTrigger = {
                trigger: triggerEl,
                start: 'top 90%',
                once: true,
                ...(vars.scrollTrigger || {}),
            };
        }

        gsap.from(list, config);
    };

    // Shell navigation & status banners
    animateIn('.public-header', { y: -10, duration: 0.45 });
    animateIn('.sidebar nav > a', { x: -10, y: 0, duration: 0.35, stagger: 0.035 });
    animateIn('.topbar', { y: -8, duration: 0.4 });
    animateIn('.notice, .error-summary', { x: -14, y: 0, duration: 0.45 });

    // Home hero & editorial sections
    if (document.querySelector('.hero')) {
        const heroBg = document.querySelector('.hero-bg-img');
        if (heroBg) {
            gsap.from(heroBg, {
                scale: 1.045,
                opacity: 0,
                duration: 1.05,
                ease: 'power2.out',
                clearProps: 'transform,opacity',
            });
            if (ScrollTrigger) {
                gsap.to(heroBg, {
                    yPercent: 8,
                    ease: 'none',
                    scrollTrigger: {
                        trigger: '.hero',
                        start: 'top top',
                        end: 'bottom top',
                        scrub: true,
                    },
                });
            }
        }
        animateIn('.hero .eyebrow, .hero h1, .hero .hero-copy, .hero .button', {
            y: 22,
            duration: 0.7,
            stagger: 0.08,
        });
        document.querySelectorAll('.home-section').forEach((section) => {
            animateIn(section, { y: 22, duration: 0.6 }, section);
            animateIn(
                section.querySelectorAll('.steps li, .rule-list dt, .rule-list dd'),
                { y: 12, duration: 0.42, stagger: 0.05 },
                section
            );
        });
    }

    // Login split layout
    if (document.querySelector('.login-layout')) {
        const loginBg = document.querySelector('.login-bg-img');
        if (loginBg) {
            gsap.from(loginBg, {
                scale: 1.035,
                opacity: 0,
                duration: 1.0,
                ease: 'power2.out',
                clearProps: 'transform',
            });
        }
        animateIn('.login-layout > section:first-child > *', { y: 18, duration: 0.55, stagger: 0.07 });
        animateIn('.login-panel', { y: 20, duration: 0.6, delay: 0.1 });
    }

    // Page headings, leads & metadata strips
    animateIn('.back-link', { x: -10, y: 0, duration: 0.35 });
    animateIn('.page-heading > div, .page-heading .status', { y: 14, duration: 0.5, stagger: 0.07 });
    animateIn('.lead, .filter-form', { y: 12, duration: 0.45, delay: 0.08 });
    animateIn('.stats > div, .inline-facts > div', { y: 12, duration: 0.45, stagger: 0.06, delay: 0.1 });

    // Counter-up for real numeric KPI values in .stats dd
    document.querySelectorAll('.stats dd').forEach((el) => {
        const raw = el.textContent.trim().replace(/\./g, '').replace(',', '.');
        const target = Number(raw);
        if (!Number.isFinite(target) || target <= 0 || !Number.isInteger(target)) return;

        const counter = { val: 0 };
        gsap.to(counter, {
            val: target,
            duration: 0.7,
            delay: 0.15,
            ease: 'power2.out',
            onUpdate: () => {
                el.textContent = Math.round(counter.val).toLocaleString('id-ID');
            },
        });
    });

    // Panels, lists, notes, empty states (clearProps preserves sticky table headers inside)
    document.querySelectorAll('.admin-grid, .two-columns, .dm-comparison-grid').forEach((grid) => {
        animateIn(grid.children, { y: 18, duration: 0.5, stagger: 0.1 }, grid);
    });

    document.querySelectorAll('.section-block').forEach((block) => {
        animateIn(block, { y: 18, duration: 0.55 }, block);

        const rows = block.querySelectorAll('tbody tr');
        if (rows.length) {
            animateIn(rows, { y: 8, duration: 0.35, stagger: 0.03 }, block);
        }

        const decision = block.querySelector('.decision');
        if (decision) {
            animateIn(decision, { y: 14, scale: 0.985, duration: 0.5, ease: 'power2.out' }, decision);
        }
    });

    // Standalone panels, notes, empty states, pagination outside .section-block or grids
    document.querySelectorAll('.content > .note, .content > .empty, .content > section > .table-wrap, .pagination').forEach((el) => {
        animateIn(el, { y: 16, duration: 0.48 }, el);
    });

    // Smooth fill for native <meter> comparison bars
    document.querySelectorAll('meter').forEach((meter) => {
        const finalVal = parseFloat(meter.getAttribute('value'));
        if (!Number.isFinite(finalVal)) return;
        meter.value = 0;
        gsap.to(meter, {
            value: finalVal,
            duration: 0.75,
            ease: 'power2.out',
            scrollTrigger: ScrollTrigger ? { trigger: meter, start: 'top 92%', once: true } : undefined,
        });
    });

    // Smooth expand for native <details> calculation breakdowns
    document.querySelectorAll('details').forEach((details) => {
        details.addEventListener('toggle', () => {
            if (details.open) {
                const items = Array.from(details.children).filter((child) => child.tagName !== 'SUMMARY');
                gsap.from(items, {
                    y: 10,
                    opacity: 0,
                    duration: 0.38,
                    stagger: 0.04,
                    ease: 'power2.out',
                    clearProps: 'transform,opacity',
                });
            }
            requestAnimationFrame(() => {
                lenis.resize();
                if (ScrollTrigger) ScrollTrigger.refresh();
            });
        });
    });

    if (document.fonts?.ready && ScrollTrigger) {
        document.fonts.ready.then(() => {
            lenis.resize();
            ScrollTrigger.refresh();
        });
    }
})();
