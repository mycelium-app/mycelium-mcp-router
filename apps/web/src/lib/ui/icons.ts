export const ICONS = {
  add: '<path d="M5 12h14M12 5v14"/>',
  app: '<rect x="3" y="3.500" width="18" height="7" rx="1.500"/><rect x="3" y="13.500" width="18" height="7" rx="1.500"/><path d="M7 7h.01M7 17h.01"/>',
  arrow_down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  arrow_up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  calendar:
    '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 9.500h16M8 3v4M16 3v4M8 13h.01M12 13h.01M16 13h.01M8 16.500h.01M12 16.500h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  edit: '<path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  power: '<path d="M12 3v9M18.400 6.600a9 9 0 1 1-12.800 0"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  sign_out: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
  trash: '<path d="M5 7h14M10 7V4.500h4V7M7 7l1 13h8l1-13"/>',
  warning: '<path d="M12 4 2.500 20h19zM12 10v4M12 17h.01"/>',
} as const

export type IconName = keyof typeof ICONS
