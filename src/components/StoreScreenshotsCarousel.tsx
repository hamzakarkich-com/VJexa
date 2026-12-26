import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Smartphone, X } from 'lucide-react';

export interface MobilePromoSlide {
  index: string;
  src: string;
  title: string;
  caption: string;
  alt: string;
}

const MOBILE_PROMO_SLIDES: MobilePromoSlide[] = [
  {
    index: '01',
    src: '/store-screenshots/play_01_output.webp',
    title: 'Live Output Control',
    caption: 'Transitions, Tap BPM, Audio React, Blackout, Flash, and master sliders.',
    alt: 'VJexa Mobile Output Controls screen showing Preview Monitor, Blackout, Flash, Audio, transitions, BPM, and master sliders',
  },
  {
    index: '02',
    src: '/store-screenshots/play_02_layers.webp',
    title: 'Stack & Blend Layers',
    caption: 'Inspect active layers, toggle visibility, adjust opacity, and switch blend modes.',
    alt: 'VJexa Mobile Layers screen showing live layer stack management and preview monitor',
  },
  {
    index: '03',
    src: '/store-screenshots/play_03_decks.webp',
    title: 'Trigger Live Decks',
    caption: 'Import video loops or images on your phone and fire cues with one tap.',
    alt: 'VJexa Mobile Decks screen for importing and triggering live video loops and images',
  },
  {
    index: '04',
    src: '/store-screenshots/play_04_media.webp',
    title: 'Camera, Audio & Text',
    caption: 'Add phone media, live camera feeds, audio visualizers, and custom text overlays.',
    alt: 'VJexa Mobile Media screen with import, live camera, audio visualizer, and text overlay controls',
  },
  {
    index: '05',
    src: '/store-screenshots/play_05_remote.webp',
    title: 'Wireless QR Remote',
    caption: 'Scan the QR code in VJexa Desktop Settings to control your show over local Wi-Fi.',
    alt: 'VJexa Mobile Remote tab with QR code scanner, 6-digit PIN entry, and auto-reconnect toggle',
  },
];

export function StoreScreenshotsCarousel() {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [activeDot, setActiveDot] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const isRtl =
    typeof document !== 'undefined' &&
    document.documentElement.dir.toLowerCase() === 'rtl';

  const scrollToSlide = useCallback((idx: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(MOBILE_PROMO_SLIDES.length - 1, idx));
    const card = el.children[clamped] as HTMLElement | undefined;
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    }
    setActiveDot(clamped);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || el.children.length === 0) return;
    const firstCard = el.children[0] as HTMLElement;
    const gap = 20;
    const step = firstCard.offsetWidth + gap;
    if (step <= 0) return;
    const offset = Math.abs(el.scrollLeft);
    const nextIdx = Math.round(offset / step);
    setActiveDot(Math.max(0, Math.min(MOBILE_PROMO_SLIDES.length - 1, nextIdx)));
  }, []);

  const closeLightbox = useCallback(() => setLightboxIndex(null), []);

  const showPrevLightbox = useCallback(() => {
    setLightboxIndex((curr) =>
      curr === null ? null : (curr - 1 + MOBILE_PROMO_SLIDES.length) % MOBILE_PROMO_SLIDES.length
    );
  }, []);

  const showNextLightbox = useCallback(() => {
    setLightboxIndex((curr) =>
      curr === null ? null : (curr + 1) % MOBILE_PROMO_SLIDES.length
    );
  }, []);

  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') (isRtl ? showNextLightbox() : showPrevLightbox());
      else if (e.key === 'ArrowRight') (isRtl ? showPrevLightbox() : showNextLightbox());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeLightbox, isRtl, lightboxIndex, showNextLightbox, showPrevLightbox]);

  const activeSlide = lightboxIndex !== null ? MOBILE_PROMO_SLIDES[lightboxIndex] : null;

  return (
    <div dir="auto" className="mt-16 border-t border-vj-border pt-14">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="max-w-[65ch]">
          <div className="mb-2 inline-flex items-center gap-2 font-mono text-[12px] text-vj-primary-text">
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Android Companion &amp; Standalone APK</span>
          </div>
          <h3 className="text-[clamp(1.4rem,2.4vw,1.85rem)] font-bold tracking-tight text-vj-text text-balance">
            VJexa Mobile Gallery
          </h3>
          <p className="mt-2 text-[15px] leading-[1.6] text-vj-text-secondary">
            Real portrait captures from the VJexa Android app. Swipe or select any card to inspect full size.
          </p>
        </div>

        <div className="flex items-center gap-3 self-start md:self-auto">
          <span className="font-mono text-[12px] tabular-nums text-vj-text-muted whitespace-nowrap">
            {MOBILE_PROMO_SLIDES.length} screens · 9:16
          </span>
          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scrollToSlide(activeDot - 1)}
              disabled={activeDot === 0}
              aria-label="Previous mobile screenshot"
              className="vj-icon-btn disabled:opacity-35"
            >
              <ChevronLeft className={`h-4 w-4 ${isRtl ? 'rotate-180' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => scrollToSlide(activeDot + 1)}
              disabled={activeDot >= MOBILE_PROMO_SLIDES.length - 1}
              aria-label="Next mobile screenshot"
              className="vj-icon-btn disabled:opacity-35"
            >
              <ChevronRight className={`h-4 w-4 ${isRtl ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Horizontal Scroll-Snap 9:16 Portrait Carousel */}
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="mt-8 flex snap-x snap-mandatory gap-5 overflow-x-auto pb-4 scroll-smooth"
      >
        {MOBILE_PROMO_SLIDES.map((slide, idx) => (
          <figure
            key={slide.src}
            className="w-[74vw] max-w-[270px] shrink-0 snap-start overflow-hidden rounded-lg border border-vj-border bg-vj-surface sm:w-[250px] lg:w-[260px]"
          >
            <button
              type="button"
              onClick={() => setLightboxIndex(idx)}
              aria-label={`Zoom mobile screenshot: ${slide.title}`}
              className="group relative block w-full cursor-zoom-in overflow-hidden border-b border-vj-border bg-vj-canvas text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vj-primary"
            >
              <img
                src={slide.src}
                alt={slide.alt}
                width={720}
                height={1280}
                loading="lazy"
                decoding="async"
                className="aspect-[9/16] w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2.5 bottom-2.5 inline-flex h-8 w-8 items-center justify-center rounded-md border border-vj-border-strong bg-vj-canvas/85 text-vj-text-secondary opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </span>
            </button>
            <figcaption className="p-4">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[11px] tabular-nums text-vj-primary-text">
                  {slide.index}
                </span>
                <h4 className="text-[14px] font-semibold text-vj-text">{slide.title}</h4>
              </div>
              <p className="mt-1.5 text-[12px] leading-[1.55] text-vj-text-secondary">
                {slide.caption}
              </p>
            </figcaption>
          </figure>
        ))}
      </div>

      {/* Pagination Dots */}
      <div className="mt-2 flex items-center justify-center gap-2" role="tablist" aria-label="Mobile screenshot slides">
        {MOBILE_PROMO_SLIDES.map((slide, idx) => {
          const active = idx === activeDot;
          return (
            <button
              key={slide.index}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`View slide ${slide.index}: ${slide.title}`}
              onClick={() => scrollToSlide(idx)}
              className={`h-2 rounded-full transition-all cursor-pointer ${
                active ? 'w-6 bg-vj-primary' : 'w-2 bg-vj-border-strong hover:bg-vj-text-faint'
              }`}
            />
          );
        })}
      </div>

      {/* Full-Screen Lightbox Viewer */}
      {activeSlide && lightboxIndex !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeSlide.title}
          onClick={closeLightbox}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm sm:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[94vh] w-full max-w-[520px] flex-col overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface"
          >
            <div className="flex items-center justify-between gap-4 border-b border-vj-border px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold text-vj-text">
                  <span className="me-2 font-mono text-[12px] tabular-nums text-vj-primary-text">
                    {activeSlide.index} / 0{MOBILE_PROMO_SLIDES.length}
                  </span>
                  {activeSlide.title}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={showPrevLightbox}
                  aria-label="Previous screenshot"
                  className="vj-icon-btn"
                >
                  <ChevronLeft className={`h-4 w-4 ${isRtl ? 'rotate-180' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={showNextLightbox}
                  aria-label="Next screenshot"
                  className="vj-icon-btn"
                >
                  <ChevronRight className={`h-4 w-4 ${isRtl ? 'rotate-180' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={closeLightbox}
                  aria-label="Close screenshot preview"
                  className="vj-icon-btn"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-1 items-center justify-center overflow-auto bg-vj-canvas p-3">
              <img
                src={activeSlide.src}
                alt={activeSlide.alt}
                width={720}
                height={1280}
                decoding="async"
                className="max-h-[72vh] w-auto rounded object-contain"
              />
            </div>

            <p className="border-t border-vj-border px-4 py-3 text-[13px] text-vj-text-secondary">
              {activeSlide.caption}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
