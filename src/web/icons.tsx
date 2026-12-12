// Kayron Farms line icons (original, 24px grid, stroke = currentColor).
const paths: Record<string, string> = {
  home: 'M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10',
  farm: 'M3 21V10l6-4 6 4v11M9 21v-5h0M15 21h6v-8l-3-2-3 2M9 13h0M3 21h18',
  crop: 'M12 21V9M12 13c-4 0-6-3-6-6 3 0 6 2 6 6zM12 10c0-4 3-6 6-6 0 3-2 6-6 6zM12 17c-3 0-5-2-5-4 2 0 5 1 5 4zM12 16c0-3 3-4 5-4 0 2-2 4-5 4',
  poultry: 'M7 20h10M9 20l1-3M15 20l-1-3M6 12a6 5 0 0 0 12 0c0-3-2-5-4-5h-1l-1-3-1 3H9C7 7 6 9 6 12zM15 9h3l-2 2',
  livestock: 'M5 9l-2-3M19 9l2-3M6 9h12v5a6 6 0 0 1-12 0zM10 13h0M14 13h0M10 17h4',
  vet: 'M12 4v16M4 12h16M7 7h10v10H7z',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  truck: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  cart: 'M3 4h2l2 11h11l2-8H6M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  cedi: 'M15 7a5 5 0 1 0 0 10M12 4v16M4 12h4',
  people: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-4-6',
  wallet: 'M3 7h16v12H3zM3 7l12-3v3M15 13h4',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 7.5 4 7 3 10l2 1v2l-2 1 1 3 2-.5 1.5 1.5-.5 2 3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
  check: 'M4 12l5 5L20 6',
  cloud: 'M7 18a5 5 0 0 1 0-10 6 6 0 0 1 11 2 4 4 0 0 1 0 8zM8 21l1-2M12 21l1-2M16 21l1-2',
  chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  phone: 'M7 3h10v18H7zM11 18h2',
  shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
  sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M9 6l6 6-6 6',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h0',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  inbox: 'M3 13l3-8h12l3 8v6H3zM3 13h5l1 2h6l1-2h5',
  outbox: 'M12 15V4M8 8l4-4 4 4M4 14v6h16v-6',
  ledger: 'M5 3h12l2 2v16H5zM9 8h6M9 12h6M9 16h4',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5',
  moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  map: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};
export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  return <svg className={`icon ${className || ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[name] || paths.box} /></svg>;
}
/** Kayron mark: a sun rising over planted rows. Original artwork. */
export function Logo({ size = 36 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="logo-mark">
    <rect width="40" height="40" rx="10" fill="var(--k-primary)" />
    <circle cx="20" cy="17" r="6" fill="var(--k-harvest)" />
    <path d="M6 30c5-5 9-7 14-7s9 2 14 7M9 34c4-4 7-5.5 11-5.5S27 30 31 34" stroke="#fff" strokeWidth="2.2" fill="none" strokeLinecap="round" />
  </svg>;
}
