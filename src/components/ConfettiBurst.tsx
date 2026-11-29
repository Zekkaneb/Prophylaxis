/**
 * ConfettiBurst — a short, dependency-free celebration for a passed tier quiz.
 *
 * Two cannons fire from the bottom corners into a fixed, click-through canvas.
 * Colours come from the live theme tokens (`--accent`, `--accent-strong`,
 * `--text`, `--soft`) so the burst belongs to the active theme and accent rather
 * than being a fixed rainbow. Nothing renders when the visitor asked for
 * reduced motion.
 */

import { useEffect, useRef } from 'react';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rotation: number;
  spin: number;
  life: number;
  round: boolean;
}

/** Frames a particle survives; the animation stops well before this. */
const LIFE = 150;
const GRAVITY = 0.24;
const DRAG = 0.995;
const PARTICLES_PER_CANNON = 46;
const DURATION_MS = 3400;
const SECOND_WAVE_MS = 320;

function themeColours(): string[] {
  const styles = getComputedStyle(document.documentElement);
  const colours = ['--accent', '--accent-strong', '--text', '--soft']
    .map((name) => styles.getPropertyValue(name).trim())
    .filter(Boolean);
  return colours.length > 0 ? colours : ['#c8a56a'];
}

export default function ConfettiBurst() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const colours = themeColours();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const particles: Particle[] = [];
    const launch = (fromLeft: boolean) => {
      for (let index = 0; index < PARTICLES_PER_CANNON; index += 1) {
        /* Up and inward, with enough spread to read as a burst. */
        const angle =
          (fromLeft ? -Math.PI / 3 : (-2 * Math.PI) / 3) + (Math.random() - 0.5) * 0.55;
        const speed = 9 + Math.random() * 7;
        particles.push({
          x: fromLeft ? 0 : width,
          y: height + 8,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: 5 + Math.random() * 5,
          color: colours[Math.floor(Math.random() * colours.length)] ?? colours[0],
          rotation: Math.random() * Math.PI,
          spin: (Math.random() - 0.5) * 0.35,
          life: LIFE,
          round: Math.random() < 0.25,
        });
      }
    };

    launch(true);
    launch(false);
    const secondWave = window.setTimeout(() => {
      launch(true);
      launch(false);
    }, SECOND_WAVE_MS);

    let frame = 0;
    let last = performance.now();
    const started = last;

    const tick = (now: number) => {
      const delta = Math.min(3, (now - last) / 16.67);
      last = now;
      ctx.clearRect(0, 0, width, height);

      for (const particle of particles) {
        if (particle.life <= 0) continue;
        particle.vy += GRAVITY * delta;
        particle.vx *= DRAG;
        particle.vy *= 0.999;
        particle.x += particle.vx * delta;
        particle.y += particle.vy * delta;
        particle.rotation += particle.spin * delta;
        particle.life -= delta;

        const alpha = Math.min(1, particle.life / 40);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = particle.color;
        ctx.translate(particle.x, particle.y);
        ctx.rotate(particle.rotation);
        if (particle.round) {
          ctx.beginPath();
          ctx.arc(0, 0, particle.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-particle.size / 2, -particle.size / 4, particle.size, particle.size / 2);
        }
        ctx.restore();
      }

      if (now - started < DURATION_MS) {
        frame = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(secondWave);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="egr-confetti" aria-hidden="true" />;
}
