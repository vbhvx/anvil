import type { SVGProps } from 'react'

/** One-colour stroke icons (currentColor), 16px grid. */
const base = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
type P = SVGProps<SVGSVGElement>
export const Check = (p: P) => <svg {...base} {...p}><path d="m3 8.5 3.2 3L13 4.5" /></svg>
export const Cross = (p: P) => <svg {...base} {...p}><path d="m4 4 8 8M12 4l-8 8" /></svg>
export const Clock = (p: P) => <svg {...base} {...p}><circle cx="8" cy="8" r="5.6" /><path d="M8 5v3.2l2 1.3" /></svg>
export const Dash = (p: P) => <svg {...base} {...p}><path d="M4 8h8" /></svg>
export const Ring = (p: P) => <svg {...base} {...p}><circle cx="8" cy="8" r="4.6" /></svg>
export const Dot = (p: P) => <svg {...base} {...p}><circle cx="8" cy="8" r="3" fill="currentColor" /></svg>
export const Bell = (p: P) => <svg {...base} {...p}><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3L4 11ZM6.5 14h3" /></svg>
export const Copy = (p: P) => <svg {...base} {...p}><rect x="5" y="5" width="8" height="8" rx="1.5" /><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" /></svg>
export const Menu = (p: P) => <svg {...base} {...p}><path d="M3 4.5h10M3 8h10M3 11.5h10" /></svg>
