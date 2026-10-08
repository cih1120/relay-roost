export const BOARD_THEME = {
  S0: '#282a36',
  S1: '#343746',
  SEL: '#44475a',
  text1: '#f8f8f2',
  text2: '#c3c8de',
  text3: '#9aa1c2',
  waiting: '#ff79c6',
  blocked: '#ffb86c',
  busy: '#50fa7b',
  star: '#f1fa8c',
  self: '#bd93f9',
  error: '#ff7b7b',
  button: '#565a78',
  buttonHover: '#62689a',
  ornament: '#e6c7cd',
} as const

// 待辦 rails mixed into S0 ahead of time (60% for a group's children, 40% deeper) because Ink cannot blend at runtime.
export const RAIL_THEME = {
  waiting: ['#a9598c', '#7e4a70'],
  busy: ['#40a75f', '#387d52'],
  self: ['#8169ab', '#645484'],
  error: ['#a95b5f', '#7e4a52'],
} as const
