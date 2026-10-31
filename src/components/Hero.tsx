"use client";

import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import Image from "next/image";
import { restaurant } from "../../config/restaurant";

// Brand accent comes from the store theme token — never a hardcoded hex — so
// clones rebrand via CSS/env instead of code edits.
const ACCENT = "var(--color-store-accent)";
const accentAlpha = (pct: number) => `color-mix(in srgb, ${ACCENT} ${pct}%, transparent)`;

export default function Hero({ onExplore }: { onExplore?: () => void }) {
  const scrollToMenu = () => {
    const menuSection = document.getElementById("menu-section");
    if (menuSection) {
      menuSection.scrollIntoView({ behavior: "smooth" });
    }
  };

  return (
    <section className="relative w-full min-h-screen flex items-center justify-center bg-[#0e0e0e] overflow-hidden px-6 lg:px-8">

      {/* 1. CINEMATIC BACKGROUND (SMOKY NOISE + AMBIENT SPILLS) */}
      <div
        className="absolute inset-0 pointer-events-none opacity-[0.03]"
        style={{
          backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3%3Cfilter id='noiseFilter'%3%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3%3C/filter%3%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3%3C/svg%3")`,
          filter: 'contrast(120%) brightness(100%)'
        }}
      />

      {/* Background Ambient Spills */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `
            radial-gradient(circle at 15% 15%, rgba(255, 255, 255, 0.04) 0%, transparent 55%),
            radial-gradient(circle at 85% 85%, ${accentAlpha(6)} 0%, transparent 55%)
          `
        }}
      />

      {/* 2. SURGICAL OBSIDIAN GLASS CARD */}
      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-7xl backdrop-blur-[32px] rounded-[32px] p-6 md:p-20 overflow-hidden mt-12 sm:mt-0"
          style={{
            background: `
              radial-gradient(ellipse 60% 60% at 0% 0%, 
                rgba(255, 255, 255, 0.12) 0%, 
                rgba(255, 255, 255, 0.05) 25%, 
                rgba(0, 0, 0, 0) 55%),
              radial-gradient(ellipse 60% 60% at 100% 100%, 
                ${accentAlpha(18)} 0%, 
                ${accentAlpha(10)} 30%, 
                rgba(0, 0, 0, 0) 58%),
              #0d0d0d
            `,
            border: '1px solid rgba(255, 255, 255, 0.08)',
            boxShadow: `
              inset 1.5px 1.5px 0px rgba(255, 255, 255, 0.25),
              inset -1.5px -1.5px 0px ${accentAlpha(70)},
              0 40px 100px rgba(0, 0, 0, 0.7),
              0 0 80px -20px ${accentAlpha(15)}
            `
          }}
      >
        <div className="max-w-4xl">
          {/* Tagline Feature */}
          {restaurant.yearsTagline && (
            <div className="flex items-center gap-3 sm:gap-4 mb-6 sm:mb-8">
              <div className="w-[3px] h-5 sm:h-6" style={{ background: ACCENT }} />
              <p className="font-bold text-xs sm:text-sm tracking-[0.15em] uppercase" style={{ color: ACCENT }}>
                {restaurant.yearsTagline}
              </p>
            </div>
          )}

          <h1 className="text-[clamp(1.75rem,6vw,4rem)] font-extrabold text-white leading-[1.05] tracking-[-0.03em] mb-10 filter drop-shadow-sm">
            {restaurant.tagline.split('.').map((part, i) =>
              part.trim() ? (
                <span key={i}>
                  {part.trim()}
                  {i < restaurant.tagline.split('.').filter(p => p.trim()).length - 1 ? '.' : ''}
                  {i === 0 && <br />}
                </span>
              ) : null
            )}
          </h1>

          <p className="text-base sm:text-lg text-zinc-400 mb-8 sm:mb-12 max-w-xl leading-[1.6] font-medium">
            {restaurant.city
              ? `Loved by our customers in ${restaurant.city}. Fresh, authentic food delivered fast.`
              : 'Loved by our customers. Fresh, authentic food delivered fast.'}
          </p>

          <div className="flex flex-col sm:flex-row items-center gap-8">
            <button
              onClick={onExplore ?? scrollToMenu}
              className="group relative px-6 py-3.5 sm:px-8 sm:py-4 text-white font-bold rounded-2xl flex items-center gap-3 transition-all duration-300 hover:scale-[1.02] active:scale-95 text-sm sm:text-base overflow-hidden"
              style={{
                background: `linear-gradient(135deg, ${ACCENT} 0%, color-mix(in srgb, ${ACCENT} 70%, black) 100%)`,
                boxShadow: `0 10px 25px -5px ${accentAlpha(40)}`
              }}
            >
              Explore Menu &amp; Order
              <ArrowRight size={22} className="group-hover:translate-x-1 transition-transform" />
            </button>
          </div>
        </div>
      </motion.div>

      {/* 4. PREMIUM FLOATING DISH (Z-INDEX 20) */}
      <motion.div
        initial={{ x: "60%", opacity: 0, scale: 0.9, rotate: 10, z: 0 }}
        animate={{ x: 0, opacity: 1, scale: 1, rotate: 0, z: 0 }}
        transition={{
          delay: 1.0,
          duration: 1.8,
          ease: [0.16, 1, 0.3, 1]
        }}
        className="absolute z-20 pointer-events-none block"
        style={{
          bottom: 'clamp(50px, 12%, 15%)', 
          right: 'max(-70px, calc(50% - 915px))',
          width: 'min(550px, 72vw)', 
          maxWidth: '500px',
          willChange: "transform, opacity",
        }}
      >
        {/* Layered Shadow Container */}
        <div className="relative drop-shadow-[0_80px_120px_rgba(0,0,0,1.0)]">
          {/* Pure Isolated Object: Surgically extracted dish with zero background noise */}
          <div className="relative group">
             <Image 
              src={restaurant.heroImage} 
              alt={restaurant.heroAlt}
              width={500}
              height={500}
              priority
              className="w-full h-full object-contain relative z-20 transition-all duration-700 hover:scale-105"
            />
            {/* Ambient Shadow: Softening the contact point with the glass surface */}
            <div className="absolute inset-0 bg-black/40 blur-3xl rounded-full scale-75 opacity-0 group-hover:opacity-100 transition-opacity duration-1000" />
          </div>

          {/* Light Spill & Cinematic Glow */}
          <div className="absolute inset-x-[-20%] inset-y-[-20%] blur-[120px] rounded-full -z-10 opacity-70" style={{ background: accentAlpha(15) }} />
          <div className="absolute inset-[-10%] bg-white/5 blur-[80px] rounded-full -z-10 opacity-40 translate-y-[-10%]" />
        </div>
      </motion.div>
    </section>
  );
}
